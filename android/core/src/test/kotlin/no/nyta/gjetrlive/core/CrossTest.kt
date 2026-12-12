package no.nyta.gjetrlive.core

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import no.nyta.gjetrlive.core.testing.FakeMediaPeer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assume.assumeTrue
import org.junit.Test

/**
 * Level 4 (design 02, ch. 7): Kotlin CallClient + OkHttpConnector over a real WebSocket against
 * `gjetr-live serve --fake`. Run by `npm run test:cross` (scripts/test-cross.mjs), which sets
 * GJETR_LIVE_ENDPOINT. The fake host plays: user transcript, delegation, answer, assistant transcript.
 */
class CrossTest {
    private val endpoint = System.getenv("GJETR_LIVE_ENDPOINT").orEmpty()

    // apps/host/src/fake.ts
    private val utterance = "Hvor mange terminaler kjører?"
    private val answerPrefix = "Falsk CoS svarer"

    @Test
    fun `a full call against the fake host`() = runBlocking {
        assumeTrue("GJETR_LIVE_ENDPOINT is not set", endpoint.isNotEmpty())
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val peers = mutableListOf<FakeMediaPeer>()
        val client = CallClient(
            connector = OkHttpConnector(), endpoint = endpoint, device = LocalDevice(DeviceKind.PHONE, "cross"),
            mediaFactory = { FakeMediaPeer().also { synchronized(peers) { peers.add(it) } } }, scope = scope,
            app = AppInfo("gjetr-live-cross", "0"),
        )
        try {
            val up = withTimeout(10_000) { client.state.first { it.link == LinkState.UP && it.lines.isNotEmpty() } }
            val line = up.lines.firstOrNull { it.id == "cos" } ?: up.lines.first()
            println("cross: host ${up.host}, dialing ${line.id}")

            client.dial(line.id)
            withTimeout(10_000) { client.state.first { it.call?.phase == CallPhase.CONNECTING } }
            val peer = synchronized(peers) { peers.single() }
            assertEquals(MediaKind.WEBRTC, peer.plan?.kind)
            peer.emit(MediaState.CONNECTED)
            withTimeout(5_000) { client.state.first { it.call?.phase == CallPhase.ACTIVE } }

            val done = withTimeout(20_000) {
                client.state.first { s ->
                    s.captions.any { it.role == Role.USER && it.final && it.text == utterance } &&
                        s.captions.any { it.role == Role.ASSISTANT && it.final && answerPrefix in it.text }
                }
            }
            println("cross: captions ${done.captions}")
            assertNull(done.lastError)

            client.hangUp()
            val after = client.state.value
            assertNull(after.call)
            assertNull(after.lastError)
            assertEquals(true, peer.closed)
        } finally {
            client.close()
            scope.cancel()
        }
    }
}
