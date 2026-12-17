// Terminal streams over the host link (spec 04, 4.4). The host relays hc's framed `terminal.attach`
// untouched, so this is hc's viewer contract (herdr-core schema/README.md, "Attach streams") seen
// through one more hop:
//
//  - `term.attach` → `term.attached{streamId}`; then the first paint and the program's bytes as DATA.
//  - The client sends CREDIT for the bytes it has written into its emulator, and only then
//    ([TermStream.written]); hc starts every stream with 256 KiB and repaints past 4 MiB behind.
//  - Keys go as DATA; AUTOMATIC_INPUT only when the attach confirmed it. Observers never type,
//    resize or focus; with `resizeNotifications` they get RESIZE before the DATA it applies to.
//  - Streams die with the link. After the next `welcome` every open stream attaches again with its
//    latest size (a resize while the link was down goes with that attach); hc's first paint makes
//    replay unnecessary. `term.closed` (lost, restarted, exited) waits for the workspace to say the
//    terminal is live again ([TermStreams.termLive]).
//
// Everything below runs on the owner's single-threaded scope; the handle's methods hop onto it.
package no.nyta.gjetrlive.core

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch

/** What a stream hands its emulator, in order. */
sealed interface TermOutput {
    /** A new attachment starts; hc's first paint follows. The emulator should start clean. */
    data class Start(val streamId: Long, val observe: Boolean, val resizeNotifications: Boolean) : TermOutput

    /** The program's bytes. Pass this object back to [TermStream.written] once they are in the emulator. */
    class Data(val streamId: Long, val bytes: ByteArray) : TermOutput

    /** The terminal's grid (observers with `resizeNotifications`); apply it before the next [Data]. */
    data class Resize(val streamId: Long, val cols: Int, val rows: Int) : TermOutput
}

sealed interface TermStreamState {
    /** `term.attach` sent, no answer yet. */
    data object Attaching : TermStreamState

    data class Live(
        val streamId: Long,
        val observe: Boolean,
        val automaticInput: Boolean,
        val resizeNotifications: Boolean,
    ) : TermStreamState

    /** The link is down; the stream attaches again after `welcome`. */
    data object Waiting : TermStreamState

    /** The host ended the stream; it attaches again when the terminal is live ([TermStreams.termLive]). */
    data class Closed(val reason: String, val exitCode: Int? = null, val signal: String? = null) : TermStreamState

    /** The host refused the attach (`unknown-terminal`, `unavailable`, `too-many-streams`, `unsupported`). */
    data class Failed(val code: String, val message: String) : TermStreamState

    /** Closed from this side. */
    data object Detached : TermStreamState
}

