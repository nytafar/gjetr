// The native view over the host link (spec 05, 4.5-4.6 and 6.2): the phone's SessionClient.
//
//  - `session.open` → `session.snapshot{reqId}`; then `session.patch` by rev. A rev hole sends
//    `session.open` again; patches until the new snapshot are ignored.
//  - After every `welcome` each open session is opened again (U13); the link drop shows as Waiting.
//  - A rotation (`/clear`, `--resume`) is an unasked snapshot with `replaces` = the old key: the handle
//    switches and counts the rotation, so the UI clears its fold memory.
//  - The phone holds the session in the middle plus the last one for 30 s (spec 05, 4.6), at most 4.
//  - Handles are by addr, the host's hold is by key: two addrs can be one session (a managed Codex's server
//    terminal and its TUI). Every handle on a key gets its frames, and `session.close` goes with the last.
//  - Prompts show a local "Sending…" row until the host acks (the host's rows take over, U98); a failed
//    send keeps the row with its error, and "Retry" sends the same promptId (idempotent, U100).
//
// All state is touched on the owner's single-threaded scope; the handle's methods hop onto it.
package no.nyta.gjetrlive.core

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.withTimeoutOrNull

sealed interface SessionPhase {
    /** `session.open` sent, no snapshot yet. */
    data object Opening : SessionPhase

    data object Live : SessionPhase

    /** The link is down; the session opens again after `welcome`. */
    data object Waiting : SessionPhase

    /** The host closed the session (`session.closed`). */
    data class Closed(val reason: ClosedReason) : SessionPhase

    /** The host refused `session.open` (`no-session` with the why, `unknown-terminal`, ...). */
    data class Failed(val code: String, val message: String) : SessionPhase
}

/** A prompt sent from this phone that the host hasn't acked yet, or that failed to send. */
data class LocalPrompt(val promptId: String, val text: String, val whenTo: PromptWhen, val error: String? = null)

data class SessionUi(
    val addr: String,
    val view: SessionView? = null,
    val phase: SessionPhase = SessionPhase.Opening,
    val loadingEarlier: Boolean = false,
    val local: List<LocalPrompt> = emptyList(),
    /** Bumped on each rotation, with the key it replaced (fold memory for that key goes). */
    val rotations: Int = 0,
    val replacedKey: String? = null,
)

class Sessions internal constructor(private val scope: CoroutineScope, private val port: Port, private val clock: Clock) {
    interface Port {
        val ready: Boolean
        val enabled: Boolean
        val markdownEnabled: Boolean get() = false
        suspend fun send(message: ClientMessage)
        fun newId(): String
        suspend fun request(timeoutMs: Long, make: (String) -> ClientMessage): HostMessage
    }

    companion object {
        const val DEFAULT_TURNS = 20
        const val EARLIER_TURNS = 20
        const val LINGER_MS = 30_000L
        const val MAX_OPEN = 4
        const val REQUEST_TIMEOUT_MS = 15_000L
    }

    private val handles = LinkedHashMap<String, Session>() // by addr

    /**
     * The session on [addr], opened if it isn't. Call [Session.release] when it leaves the middle; it
     * stays open for [LINGER_MS] in case it comes back.
     */
    suspend fun open(addr: String, turns: Int = DEFAULT_TURNS): Session = scope.async {
        val h = handles[addr]
        if (h != null) {
            h.refs++
            h.linger?.cancel()
            h.linger = null
            // Most recent last, for the cap below.
            handles.remove(addr)
            handles[addr] = h
            if (h.state.value.phase is SessionPhase.Failed || h.state.value.phase is SessionPhase.Closed) h.reopen()
            h
        } else {
            val s = Session(addr, turns)
            s.refs = 1
            handles[addr] = s
            trim()
            s.reopen()
            s
        }
    }.await()

    /**
     * One look at [addr]'s session without holding it: opens with [turns] turns, waits for the snapshot,
     * closes again unless someone else holds it. Null when it doesn't come within [timeoutMs].
     */
    suspend fun peek(addr: String, turns: Int = 1, timeoutMs: Long = 8_000): SessionView? {
        val s = open(addr, turns)
        return try {
            withTimeoutOrNull(timeoutMs) {
                s.state.first { it.phase !is SessionPhase.Opening && it.phase !is SessionPhase.Waiting }.view
            }
        } finally {
            s.release(linger = false)
        }
    }

    /** Snapshot of the sessions held now, by addr. */
    val open: List<String> get() = handles.keys.toList()

    private fun trim() {
        while (handles.size > MAX_OPEN) {
            val idle = handles.values.firstOrNull { it.refs == 0 } ?: return
            idle.closeNow()
        }
    }

    internal suspend fun welcomed() {
        for (h in handles.values.toList()) h.reopen()
    }

    internal fun linkLost() {
        for (h in handles.values) {
            h.openReqId = null
            h.set { copy(phase = SessionPhase.Waiting, loadingEarlier = false) }
        }
    }

