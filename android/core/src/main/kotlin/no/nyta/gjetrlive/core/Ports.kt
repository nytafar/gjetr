// The client's seams (design 02, 4.8). Adapters: OkHttp3Connector / FakeConnector for HostConnector,
// WebRtcMediaPeer (:android-call) / FakeMediaPeer for MediaPeer, TelecomCallSurface (:app-phone) /
// NotificationCallSurface (:android-call) / FakeCallSurface for CallSurface.
package no.nyta.gjetrlive.core

import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.emptyFlow

/** How this client presents itself in the transport's auth frame. The host assigns the id. */
data class LocalDevice(val kind: DeviceKind, val name: String)

/** One authenticated connection to the host. */
interface HostLink {
    /** Messages from the host; completes when the link closes (either side). */
    val incoming: Flow<HostMessage>

    /**
     * Binary messages from the host (terminal frames, spec 04, 4.4), in their own order. Only links
     * that asked for `term` get any. Completes with [incoming].
     */
    val binary: Flow<ByteArray>
    suspend fun send(message: ClientMessage)

    /** Sends one binary message. Throws when the link is closed. */
    suspend fun sendBinary(bytes: ByteArray)
    fun close()
}

/** Opens a link to the endpoint string (`ws://<ip>:<port>/v1#<token>`). Throws when it can't. */
fun interface HostConnector {
    suspend fun connect(endpoint: String, device: LocalDevice): HostLink
}

/** The client's media. The host never sees audio (design 02, B3). */
interface MediaPeer {
    /** Mic (muted), peer, the plan's data channels before the offer, full ICE gathering. */
    suspend fun offer(plan: MediaPlan): MediaOffer

    /** Sets the answer; the mic opens when the state becomes connected. */
    suspend fun accept(answer: MediaAnswer)
    fun setMuted(muted: Boolean)

    /** On hold: mic and playback off, whatever [setMuted] says; off hold restores both. */
    fun setHeld(held: Boolean)

    /** The peer's state. CallClient reports every change after the initial value. */
    val state: StateFlow<MediaState>

    /**
     * The types of the events the voice provider sends on its data channel (`turn.created assistant`),
     * never their text. CallClient passes them to the host, which logs them.
     */
    val trace: Flow<String> get() = emptyFlow()
    fun close()
}

/** The system's call surface (Telecom on the phone, a CallStyle notification on the watch). */
interface CallSurface {
    /** Shows the call; suspends until the call is over. */
    suspend fun present(call: CallClient, line: LineInfo)
}

/** Time source. In tests [SystemClock] under `runTest` is already virtual (kotlinx `delay`). */
interface Clock {
    fun now(): Long
    suspend fun sleep(ms: Long)
}

object SystemClock : Clock {
    override fun now(): Long = System.currentTimeMillis()
    override suspend fun sleep(ms: Long) = delay(ms)
}
