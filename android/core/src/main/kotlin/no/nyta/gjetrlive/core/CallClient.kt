// CallClient: the client side of wire protocol v1 (design 02, 4.8). Mirrors the TS reference
// packages/client/src/callClient.ts; both are checked against fixtures/client-scenarios (the README
// there lists the rules). All state lives on one confined dispatcher, so the fields below are only
// touched from one coroutine at a time (the "one inbox" shape of Codync's ProviderEngine).
package no.nyta.gjetrlive.core

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import java.util.UUID
import kotlin.coroutines.ContinuationInterceptor

@Serializable
enum class LinkState { @SerialName("down") DOWN, @SerialName("connecting") CONNECTING, @SerialName("up") UP }

/**
 * PARKED (design 06): the host stopped the voice session and the peer is gone; the call goes on.
 * RESUMING: a fresh offer is on its way (`call.resume`); `call.resumed` makes it CONNECTING again.
 */
@Serializable
enum class CallPhase {
    @SerialName("starting") STARTING,
    @SerialName("connecting") CONNECTING,
    @SerialName("active") ACTIVE,
    @SerialName("parked") PARKED,
    @SerialName("resuming") RESUMING,
}

@Serializable
data class CallView(
    val callId: String,
    val lineId: String,
    val phase: CallPhase,
    val muted: Boolean,
    val held: Boolean = false,
    /** Handoffs on the call's line that the agent has not answered yet (sent or working). */
    val working: Set<String> = emptySet(),
    /** When someone last spoke on the call's line ([Clock.now]), from its captions; null: not yet. */
    val spokeAt: Long? = null,
)

/** A request (`line.read`, `line.history`) that failed: the host's `error` code, `timeout`, `link-lost` or `not-connected`. */
class RequestException(val code: String, message: String) : Exception(message)

@Serializable
data class Caption(val lineId: String, val role: Role, val text: String, val final: Boolean)

@Serializable
data class Attention(val lineId: String, val text: String, val delegationId: String? = null)

@Serializable
data class ClientError(val code: String, val message: String)

@Serializable
data class ClientState(
    val link: LinkState = LinkState.DOWN,
    val host: HostInfo? = null,
    val lines: List<LineInfo> = emptyList(),
    val call: CallView? = null,
    val captions: List<Caption> = emptyList(),
    val attention: List<Attention> = emptyList(),
    val lastError: ClientError? = null,
    /** What the host turned on for this link (welcome.features); empty for an older host. */
    val hostFeatures: List<String> = emptyList(),
    /** The workspace (spec 04, 4.2) once the host has sent it; null without the `workspace` feature. */
    val workspace: WorkspaceView? = null,
    /** The host's "Require a tap to approve" (`host.settings`); null until the host has said. */
    val requireTap: Boolean? = null,
    /** The host's "Park the call after" in seconds, 0 = never (design 06); null from a host that does not park. */
    val parkAfterSec: Int? = null,
)

/** What is in the middle, for `ui.focus` (spec 04, 4.7; spec 05, 7). */
data class Focus(
    val view: FocusView,
    val addr: String? = null,
    val lineId: String? = null,
    val turnId: String? = null,
    val requestId: String? = null,
    val following: Boolean? = null,
)