    /** Takes the session.* messages and errors for `session.open`; true when it was one. */
    internal suspend fun onMessage(m: HostMessage): Boolean {
        when (m) {
            is HostMessage.SessionSnapshot -> {
                val asked = m.reqId?.let { r -> handles.values.firstOrNull { it.openReqId == r } }
                // Unasked (a rotation, a patch too big): every handle on the session takes it.
                val hs = asked?.let(::listOf)
                    ?: m.replaces?.let { old -> keyed(old) }?.takeIf { it.isNotEmpty() }
                    ?: keyed(m.sessionKey).takeIf { it.isNotEmpty() }
                    ?: handles[m.addr]?.let(::listOf)
                    ?: run {
                        // Closed here before its snapshot came (a cold session's snapshot waits for its source):
                        // the host holds it open for us, so close it there too.
                        port.send(ClientMessage.SessionClose(m.sessionKey))
                        return true
                    }
                for (h in hs) h.snapshot(m)
            }
            is HostMessage.SessionPatch -> for (h in keyed(m.sessionKey)) h.patch(m)
            is HostMessage.SessionClosed -> for (h in keyed(m.sessionKey)) {
                h.openReqId = null
                h.set { copy(phase = SessionPhase.Closed(m.reason)) }
            }
            is HostMessage.Error -> {
                val h = handles.values.firstOrNull { it.openReqId != null && it.openReqId == m.reqId } ?: return false
                h.openReqId = null
                h.set { copy(phase = SessionPhase.Failed(m.code, m.message)) }
            }
            else -> return false
        }
        return true
    }

    /** The handles on session [key]: more than one when two terminals are one session. */
    private fun keyed(key: String): List<Session> = handles.values.filter { it.key == key }

