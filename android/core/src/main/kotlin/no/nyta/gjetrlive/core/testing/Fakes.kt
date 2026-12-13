// Fakes for the client's seams. Mirrors packages/client/src/testing/index.ts; the scenario fixtures
// rely on the fake offer SDP being exactly FAKE_OFFER_SDP.
package no.nyta.gjetrlive.core.testing

import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.receiveAsFlow
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.CallSurface
import no.nyta.gjetrlive.core.ClientMessage
import no.nyta.gjetrlive.core.HostConnector
import no.nyta.gjetrlive.core.HostLink
import no.nyta.gjetrlive.core.HostMessage
import no.nyta.gjetrlive.core.LineInfo
import no.nyta.gjetrlive.core.LocalDevice
import no.nyta.gjetrlive.core.MediaAnswer
import no.nyta.gjetrlive.core.MediaOffer
import no.nyta.gjetrlive.core.MediaPeer
import no.nyta.gjetrlive.core.MediaPlan
import no.nyta.gjetrlive.core.MediaState
import java.io.IOException

const val FAKE_OFFER_SDP = "v=0 fake-offer"

class FakeMediaPeer : MediaPeer {
    var plan: MediaPlan? = null; private set
    var answer: MediaAnswer? = null; private set
    var muted = true; private set
    var held = false; private set
    var closed = false; private set
    private val mutable = MutableStateFlow(MediaState.CONNECTING)
    override val state: StateFlow<MediaState> = mutable.asStateFlow()

    /** Runs inside [offer] before it answers: throw to fail it, suspend to make it slow. */
    var onOffer: (suspend () -> Unit)? = null

    override suspend fun offer(plan: MediaPlan): MediaOffer {
        this.plan = plan
        onOffer?.invoke()
        return MediaOffer.webrtc(FAKE_OFFER_SDP)
    }

    override suspend fun accept(answer: MediaAnswer) { this.answer = answer }
    override fun setMuted(muted: Boolean) { this.muted = muted }
    override fun setHeld(held: Boolean) { this.held = held }
    override fun close() { closed = true }

    /** The peer reports [s]. */
    fun emit(s: MediaState) { mutable.value = s }
}

/** An in-memory host side. Thread-safe enough for tests on one dispatcher. */
@OptIn(kotlinx.coroutines.DelicateCoroutinesApi::class)
class FakeConnector : HostConnector {
    /** Whether connect() succeeds. */
    @Volatile var up = true
    /** Messages the client sent, oldest first, across links. */
    val sent: MutableList<ClientMessage> = java.util.Collections.synchronizedList(mutableListOf())
    @Volatile var attempts = 0; private set
    @Volatile private var current: FakeLink? = null

    val connected: Boolean get() = current?.isClosed == false

    override suspend fun connect(endpoint: String, device: LocalDevice): HostLink {
        attempts++
        if (!up) throw IOException("host unreachable")
        return FakeLink().also { current = it }
    }

    /** Binary messages the client sent, oldest first, across links. */
    val sentBinary: MutableList<ByteArray> = java.util.Collections.synchronizedList(mutableListOf())

    fun deliver(message: HostMessage) {
        val link = current ?: error("no link to deliver on")
        link.channel.trySend(message)
    }

    fun deliverBinary(bytes: ByteArray) {
        val link = current ?: error("no link to deliver on")
        link.binaryChannel.trySend(bytes)
    }

    /** Closes the current link from the host side and keeps connect() failing until up = true. */
    fun drop() {
        up = false
        current?.let {
            it.channel.close()
            it.binaryChannel.close()
        }
        current = null
    }

    private inner class FakeLink : HostLink {
        val channel = Channel<HostMessage>(Channel.UNLIMITED)
        val binaryChannel = Channel<ByteArray>(Channel.UNLIMITED)
        val isClosed: Boolean get() = channel.isClosedForSend
        override val incoming: Flow<HostMessage> = channel.receiveAsFlow()
        override val binary: Flow<ByteArray> = binaryChannel.receiveAsFlow()

        override suspend fun send(message: ClientMessage) {
            if (isClosed) throw IOException("link closed")
            sent.add(message)
        }

        override suspend fun sendBinary(bytes: ByteArray) {
            if (isClosed) throw IOException("link closed")
            sentBinary.add(bytes)
        }

        override fun close() {
            channel.close()
            binaryChannel.close()
            if (current === this) current = null
        }
    }
}

/** Records what it presented and suspends until the call is over, like a real surface. */
class FakeCallSurface : CallSurface {
    val presented: MutableList<LineInfo> = mutableListOf()

    override suspend fun present(call: CallClient, line: LineInfo) {
        presented.add(line)
        call.state.filter { it.call == null }.first()
    }
}