class CallClient(
    private val connector: HostConnector,
    private val endpoint: String,
    private val device: LocalDevice,
    private val mediaFactory: () -> MediaPeer,
    scope: CoroutineScope,
    private val clock: Clock = SystemClock,
    private val app: AppInfo = AppInfo("gjetr-live-android", "0.1.0"),
    private val newId: () -> String = { UUID.randomUUID().toString() },
    /** What `hello` asks for (spec 04, 4.1). The watch asks for nothing, and its hello is unchanged. */
    private val features: List<Feature> = emptyList(),
    /** Where `usage` goes (design 10, 1.7) when this link asks for [Feature.USAGE]. The state holds no copy of it. */
    private val usage: UsageShelf? = null,
) {
    companion object {
        val RECONNECT_DELAYS_MS = listOf(1_000L, 2_000L, 5_000L)
        const val MAX_CAPTIONS = 20
        const val DEFAULT_GRACE_MS = 30_000L
        const val REQUEST_TIMEOUT_MS = 10_000L
        const val FOCUS_QUIET_MS = 300L
        /** [ClientState.lastError] code: a resume never reached the host and the call is parked again. */
        const val RESUME_FAILED = "resume-failed"
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    private val confined: CoroutineDispatcher =
        ((scope.coroutineContext[ContinuationInterceptor] as? CoroutineDispatcher) ?: Dispatchers.Default).limitedParallelism(1)
    private val job = SupervisorJob(scope.coroutineContext[Job])
    private val scope = CoroutineScope(scope.coroutineContext + job + confined)

    private val mutable = MutableStateFlow(ClientState())
    val state: StateFlow<ClientState> = mutable.asStateFlow()

    private var link: HostLink? = null
    private var ready = false
    private var plan: MediaPlan? = null
    private var graceMs = DEFAULT_GRACE_MS
    private var media: MediaPeer? = null
    private var attempt = 0
    private var retryJob: Job? = null
    private var graceJob: Job? = null
    private var mediaGen = 0
    /** Open requests by reqId; answered by the host message with the same reqId, failed when the link goes. */
    private val pending = HashMap<String, CompletableDeferred<HostMessage>>()
    private val workspaceState = WorkspaceState()
    /** The terminal in the middle (`term.looking`), sent again after each welcome. */
    private var lookingAt: String? = null

    /** Terminal streams on this client's link (spec 04, 4.4). */
    val terms: TermStreams = TermStreams(this.scope, object : TermStreams.Port {
        override val ready: Boolean get() = this@CallClient.ready
        override val termEnabled: Boolean get() = Feature.TERM.wire in state.value.hostFeatures
        override suspend fun send(message: ClientMessage) = this@CallClient.send(message)
        override suspend fun sendBinary(frame: ByteArray) {
            val l = link ?: return
            if (!ready) return
            try {
                l.sendBinary(frame)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // The link is going away; its close path handles the rest.
            }
        }
    }, clock, newId)

    /** The native view on this client's link (spec 05, 4.5-4.6). */
    val sessions: Sessions = Sessions(this.scope, object : Sessions.Port {
        override val ready: Boolean get() = this@CallClient.ready
        override val enabled: Boolean get() = Feature.SESSION.wire in state.value.hostFeatures
        override val markdownEnabled: Boolean get() = Feature.SESSION_MARKDOWN.wire in state.value.hostFeatures
        override suspend fun send(message: ClientMessage) = this@CallClient.send(message)
        override fun newId(): String = this@CallClient.newId()
        override suspend fun request(timeoutMs: Long, make: (String) -> ClientMessage): HostMessage = this@CallClient.request(timeoutMs, make)
    }, clock)

    private var focus: Focus? = null
    private var focusRev = 0
    private var focusJob: Job? = null

    @Volatile private var closed = false

    init {
        this.scope.launch { open() }
    }

    private inline fun set(change: ClientState.() -> ClientState) = mutable.update(change)

    private suspend fun send(message: ClientMessage) {
        val l = link ?: return
        if (!ready) return
        try {
            l.send(message)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // The link is going away; its close path handles the rest.
        }
    }

    // ---------- link ----------

    private fun open() {
        if (closed) return
        set { copy(link = LinkState.CONNECTING) }
        scope.launch {
            val l = try {
                connector.connect(endpoint, device)
            } catch (e: CancellationException) {
                // A timeout inside the attempt (withTimeout throws a CancellationException) is a failed attempt,
                // not the end of the client: rethrowing it here ended the retry loop for good.
                currentCoroutineContext().ensureActive()
                set { copy(link = LinkState.DOWN) }
                scheduleRetry()
                return@launch
            } catch (_: Exception) {
                set { copy(link = LinkState.DOWN) }
                scheduleRetry()
                return@launch
            }
            if (closed) {
                l.close()
                return@launch
            }
            link = l
            ready = false
            try {
                l.send(ClientMessage.Hello(listOf(PROTOCOL), app, features.map { it.wire }.takeIf { it.isNotEmpty() }))
                val frames = launch { l.binary.collect { if (link === l) terms.onBinary(it) } }
                try {
                    l.incoming.collect { onMessage(it) }
                } finally {
                    frames.cancel()
                }
            } catch (e: CancellationException) {
                currentCoroutineContext().ensureActive() // as above: only our own cancellation ends the loop
            } catch (_: Exception) {
                // Treated as a closed link below.
            }
            if (link === l) {
                link = null
                ready = false
                l.close()
                set { copy(link = LinkState.DOWN) }
                failPending("link-lost", "lost the host")
                terms.linkLost()
                sessions.linkLost()
                workspaceState.linkLost()
                if (state.value.call != null) startGrace()
                scheduleRetry()
            }
        }
    }

    private fun failPending(code: String, message: String) {
        val open = pending.values.toList()
        pending.clear()
        open.forEach { it.completeExceptionally(RequestException(code, message)) }
    }

    private fun scheduleRetry() {
        if (closed) return
        retryJob?.cancel()
        val delayMs = RECONNECT_DELAYS_MS[minOf(attempt, RECONNECT_DELAYS_MS.size - 1)]
        attempt++
        retryJob = scope.launch {
            clock.sleep(delayMs)
            retryJob = null
            open()
        }
    }

    /**
     * Tries the link again at once instead of after the rest of the wait (the permanent notification's
     * «Retry now»), and starts the waits over. Nothing while the link is up or an attempt is under way.
     */
    fun retryNow() {
        scope.launch {
            if (closed || retryJob == null) return@launch
            retryJob?.cancel()
            retryJob = null
            attempt = 0
            open()
        }
    }

    private fun startGrace() {
        graceJob?.cancel()
        val ms = graceMs
        graceJob = scope.launch {
            clock.sleep(ms)
            graceJob = null
            if (!ready && state.value.call != null) endLocally(ClientError("link-lost", "lost the host"))
        }
    }

    // ---------- calls ----------

    private fun endLocally(error: ClientError?) {
        mediaGen++
        media?.close()
        media = null
        set { copy(call = null, lastError = error ?: lastError) }
    }

    private suspend fun onMessage(m: HostMessage) {
        when (m) {
            is HostMessage.Welcome -> {
                ready = true
                attempt = 0
                plan = m.mediaPlan
                graceMs = m.limits.linkGraceMs
                graceJob?.cancel()
                graceJob = null
                val mine = state.value.call
                // A result that came while the link was down was missed: forget what was in flight, so music for
                // the agent's work does not play on for an answer already spoken.
                set { copy(link = LinkState.UP, host = m.host, lines = m.snapshot.lines, hostFeatures = m.features ?: emptyList(), call = call?.copy(working = emptySet())) }
                lookingAt?.let { send(ClientMessage.TermLooking(it, true)) }
                focus?.let { sendFocus(it) }
                terms.welcomed()
                sessions.welcomed()
                if (mine != null && mine.phase != CallPhase.STARTING && m.snapshot.calls.none { it.callId == mine.callId }) {
                    endLocally(ClientError("call-gone", "the call ended while the link was down"))
                }
            }
            is HostMessage.SnapshotMsg -> set { copy(lines = m.snapshot.lines) }
            is HostMessage.Lines -> set { copy(lines = m.lines) }
            is HostMessage.CallAccepted -> {
                val call = state.value.call
                val peer = media
                if (call == null || call.callId != m.callId || call.phase != CallPhase.STARTING || peer == null) return // duplicate or stale
                set { copy(call = call.copy(phase = CallPhase.CONNECTING)) }
                acceptAnswer(peer, call.callId, m.media)
            }
            is HostMessage.CallRejected ->
                if (state.value.call?.callId == m.callId) endLocally(ClientError(m.code.wire, m.message))
            is HostMessage.CallEnded ->
                if (state.value.call?.callId == m.callId) {
                    endLocally(if (m.reason == EndReason.HANGUP) null else ClientError(m.reason.wire, m.message ?: m.reason.wire))
                }
            is HostMessage.Event -> when (val ev = m.event) {
                is LineEvent.Transcript -> set {
                    val caps = captions.toMutableList()
                    // A partial is replaced in place by the next caption of the same role and line, even
                    // when the other role spoke in between (the voice often answers before the user's final).
                    val caption = Caption(m.lineId, ev.role, ev.text, ev.final)
                    val i = caps.indexOfLast { !it.final && it.role == ev.role && it.lineId == m.lineId }
                    if (i >= 0) caps[i] = caption else caps.add(caption)
                    copy(captions = caps.takeLast(MAX_CAPTIONS), call = call?.let { if (it.lineId == m.lineId) it.copy(spokeAt = clock.now()) else it })
                }
                is LineEvent.Attention -> set { copy(attention = attention + Attention(m.lineId, ev.text, ev.delegationId)) }
                is LineEvent.Delegation -> set {
                    copy(call = call?.let { c ->
                        if (c.lineId != m.lineId) c
                        else if (ev.state == DelegationState.SENT || ev.state == DelegationState.WORKING) c.copy(working = c.working + ev.delegationId)
                        else c.copy(working = c.working - ev.delegationId)
                    })
                }
            }
            // An error that answers a request goes to that request only (also when it has timed out).
            is HostMessage.Error ->
                if (m.reqId == null) set { copy(lastError = ClientError(m.code, m.message)) }
                else pending.remove(m.reqId)?.completeExceptionally(RequestException(m.code, m.message))
                    ?: (terms.onMessage(m) || sessions.onMessage(m))
            is HostMessage.LineScreen -> pending.remove(m.reqId)?.complete(m)
            is HostMessage.LineHistory -> pending.remove(m.reqId)?.complete(m)
            is HostMessage.Ack -> pending.remove(m.reqId)?.complete(m)
            is HostMessage.SessionPage -> pending.remove(m.reqId)?.complete(m)
            is HostMessage.SessionAnswered -> pending.remove(m.reqId)?.complete(m)
            is HostMessage.TermStarted -> pending.remove(m.reqId)?.complete(m)
            is HostMessage.TermWaiting -> pending.remove(m.reqId)?.complete(m)
            is HostMessage.ClaudeHookState -> pending.remove(m.reqId)?.complete(m)
            is HostMessage.SessionCompletions -> pending.remove(m.reqId)?.complete(m)
            is HostMessage.SessionItemData -> pending.remove(m.reqId)?.complete(m)
            is HostMessage.SessionMarkdown -> pending.remove(m.reqId)?.complete(m)
            is HostMessage.SessionSnapshot, is HostMessage.SessionPatch, is HostMessage.SessionClosed -> sessions.onMessage(m)
            is HostMessage.HostSettings -> set { copy(requireTap = m.requireTap, parkAfterSec = m.parkAfterSec) }
            is HostMessage.Usage -> state.value.host?.let { usage?.accept(it, m.body) }
            is HostMessage.CallParked -> {
                val call = state.value.call
                if (call == null || call.callId != m.callId || (call.phase != CallPhase.ACTIVE && call.phase != CallPhase.CONNECTING)) return
                // The peer goes without a word to the host: its states are not about the call any more.
                mediaGen++
                media?.close()
                media = null
                set { copy(call = call.copy(phase = CallPhase.PARKED)) }
            }
            is HostMessage.CallWake -> {
                val call = state.value.call
                if (call != null && call.callId == m.callId) resumeHere(ResumeWhy.WAKE)
            }
            is HostMessage.CallResumed -> {
                val call = state.value.call
                val peer = media
                if (call == null || call.callId != m.callId || call.phase != CallPhase.RESUMING || peer == null) return // duplicate or stale
                set { copy(call = call.copy(phase = CallPhase.CONNECTING)) }
                acceptAnswer(peer, call.callId, m.media)
            }
            is HostMessage.UiNavigate -> Unit // phase 3
            is HostMessage.Workspace -> {
                val step = workspaceState.apply(m)
                set { copy(workspace = step.view) }
                m.terms.forEach { terms.termLive(it.addr) }
            }
            is HostMessage.WorkspacePatch -> {
                val step = workspaceState.apply(m)
                if (step.sync) send(ClientMessage.WorkspaceSync)
                if (step.view !== state.value.workspace) {
                    set { copy(workspace = step.view) }
                    m.terms?.forEach { terms.termLive(it.addr) }
                }
            }
            is HostMessage.TermAttached, is HostMessage.TermClosed -> terms.onMessage(m)
        }
    }

    /** Starts a call on [lineId]; hangs up a current call first. Throws when the host isn't connected. */
    suspend fun dial(lineId: String) = scope.async { dialHere(lineId) }.await()

    private suspend fun dialHere(lineId: String) {
        val plan = plan
        if (!ready || plan == null) throw IllegalStateException("not connected to the host")
        if (state.value.call != null) hangUpHere()
        val callId = newId()
        val gen = ++mediaGen
        val peer = mediaFactory()
        media = peer
        set { copy(call = CallView(callId, lineId, CallPhase.STARTING, muted = false), lastError = null) }
        watch(peer, gen, callId)
        val offer = try {
            peer.offer(plan)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (gen == mediaGen) endLocally(ClientError("bad-media", e.message ?: e.toString()))
            return
        }
        if (gen != mediaGen) return
        send(ClientMessage.CallStart(callId, lineId, offer))
    }

    private fun acceptAnswer(peer: MediaPeer, callId: String, answer: MediaAnswer) {
        val gen = mediaGen
        scope.launch {
            try {
                peer.accept(answer)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (gen != mediaGen) return@launch
                send(ClientMessage.CallState(callId, media = MediaState.FAILED))
                endLocally(ClientError("bad-media", e.message ?: e.toString()))
            }
        }
    }

    /**
     * Brings the voice back on a parked call (design 06): a new peer, its offer in `call.resume`. Does
     * nothing unless the call is parked, off hold and the host is here. [why]: speech (the phone heard
     * The user start to talk), tap (strip, notification), wake (the host has something to say).
     *
     * Returns whether `call.resume` went to the host. An offer that fails or never finishes gathering
     * parks the call again (the peer goes, the call stays, `lastError` says resume-failed): parking
     * must never end the Android call by itself (13 Dec 13:14:50).
     */
    suspend fun resume(why: ResumeWhy): Boolean = scope.async { resumeHere(why) }.await()

    private suspend fun resumeHere(why: ResumeWhy): Boolean {
        val call = state.value.call ?: return false
        val plan = plan
        if (call.phase != CallPhase.PARKED || call.held || !ready || plan == null) return false
        val gen = ++mediaGen
        val peer = mediaFactory()
        media = peer
        if (call.muted) peer.setMuted(true)
        set { copy(call = call.copy(phase = CallPhase.RESUMING)) }
        watch(peer, gen, call.callId)
        val offer = try {
            peer.offer(plan)
        } catch (e: TimeoutCancellationException) {
            // ICE gathering gave up: a failure of this peer, not a cancellation of the client.
            if (gen == mediaGen) parkAgain(call.callId, e)
            return false
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (gen == mediaGen) parkAgain(call.callId, e)
            return false
        }
        if (gen != mediaGen) return false
        set { copy(lastError = lastError?.takeUnless { it.code == RESUME_FAILED }) }
        send(ClientMessage.CallResume(call.callId, offer, why))
        return true
    }

    /** A resume that never reached the host: drop its peer and stay parked (the host still is). */
    private fun parkAgain(callId: String, e: Exception) {
        mediaGen++
        media?.close()
        media = null
        set {
            val c = call
            if (c == null || c.callId != callId || c.phase != CallPhase.RESUMING) this
            else copy(call = c.copy(phase = CallPhase.PARKED), lastError = ClientError(RESUME_FAILED, "could not bring the voice back: ${e.message ?: e}"))
        }
    }

    /** Reports every state change of [peer] after its initial value, while it is the current peer. */
    private fun watch(peer: MediaPeer, gen: Int, callId: String) {
        var last = peer.state.value
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            peer.state.collect { s ->
                if (s == last) return@collect
                last = s
                if (gen != mediaGen) return@collect
                val call = state.value.call
                if (call == null || call.callId != callId) return@collect
                send(ClientMessage.CallState(callId, media = s))
                if (s == MediaState.CONNECTED) {
                    set { copy(call = this.call?.let { if (it.callId == callId) it.copy(phase = CallPhase.ACTIVE) else it }) }
                } else if (s == MediaState.FAILED) {
                    endLocally(ClientError("media-failed", "media connection failed"))
                }
            }
        }
    }

    /** Ends the call. [why] goes to the host as `call.end`'s reason (who hung up: user, telecom, …) for its log. */
    suspend fun hangUp(why: String? = null) = scope.async { hangUpHere(why) }.await()

    private suspend fun hangUpHere(why: String? = null) {
        val call = state.value.call ?: return
        send(ClientMessage.CallEnd(call.callId, why))
        // A resume that failed earlier is not why this call ends.
        set { copy(lastError = lastError?.takeUnless { it.code == RESUME_FAILED }) }
        endLocally(null)
    }

    fun setMuted(muted: Boolean) {
        scope.launch {
            val call = state.value.call ?: return@launch
            media?.setMuted(muted)
            set { copy(call = this.call?.let { if (it.callId == call.callId) it.copy(muted = muted) else it }) }
            send(ClientMessage.CallState(call.callId, muted = muted))
        }
    }

    /**
     * Puts the call on hold or takes it off (`call.state{held}`). While held the peer's mic and
     * playback are off and the host keeps results unheard. Repeating the current value does nothing,
     * so Telecom's hold and the app's can both call this.
     */
    fun setHeld(held: Boolean) {
        scope.launch {
            val call = state.value.call ?: return@launch
            if (call.held == held) return@launch
            media?.setHeld(held)
            set { copy(call = this.call?.let { if (it.callId == call.callId) it.copy(held = held) else it }) }
            send(ClientMessage.CallState(call.callId, held = held))
        }
    }

    /** The terminal's screen and history (`line.read`), ANSI stripped. Throws [RequestException]. */
    suspend fun readLine(lineId: String, lines: Int? = null, timeoutMs: Long = REQUEST_TIMEOUT_MS): HostMessage.LineScreen =
        request(timeoutMs) { ClientMessage.LineRead(it, lineId, lines) } as HostMessage.LineScreen

    /** The line's log (`line.history`), oldest first. Throws [RequestException]. */
    suspend fun history(lineId: String, limit: Int? = null, timeoutMs: Long = REQUEST_TIMEOUT_MS): List<HistoryItem> =
        (request(timeoutMs) { ClientMessage.LineHistory(it, lineId, limit) } as HostMessage.LineHistory).items

    /**
     * Tells the host the user has read these results (`line.heard`). Send it once they are on screen.
     * `unheard` on the line changes with the host's next `lines`, not here.
     */
    suspend fun markHeard(lineId: String, delegationIds: List<String>) = scope.async {
        if (!ready) throw IllegalStateException("not connected to the host")
        send(ClientMessage.LineHeard(lineId, delegationIds))
    }.await()

    private suspend fun request(timeoutMs: Long, make: (String) -> ClientMessage): HostMessage {
        val reqId = newId()
        val answer = CompletableDeferred<HostMessage>()
        scope.async {
            if (!ready) throw RequestException("not-connected", "not connected to the host")
            pending[reqId] = answer
            send(make(reqId))
        }.await()
        try {
            return withTimeout(timeoutMs) { answer.await() }
        } catch (_: TimeoutCancellationException) {
            throw RequestException("timeout", "the host did not answer in ${timeoutMs / 1000} s")
        } finally {
            if (!answer.isCompleted) scope.launch { pending.remove(reqId) }
        }
    }

    /** Sends text to a line (`line.send`): the same dispatch as a spoken handoff. */
    suspend fun sendText(lineId: String, text: String) = scope.async {
        if (!ready) throw IllegalStateException("not connected to the host")
        send(ClientMessage.LineSend(lineId, newId(), text))
    }.await()

    /** Asks the host for a fresh snapshot. */
    fun sync() {
        scope.launch { send(ClientMessage.Sync) }
    }

    /**
     * Whether [addr] is in the middle with the app in front and the screen on (`term.looking`). Looking
     * at another terminal stops looking at the last; the host hears it again after a reconnect.
     */
    fun setLooking(addr: String, looking: Boolean) {
        scope.launch {
            val current = lookingAt
            if (looking) {
                if (current == addr) return@launch
                if (current != null) send(ClientMessage.TermLooking(current, false))
                lookingAt = addr
                mutableLooking.value = addr
                send(ClientMessage.TermLooking(addr, true))
            } else if (current == addr) {
                lookingAt = null
                mutableLooking.value = null
                send(ClientMessage.TermLooking(addr, false))
            }
        }
    }

    private val mutableLooking = MutableStateFlow<String?>(null)

    /** The terminal in the middle with the app in front (what [setLooking] said last), for muting its notifications. */
    val looking: StateFlow<String?> = mutableLooking.asStateFlow()

    /** Marks [addr] unread and/or (un)pins it (`term.mark`, answered by `ack`). Throws [RequestException]. */
    /** A Markdown file the session's turns link to (`session.readMarkdown`; feature `session-markdown`). */
    suspend fun readMarkdown(sessionKey: String, reference: String, timeoutMs: Long = REQUEST_TIMEOUT_MS): HostMessage.SessionMarkdown {
        if (Feature.SESSION_MARKDOWN.wire !in state.value.hostFeatures) throw RequestException("unsupported", "This host does not support Markdown previews.")
        return request(timeoutMs) { ClientMessage.SessionReadMarkdown(it, sessionKey, reference) } as? HostMessage.SessionMarkdown
            ?: throw RequestException("unsupported", "This host does not support Markdown previews.")
    }

    suspend fun markTerm(addr: String, unread: Boolean = false, pinned: Boolean? = null, timeoutMs: Long = REQUEST_TIMEOUT_MS) {
        request(timeoutMs) { ClientMessage.TermMark(it, addr, unread.takeIf { u -> u }, pinned) }
    }

    // ---------- spec 04 phase 2: start, stop, decide, settings, focus ----------

    /** Starts an agent or a shell (`term.start`); returns `term.started`. Throws [RequestException]. */
    suspend fun startTerm(start: (String) -> ClientMessage.TermStart, timeoutMs: Long = 30_000): HostMessage.TermStarted =
        request(timeoutMs) { start(it) } as HostMessage.TermStarted

    /** Interrupts or kills (and removes) a terminal (`term.stop`). Throws [RequestException]. */
    suspend fun stopTerm(addr: String, how: StopHow, timeoutMs: Long = 20_000) {
        request(timeoutMs) { ClientMessage.TermStop(it, addr, how) }
    }

    /**
     * Godkjenn/Avslå from the notification (`term.decide`). Returns the host's answer (`ack` or
     * `session.answered`). Throws [RequestException]; `request-gone` means someone answered first.
     */
    suspend fun decide(addr: String, requestId: String, decision: Decision, timeoutMs: Long = REQUEST_TIMEOUT_MS): HostMessage =
        request(timeoutMs) { ClientMessage.TermDecide(it, addr, requestId, decision) }

    /** Checks or installs Claude's session hook on [machine] (`claude.hook`). Throws [RequestException]. */
    suspend fun claudeHook(machine: String?, action: HookAction, timeoutMs: Long = 30_000): HostMessage.ClaudeHookState =
        request(timeoutMs) { ClientMessage.ClaudeHook(it, machine, action) } as HostMessage.ClaudeHookState

    /** Sets "Require a tap to approve" on the host. The host's `host.settings` updates [ClientState.requireTap]. */
    suspend fun setRequireTap(on: Boolean, timeoutMs: Long = REQUEST_TIMEOUT_MS) {
        request(timeoutMs) { ClientMessage.HostSetting(it, requireTap = on) }
    }

    /** Sets "Park the call after" on the host (design 06); 0 = never. The host's `host.settings` updates [ClientState.parkAfterSec]. */
    suspend fun setParkAfter(seconds: Int, timeoutMs: Long = REQUEST_TIMEOUT_MS) {
        request(timeoutMs) { ClientMessage.HostSetting(it, parkAfterSec = seconds) }
    }

    /**
     * What is in the middle now. Each change bumps the rev; `ui.focus` goes after [FOCUS_QUIET_MS] of quiet,
     * only to a host with `ui`, and again after each welcome.
     */
    fun setFocus(f: Focus?) {
        scope.launch {
            if (f == focus) return@launch
            focus = f
            focusRev++
            focusJob?.cancel()
            if (f == null) return@launch
            focusJob = scope.launch {
                clock.sleep(FOCUS_QUIET_MS)
                sendFocus(f)
            }
        }
    }

    private suspend fun sendFocus(f: Focus) {
        if (Feature.UI.wire !in state.value.hostFeatures) return
        send(ClientMessage.UiFocus(focusRev, f.view, f.addr, f.lineId, f.turnId, f.requestId, f.following))
    }

    fun close() {
        if (closed) return
        closed = true
        CoroutineScope(confined).launch {
            retryJob?.cancel()
            graceJob?.cancel()
            mediaGen++
            media?.close()
            media = null
            link?.close()
            link = null
            failPending("closed", "the client was closed")
            job.cancel()
        }
    }
}