    inner class Session internal constructor(val addr: String, private val turns: Int) {
        private val mutable = MutableStateFlow(SessionUi(addr))
        val state: StateFlow<SessionUi> = mutable.asStateFlow()
        private val appliedFrames = MutableSharedFlow<HostMessage>(extraBufferCapacity = 256, onBufferOverflow = BufferOverflow.DROP_OLDEST)

        /**
         * Each `session.snapshot`, `session.patch` and `session.page` once it is in [state], in order: what the
         * web native view (design 07, F2) is sent. A collector that falls behind loses the oldest, sees a
         * rev hole and asks for the session again ([SessionView.toSnapshot]).
         */
        val applied: SharedFlow<HostMessage> = appliedFrames.asSharedFlow()
        internal var refs = 0
        internal var linger: Job? = null
        internal var openReqId: String? = null
        private var resyncing = false
        private var gone = false

        internal val key: String? get() = state.value.view?.sessionKey

        internal fun set(change: SessionUi.() -> SessionUi) = mutable.update(change)

        internal suspend fun reopen() {
            if (gone) return
            if (!port.ready) {
                set { copy(phase = SessionPhase.Waiting) }
                return
            }
            if (!port.enabled) {
                set { copy(phase = SessionPhase.Failed("unsupported", "")) }
                return
            }
            val reqId = port.newId()
            openReqId = reqId
            resyncing = true
            if (state.value.phase !is SessionPhase.Live || state.value.view == null) set { copy(phase = SessionPhase.Opening) }
            port.send(ClientMessage.SessionOpen(reqId, addr, turns.takeIf { it != DEFAULT_TURNS }))
        }

        internal fun snapshot(m: HostMessage.SessionSnapshot) {
            openReqId = null
            resyncing = false
            val old = key
            val rotated = old != null && m.sessionKey != old
            set {
                copy(
                    view = SessionView.of(m),
                    phase = SessionPhase.Live,
                    loadingEarlier = false,
                    rotations = if (rotated) rotations + 1 else rotations,
                    replacedKey = if (rotated) old else replacedKey,
                )
            }
            appliedFrames.tryEmit(m)
        }

        internal suspend fun patch(m: HostMessage.SessionPatch) {
            if (resyncing) return
            val view = state.value.view ?: return
            val next = SessionReducer.patched(view, m)
            if (next == null) {
                reopen()
                return
            }
            set { copy(view = next) }
            appliedFrames.tryEmit(m)
        }

        /**
         * Sends a prompt (`now`, `steer`); throws [RequestException]. The local row shows until the host has
         * it: the `ack`, or the host's own row with [promptId] in a patch, whichever comes first (the row
         * is proof of receipt, and the fake host's scripted cases send only the row).
         */
        suspend fun prompt(text: String, whenTo: PromptWhen, promptId: String = port.newId()) {
            val key = scope.async { key }.await() ?: throw RequestException("not-open", "The session is not open")
            val row = !text.trimStart().startsWith("/") // U99: commands get no pending row
            if (row) set { copy(local = local.filter { it.promptId != promptId } + LocalPrompt(promptId, text, whenTo)) }
            try {
                coroutineScope {
                    val acked = async { port.request(REQUEST_TIMEOUT_MS) { ClientMessage.SessionPrompt(it, key, promptId, text, whenTo) } }
                    val seen = async { state.first { s -> s.view?.rows?.any { it.promptId == promptId } == true } }
                    select {
                        acked.onAwait { seen.cancel() }
                        seen.onAwait { acked.cancel() }
                    }
                }
                set { copy(local = local.filter { it.promptId != promptId }) }
            } catch (e: RequestException) {
                if (row) set { copy(local = local.map { if (it.promptId == promptId) it.copy(error = errorText(e)) else it }) }
                throw e
            }
        }

        /** Opens it again after the host refused or closed it («Try again»); a live session is left as it is. */
        fun retry() {
            scope.launch {
                val phase = state.value.phase
                if (phase is SessionPhase.Failed || phase is SessionPhase.Closed) reopen()
            }
        }

        /** Sends a failed local prompt again with the same promptId. */
        suspend fun retryLocal(promptId: String) {
            val p = state.value.local.firstOrNull { it.promptId == promptId } ?: return
            set { copy(local = local.map { if (it.promptId == promptId) it.copy(error = null) else it }) }
            runCatching { prompt(p.text, p.whenTo, p.promptId) }
        }

        fun discardLocal(promptId: String) = set { copy(local = local.filter { it.promptId != promptId }) }

        /** `retry` / `send-anyway` on a host row (unconfirmed, failed). Throws [RequestException]. */
        suspend fun rowAction(promptId: String, action: QueueAction) {
            val key = requireKey()
            port.request(REQUEST_TIMEOUT_MS) { ClientMessage.SessionQueue(it, key, promptId, action) }
        }

        /** Answers the pending request. Throws [RequestException] (`request-gone`, `unsupported`, ...). */
        suspend fun answer(requestId: String, answer: WaitingAnswer): HostMessage.SessionAnswered {
            val key = requireKey()
            return port.request(REQUEST_TIMEOUT_MS) { ClientMessage.SessionAnswer(it, key, requestId, answer) } as? HostMessage.SessionAnswered
                ?: HostMessage.SessionAnswered("ack", ok = true)
        }

        suspend fun interrupt() {
            val key = requireKey()
            port.request(REQUEST_TIMEOUT_MS) { ClientMessage.SessionInterrupt(it, key) }
        }

        suspend fun setting(setting: SettingName, value: String) {
            val key = requireKey()
            port.request(REQUEST_TIMEOUT_MS) { ClientMessage.SessionSetting(it, key, setting, value, SettingScope.SESSION) }
        }

        /** Fetches [EARLIER_TURNS] older turns (`session.earlier`). */
        suspend fun earlier() {
            val view = state.value.view ?: return
            val first = view.turns.firstOrNull() ?: return
            if (!view.earlier.more || state.value.loadingEarlier) return
            set { copy(loadingEarlier = true) }
            try {
                val page = port.request(REQUEST_TIMEOUT_MS) {
                    ClientMessage.SessionEarlier(it, view.sessionKey, first.id, EARLIER_TURNS)
                } as HostMessage.SessionPage
                scope.async {
                    set { copy(view = this.view?.let { v -> SessionReducer.paged(v, page) }, loadingEarlier = false) }
                    appliedFrames.tryEmit(page)
                }.await()
            } catch (e: RequestException) {
                set { copy(loadingEarlier = false) }
                throw e
            }
        }

        suspend fun readMarkdown(sessionKey: String, reference: String): HostMessage.SessionMarkdown {
            if (!port.markdownEnabled) throw RequestException("unsupported", "This host does not support Markdown previews.")
            val key = requireKey()
            if (key != sessionKey) throw RequestException("stale", "The session changed before the file could open.")
            return port.request(REQUEST_TIMEOUT_MS) { ClientMessage.SessionReadMarkdown(it, key, reference) } as? HostMessage.SessionMarkdown
                ?: throw RequestException("unsupported", "This host does not support Markdown previews.")
        }

        private suspend fun requireKey(): String =
            scope.async { key }.await() ?: throw RequestException("not-open", "The session is not open")

        /** The UI stops showing it; it stays open [LINGER_MS] (or closes now with [linger] false). */
        fun release(linger: Boolean = true) {
            scope.launch {
                if (refs > 0) refs--
                if (refs > 0) return@launch
                if (!linger) {
                    closeNow()
                    return@launch
                }
                this@Session.linger?.cancel()
                this@Session.linger = scope.launch {
                    clock.sleep(LINGER_MS)
                    if (refs == 0) closeNow()
                }
            }
        }

        internal fun closeNow() {
            if (gone) return
            gone = true
            linger?.cancel()
            handles.remove(addr)
            val k = key
            openReqId = null
            // The host holds a session once per link, whatever addr opened it: another handle may still show it.
            if (k != null && keyed(k).isEmpty()) scope.launch { port.send(ClientMessage.SessionClose(k)) }
        }
    }

    private fun errorText(e: RequestException): String = e.message ?: e.code
}