class TermStreams(
    private val scope: CoroutineScope,
    private val port: Port,
    private val clock: Clock = SystemClock,
    private val newId: () -> String,
) {
    /** What the streams need from the link's owner. Called on [scope] only. */
    interface Port {
        /** The link is up and welcomed. */
        val ready: Boolean

        /** The host turned on `term` for this link (welcome.features). */
        val termEnabled: Boolean
        suspend fun send(message: ClientMessage)
        suspend fun sendBinary(frame: ByteArray)

        /** Calls [there] whenever the host says [addr] is there (term.info); returns the stop. */
        fun watch(addr: String, there: () -> Unit): () -> Unit = {}
    }

    companion object {
        /** DATA from the client is cut to this, as the host cuts its own (spec 04, 4.4). */
        const val MAX_DATA = 64 * 1024

        /** Frames for a stream id we don't know yet, kept while an attach is open (the answer may come later). */
        const val MAX_EARLY_BYTES = 1024 * 1024

        /** Least time between two attaches of one stream after the host closed or refused it. */
        const val RETRY_MS = 2_000L
    }

    private val open = mutableListOf<TermStream>()
    private val byId = HashMap<Long, TermStream>()
    private val byReq = HashMap<String, TermStream>()
    private val early = LinkedHashMap<Long, MutableList<ByteArray>>()
    private var earlyBytes = 0

    /** Opens a stream on [addr] at [cols]×[rows], active unless [observe]. Attaches now or after the next welcome. */
    fun open(addr: String, cols: Int, rows: Int, observe: Boolean, history: Int? = null): TermStream {
        val s = TermStream(addr, cols, rows, observe, history)
        scope.launch {
            open.add(s)
            attach(s)
        }
        s.unwatch = port.watch(addr) { scope.launch { termLive(addr) } }
        return s
    }

    // ---------- from the owner ----------

    /** The link is welcomed (again): every open stream attaches. */
    suspend fun welcomed() {
        for (s in open.toList()) {
            s.streamId = null
            attach(s)
        }
    }

    /** The link went down: every stream waits for the next welcome. */
    fun linkLost() {
        byId.clear()
        byReq.clear()
        early.clear()
        earlyBytes = 0
        for (s in open) {
            s.streamId = null
            s.reqId = null
            s.mutableState.value = TermStreamState.Waiting
        }
    }

    /** The host says [addr] is there (term.info): streams the host closed or refused attach again. */
    suspend fun termLive(addr: String) {
        val now = clock.now()
        for (s in open.toList()) {
            if (s.addr != addr) continue
            val st = s.mutableState.value
            if (st !is TermStreamState.Closed && st !is TermStreamState.Failed) continue
            val wait = s.lastAttempt + RETRY_MS - now
            if (wait > 0) {
                // Too soon: try once more when it may (no later term.info comes unless the facts change).
                if (!s.retryHeld) {
                    s.retryHeld = true
                    scope.launch {
                        clock.sleep(wait)
                        s.retryHeld = false
                        termLive(addr)
                    }
                }
                continue
            }
            attach(s)
        }
    }

    /** Handles the stream messages; false when [m] is not one of ours. */
    suspend fun onMessage(m: HostMessage): Boolean {
        when (m) {
            is HostMessage.TermAttached -> {
                val s = byReq.remove(m.reqId)
                if (s == null || s.closed || s.reqId != m.reqId) {
                    // Detached or re-attached meanwhile: free the host's stream.
                    port.send(ClientMessage.TermDetach(m.streamId))
                    dropEarly(m.streamId)
                } else {
                    s.reqId = null
                    s.streamId = m.streamId
                    byId[m.streamId] = s
                    s.mutableState.value = TermStreamState.Live(m.streamId, m.observe, m.automaticInput, m.resizeNotifications)
                    s.out.trySend(TermOutput.Start(m.streamId, m.observe, m.resizeNotifications))
                    early.remove(m.streamId)?.forEach { deliver(s, it) }
                }
                if (byReq.isEmpty()) {
                    early.clear()
                    earlyBytes = 0
                }
                return true
            }
            is HostMessage.TermClosed -> {
                val s = byId.remove(m.streamId) ?: return true
                s.streamId = null
                s.mutableState.value = TermStreamState.Closed(m.reason, m.exit, m.signalName)
                return true
            }
            is HostMessage.Error -> {
                val s = m.reqId?.let { byReq.remove(it) } ?: return false
                if (s.reqId == m.reqId) {
                    s.reqId = null
                    s.mutableState.value = TermStreamState.Failed(m.code, m.message)
                }
                return true
            }
            else -> return false
        }
    }

    /** A binary frame off the link. */
    fun onBinary(bytes: ByteArray) {
        val frame = TermFrames.decode(bytes) ?: return
        val s = byId[frame.streamId]
        if (s == null) {
            if (byReq.isNotEmpty() && earlyBytes + bytes.size <= MAX_EARLY_BYTES) {
                early.getOrPut(frame.streamId) { mutableListOf() }.add(bytes)
                earlyBytes += bytes.size
            }
            return
        }
        deliver(s, bytes)
    }

    private fun deliver(s: TermStream, bytes: ByteArray) {
        val frame = TermFrames.decode(bytes) ?: return
        when (frame.kind) {
            TermFrames.DATA -> if (frame.payload.isNotEmpty()) s.out.trySend(TermOutput.Data(frame.streamId, frame.payload))
            TermFrames.RESIZE -> TermFrames.readResize(frame.payload)?.let { (c, r) -> s.out.trySend(TermOutput.Resize(frame.streamId, c, r)) }
            else -> Unit // nothing else comes from the host
        }
    }

    private fun dropEarly(streamId: Long) {
        early.remove(streamId)?.let { gone -> earlyBytes -= gone.sumOf { it.size } }
    }

    private suspend fun attach(s: TermStream) {
        if (s.closed) return
        s.reqId?.let { byReq.remove(it) }
        s.reqId = null
        if (!port.ready) {
            s.mutableState.value = TermStreamState.Waiting
            return
        }
        if (!port.termEnabled) {
            s.mutableState.value = TermStreamState.Failed("unsupported", "the host does not stream terminals")
            return
        }
        val reqId = newId()
        s.reqId = reqId
        s.lastAttempt = clock.now()
        byReq[reqId] = s
        s.mutableState.value = TermStreamState.Attaching
        port.send(ClientMessage.TermAttach(reqId, s.addr, s.cols, s.rows, s.observe, s.history))
    }

    private suspend fun detachCurrent(s: TermStream) {
        val id = s.streamId ?: return
        s.streamId = null
        byId.remove(id)
        port.send(ClientMessage.TermDetach(id))
    }

    /** One stream's handle. Safe to call from any thread. */
    inner class TermStream internal constructor(
        val addr: String,
        @Volatile internal var cols: Int,
        @Volatile internal var rows: Int,
        @Volatile internal var observe: Boolean,
        internal val history: Int?,
    ) {
        internal val mutableState = MutableStateFlow<TermStreamState>(TermStreamState.Waiting)
        @Volatile internal var unwatch: (() -> Unit)? = null
        internal var retryHeld = false
        val state: StateFlow<TermStreamState> = mutableState.asStateFlow()

        internal val out = Channel<TermOutput>(Channel.UNLIMITED)

        /** Everything for the emulator, across re-attaches ([TermOutput.Start] marks each). One collector. */
        val output: Flow<TermOutput> = out.receiveAsFlow()

        internal var streamId: Long? = null
        internal var reqId: String? = null
        internal var closed = false
        internal var lastAttempt = Long.MIN_VALUE / 2

        /** Whether this stream is (asked to be) an observer. */
        val observing: Boolean get() = observe

        /** [data]'s bytes are in the emulator: give hc the credit back (only to the stream they came on). */
        fun written(data: TermOutput.Data) {
            scope.launch {
                if (streamId == data.streamId && data.bytes.isNotEmpty()) port.sendBinary(TermFrames.credit(data.streamId, data.bytes.size.toLong()))
            }
        }

        /** Keys typed by the person. Dropped while observing or not attached. */
        fun input(bytes: ByteArray) = send(bytes, automatic = false)

        /** The emulator's own replies to queries; DATA unless the attach confirmed `automaticInput`. */
        fun automaticInput(bytes: ByteArray) = send(bytes, automatic = true)

        private fun send(bytes: ByteArray, automatic: Boolean) {
            if (bytes.isEmpty()) return
            scope.launch {
                val live = mutableState.value as? TermStreamState.Live ?: return@launch
                if (live.observe || streamId != live.streamId) return@launch
                val kind = if (automatic && live.automaticInput) TermFrames.AUTOMATIC_INPUT else TermFrames.DATA
                var at = 0
                while (at < bytes.size) {
                    val end = minOf(bytes.size, at + MAX_DATA)
                    port.sendBinary(TermFrames.encode(live.streamId, kind, bytes.copyOfRange(at, end)))
                    at = end
                }
            }
        }

        /** The view's grid. Sent as RESIZE while active and attached; otherwise kept for the next attach. */
        fun resize(cols: Int, rows: Int) {
            if (cols !in 1..MAX_U16 || rows !in 1..MAX_U16) return
            scope.launch {
                if (this@TermStream.cols == cols && this@TermStream.rows == rows) return@launch
                this@TermStream.cols = cols
                this@TermStream.rows = rows
                val live = mutableState.value as? TermStreamState.Live ?: return@launch
                if (!live.observe) port.sendBinary(TermFrames.resize(live.streamId, cols, rows))
            }
        }

        fun focus(focused: Boolean) {
            scope.launch {
                val live = mutableState.value as? TermStreamState.Live ?: return@launch
                if (!live.observe) port.sendBinary(TermFrames.focus(live.streamId, focused))
            }
        }

        /** Switches between active viewer and observer: `term.detach` and a new `term.attach`. */
        fun setObserve(observe: Boolean) {
            scope.launch {
                if (closed || this@TermStream.observe == observe) return@launch
                this@TermStream.observe = observe
                detachCurrent(this@TermStream)
                attach(this@TermStream)
            }
        }

        /** Detaches for good. */
        fun close() {
            // Here, not in the launch: a client already closed cancels it, and the watch would stay.
            unwatch?.invoke()
            unwatch = null
            scope.launch {
                if (closed) return@launch
                closed = true
                open.remove(this@TermStream)
                reqId?.let { byReq.remove(it) }
                reqId = null
                detachCurrent(this@TermStream)
                mutableState.value = TermStreamState.Detached
                out.close()
            }
        }
    }
}
