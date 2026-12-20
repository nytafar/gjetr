package no.nyta.gjetrlive.core

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import no.nyta.gjetrlive.core.testing.FAKE_OFFER_SDP
import no.nyta.gjetrlive.core.testing.FakeConnector
import no.nyta.gjetrlive.core.testing.FakeMediaPeer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Design 06: CallClient on a parked call. Only this client parks (the TS and Rust clients never ask for
 * `park`), so these steps live here rather than in fixtures/client-scenarios.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class ParkClientTest {
    private val welcome = HostMessage.Welcome(
        protocol = 1,
        host = HostInfo("h", "laptop", "0"),
        mediaPlan = MediaPlan(MediaKind.WEBRTC, listOf("oai-events")),
        limits = Limits(30_000),
        snapshot = Snapshot(emptyList(), emptyList()),
        features = listOf("park"),
    )
    private val answer = MediaAnswer.webrtc("v=0 fake-answer")
    private val answer2 = MediaAnswer.webrtc("v=0 fake-answer 2")
    private val offer = MediaOffer.webrtc(FAKE_OFFER_SDP)

    private class Rig(val conn: FakeConnector, val client: CallClient, val peers: MutableList<FakeMediaPeer>) {
        val call: CallView? get() = client.state.value.call
        /** How the next peer's offer behaves (see [FakeMediaPeer.onOffer]). */
        var nextOffer: (suspend () -> Unit)? = null
    }

    /** A connected call on cos, or an idle link for tests of the first dial. */
    private fun TestScope.rig(dial: Boolean = true): Rig {
        val conn = FakeConnector()
        val peers = mutableListOf<FakeMediaPeer>()
        var n = 0
        var rig: Rig? = null
        val client = CallClient(
            connector = conn, endpoint = "ws://test#t", device = LocalDevice(DeviceKind.PHONE, "test"),
            mediaFactory = { FakeMediaPeer().also { p -> p.onOffer = rig?.nextOffer; rig?.nextOffer = null; peers.add(p) } }, scope = backgroundScope,
            app = AppInfo("test", "0"), newId = { "id${++n}" }, features = listOf(Feature.SESSION, Feature.PARK),
        )
        runCurrent()
        assertEquals(ClientMessage.Hello(listOf(1), AppInfo("test", "0"), listOf("session", "park")), conn.sent.first())
        conn.deliver(welcome)
        runCurrent()
        if (!dial) return Rig(conn, client, peers).also { rig = it; conn.sent.clear() }
        launch { client.dial("cos") }
        runCurrent()
        conn.deliver(HostMessage.CallAccepted("id1", answer))
        runCurrent()
        peers.last().emit(MediaState.CONNECTED)
        runCurrent()
        conn.sent.clear()
        return Rig(conn, client, peers).also { rig = it }
    }

    @Test
    fun `wake retries a complete offer without candidates before it resumes the same call`() = runTest {
        val r = rig()
        r.conn.deliver(HostMessage.CallParked("id1"))
        r.nextOffer = { CompleteOffer().apply { gathered() }.await({ "" }) }
        r.conn.deliver(HostMessage.CallWake("id1"))
        advanceTimeBy(2_000)
        runCurrent()
        assertEquals(r.client.state.value.lastError?.message, CallPhase.RESUMING, r.call?.phase)
        assertEquals(3, r.peers.size)
        assertTrue(r.peers[1].closed)
        assertEquals(listOf<ClientMessage>(ClientMessage.CallResume("id1", offer, ResumeWhy.WAKE)), r.conn.sent.toList())
        assertEquals(null, r.client.state.value.lastError)
    }

    @Test
    fun `a first dial that times out leaves the call screen and permits another dial`() = runTest {
        val r = rig(dial = false)
        r.nextOffer = { withTimeout(25_000) { awaitCancellation() } }
        val first = async { runCatching { r.client.dial("cos") } }
        runCurrent()
        assertEquals(CallPhase.STARTING, r.call?.phase)
        advanceTimeBy(25_001)
        runCurrent()
        assertEquals(null, r.call)
        assertEquals("bad-media", r.client.state.value.lastError?.code)
        assertTrue(r.peers.single().closed)
        assertEquals(emptyList<ClientMessage>(), r.conn.sent.toList())
        assertTrue(first.await().isSuccess)
        r.client.dial("cos")
        assertEquals(listOf<ClientMessage>(ClientMessage.CallStart("id2", "cos", offer)), r.conn.sent.toList())
    }

    @Test
    fun `the host can end a parked call while a wake offer is gathering`() = runTest {
        val r = rig()
        r.conn.deliver(HostMessage.CallParked("id1"))
        r.nextOffer = { withTimeout(25_000) { awaitCancellation() } }
        r.conn.deliver(HostMessage.CallWake("id1"))
        runCurrent()
        r.conn.deliver(HostMessage.CallEnded("id1", EndReason.IDLE))
        runCurrent()
        assertEquals(null, r.call)
        assertEquals("idle", r.client.state.value.lastError?.code)
        assertTrue(r.peers.last().closed)
        assertEquals(emptyList<ClientMessage>(), r.conn.sent.toList())
    }

    @Test
    fun `losing the link during a wake returns to parked so the new link can wake it`() = runTest {
        val r = rig()
        val finishGathering = CompletableDeferred<Unit>()
        r.nextOffer = { finishGathering.await() }
        r.conn.deliver(HostMessage.CallParked("id1"))
        r.conn.deliver(HostMessage.CallWake("id1"))
        runCurrent()
        r.conn.drop()
        runCurrent()
        assertEquals(CallPhase.PARKED, r.call?.phase)
        assertTrue(r.peers.last().closed)
        assertEquals("resume-failed", r.client.state.value.lastError?.code)

        r.conn.up = true
        advanceTimeBy(1_100)
        runCurrent()
        r.conn.deliver(welcome.copy(snapshot = Snapshot(emptyList(), listOf(CallInfo("id1", "cos", "d", CallInfoState.ACTIVE, "t")))))
        r.conn.deliver(HostMessage.CallWake("id1"))
        runCurrent()
        finishGathering.complete(Unit)
        runCurrent()
        assertEquals(listOf<ClientMessage>(ClientMessage.CallResume("id1", offer, ResumeWhy.WAKE)),
            r.conn.sent.filterIsInstance<ClientMessage.CallResume>())
        assertEquals(null, r.client.state.value.lastError)
    }

    @Test
    fun `redial after a first offer without candidates sends one call start`() = runTest {
        val r = rig(dial = false)
        r.nextOffer = { CompleteOffer().apply { gathered() }.await({ "" }) }
        r.client.dial("cos")
        assertEquals(2, r.peers.size)
        assertTrue(r.peers.first().closed)
        assertEquals(listOf<ClientMessage>(ClientMessage.CallStart("id1", "cos", offer)), r.conn.sent.toList())
        assertEquals(null, r.client.state.value.lastError)
    }

    @Test
    fun `an empty offer on both attempts stays parked and reports the error`() = runTest {
        val r = rig()
        r.conn.deliver(HostMessage.CallParked("id1"))
        runCurrent()
        val empty: suspend () -> Unit = { CompleteOffer().apply { gathered() }.await({ "" }) }
        r.nextOffer = { r.nextOffer = empty; empty() }
        assertEquals(false, r.client.resume(ResumeWhy.TAP))
        assertEquals(CallPhase.PARKED, r.call?.phase)
        assertEquals(ClientError("resume-failed", "could not bring the voice back: the offer has no ICE candidates"),
            r.client.state.value.lastError)
        assertEquals(3, r.peers.size)
        assertTrue(r.peers.all { it.closed })
        assertEquals(emptyList<ClientMessage>(), r.conn.sent.toList())
    }

    @Test
    fun `parked drops the peer without a word, keeps the call, and ignores the old peer`() = runTest {
        val r = rig()
        val first = r.peers.single()
        r.conn.deliver(HostMessage.CallParked("id1"))
        runCurrent()
        assertEquals(CallPhase.PARKED, r.call?.phase)
        assertTrue(first.closed)
        first.emit(MediaState.FAILED) // the host stopped the session; the dropped peer says so
        runCurrent()
        assertEquals(CallPhase.PARKED, r.call?.phase)
        assertEquals(emptyList<ClientMessage>(), r.conn.sent.toList())
        // Parked for another call, or twice: ignored.
        r.conn.deliver(HostMessage.CallParked("other"))
        r.conn.deliver(HostMessage.CallParked("id1"))
        runCurrent()
        assertEquals(CallPhase.PARKED, r.call?.phase)
    }

    @Test
    fun `wake resumes with a fresh offer, and resumed connects the new peer`() = runTest {
        val r = rig()
        r.conn.deliver(HostMessage.CallParked("id1"))
        r.conn.deliver(HostMessage.CallWake("id1"))
        runCurrent()
        assertEquals(2, r.peers.size)
        assertEquals(CallPhase.RESUMING, r.call?.phase)
        assertEquals(listOf<ClientMessage>(ClientMessage.CallResume("id1", offer, ResumeWhy.WAKE)), r.conn.sent.toList())
        r.conn.deliver(HostMessage.CallAccepted("id1", answer2)) // not the answer to a resume: ignored
        runCurrent()
        assertEquals(CallPhase.RESUMING, r.call?.phase)
        r.conn.deliver(HostMessage.CallResumed("id1", answer2))
        runCurrent()
        assertEquals(CallPhase.CONNECTING, r.call?.phase)
        assertEquals(answer2, r.peers.last().answer)
        r.peers.last().emit(MediaState.CONNECTED)
        runCurrent()
        assertEquals(CallPhase.ACTIVE, r.call?.phase)
        assertEquals(ClientMessage.CallState("id1", media = MediaState.CONNECTED), r.conn.sent.last())
        // A second resumed is stale.
        r.conn.deliver(HostMessage.CallResumed("id1", answer))
        runCurrent()
        assertEquals(answer2, r.peers.last().answer)
    }

    @Test
    fun `resume by speech or tap only from parked, once, and not while held`() = runTest {
        val r = rig()
        r.client.resume(ResumeWhy.TAP) // not parked
        assertEquals(1, r.peers.size)
        r.conn.deliver(HostMessage.CallParked("id1"))
        runCurrent()
        r.client.setHeld(true)
        runCurrent()
        r.client.resume(ResumeWhy.SPEECH)
        r.conn.deliver(HostMessage.CallWake("id1"))
        runCurrent()
        assertEquals(1, r.peers.size)
        r.client.setHeld(false)
        runCurrent()
        r.conn.sent.clear()
        r.client.resume(ResumeWhy.SPEECH)
        r.client.resume(ResumeWhy.TAP)
        r.conn.deliver(HostMessage.CallWake("id1"))
        runCurrent()
        assertEquals(2, r.peers.size)
        assertEquals(listOf<ClientMessage>(ClientMessage.CallResume("id1", offer, ResumeWhy.SPEECH)), r.conn.sent.toList())
    }

    @Test
    fun `mute and hold go to the host while parked, and the new peer starts muted`() = runTest {
        val r = rig()
        r.conn.deliver(HostMessage.CallParked("id1"))
        runCurrent()
        r.client.setMuted(true)
        runCurrent()
        assertEquals(ClientMessage.CallState("id1", muted = true), r.conn.sent.last())
        r.client.resume(ResumeWhy.TAP)
        runCurrent()
        assertTrue(r.peers.last().muted)
    }

    @Test
    fun `call ended while parked ends the call`() = runTest {
        val r = rig()
        r.conn.deliver(HostMessage.CallParked("id1"))
        runCurrent()
        r.conn.deliver(HostMessage.CallEnded("id1", EndReason.IDLE))
        runCurrent()
        assertEquals(null, r.call)
        assertEquals("idle", r.client.state.value.lastError?.code)
    }

    @Test
    fun `the new peer failing ends the call as before`() = runTest {
        val r = rig()
        r.conn.deliver(HostMessage.CallParked("id1"))
        r.conn.deliver(HostMessage.CallWake("id1"))
        runCurrent()
        r.conn.deliver(HostMessage.CallResumed("id1", answer2))
        runCurrent()
        r.peers.last().emit(MediaState.FAILED)
        runCurrent()
        assertEquals(null, r.call)
        assertEquals(ClientMessage.CallState("id1", media = MediaState.FAILED), r.conn.sent.last())
    }

    @Test
    fun `a parked call survives a short link drop and resumes after it`() = runTest {
        val r = rig()
        r.conn.deliver(HostMessage.CallParked("id1"))
        runCurrent()
        r.conn.drop()
        runCurrent()
        r.client.resume(ResumeWhy.TAP) // no host: nothing happens
        assertEquals(CallPhase.PARKED, r.call?.phase)
        r.conn.up = true
        advanceTimeBy(1_100)
        runCurrent()
        r.conn.deliver(welcome.copy(snapshot = Snapshot(emptyList(), listOf(CallInfo("id1", "cos", "d", CallInfoState.ACTIVE, "t")))))
        runCurrent()
        assertEquals(CallPhase.PARKED, r.call?.phase)
        r.conn.deliver(HostMessage.CallWake("id1"))
        runCurrent()
        assertEquals(CallPhase.RESUMING, r.call?.phase)
    }

    @Test
    fun `the park setting comes with host settings and is set with host setting`() = runTest {
        val r = rig()
        r.conn.deliver(HostMessage.HostSettings(requireTap = false, parkAfterSec = 15))
        runCurrent()
        assertEquals(15, r.client.state.value.parkAfterSec)
        launch { r.client.setParkAfter(30) }
        runCurrent()
        assertEquals(ClientMessage.HostSetting("id2", parkAfterSec = 30), r.conn.sent.last())
        r.conn.deliver(HostMessage.Ack("id2"))
        runCurrent()
    }

    @Test
    fun `the live providers come with host settings and one is picked with host setting`() = runTest {
        val r = rig()
        val live = LiveChoices("fused", "fused", "mediated")
        val options = LiveOptions(listOf("fused", "stock"), listOf("fused", "stock", "mediated"), listOf("mediated"))
        r.conn.deliver(HostMessage.HostSettings(requireTap = false, parkAfterSec = 15, live = live, liveOptions = options))
        runCurrent()
        assertEquals(live, r.client.state.value.live)
        assertEquals(options, r.client.state.value.liveOptions)
        launch { r.client.setLive(LiveKind.CODEX, "stock") }
        runCurrent()
        assertEquals(ClientMessage.HostSetting("id2", live = LiveChoice(LiveKind.CODEX, "stock")), r.conn.sent.last())
        r.conn.deliver(HostMessage.Ack("id2"))
        r.conn.deliver(HostMessage.HostSettings(requireTap = false, parkAfterSec = 15, live = live.copy(codex = "stock"), liveOptions = options))
        runCurrent()
        assertEquals("stock", r.client.state.value.live?.codex)
        // A host that offers no choice clears it.
        r.conn.deliver(HostMessage.HostSettings(requireTap = false))
        runCurrent()
        assertEquals(null, r.client.state.value.live)
    }

    @Test
    fun `the host's theme is kept in the state, the last one it sent`() = runTest {
        val r = rig()
        val table = ThemeTable(
            theme = "omarchy", mode = ThemeMode.DARK, oled = false, colors = mapOf("canvas" to "#111111"),
            ansi = List(16) { "#222222" }, elev = listOf("none", "0 8px 28px rgba(0, 0, 0, 0.5)", "none"),
        )
        r.conn.deliver(HostMessage.HostTheme("Ristretto", listOf(table)))
        runCurrent()
        assertEquals("Ristretto", r.client.state.value.hostTheme?.name)
        r.conn.deliver(HostMessage.HostTheme("Miasma", listOf(table)))
        runCurrent()
        assertEquals("Miasma", r.client.state.value.hostTheme?.name)
    }

    @Test
    fun `a theme table with anything but plain colours and shadows is refused`() {
        val ok = """{"v":1,"t":"host.theme","name":"x","modes":[{"theme":"omarchy","mode":"dark","oled":false,"colors":{"canvas":"#111111"},"ansi":[${List(16) { "\"#222222\"" }.joinToString(",")}],"elev":["none","none","none"]}]}"""
        assertTrue(Protocol.decodeHostText(ok) is HostMessage.HostTheme)
        for (bad in listOf(
            ok.replace("\"#111111\"", "\"red\""),
            ok.replace("[\"none\",\"none\",\"none\"]", "[\"none\",\"0 0 1px red;}*{color:red\",\"none\"]"),
            ok.replace("\"canvas\"", "\"Canvas;x\""),
            ok.replace("\"oled\":false", "\"oled\":true").replace("\"mode\":\"dark\"", "\"mode\":\"light\""),
            ok.replace(",\"#222222\"]", "]"),
            ok.replace("\"name\":\"x\"", "\"name\":\"\""),
        )) {
            assertTrue(bad, runCatching { Protocol.decodeHostText(bad) }.getOrNull() !is HostMessage.HostTheme)
        }
    }

    // 13 Dec 13:14:38-50: the call parked, and 12 s later the host had call.end («hangup») with no
    // call.resume before it. A resume whose new offer failed sent exactly that: call.end(bad-media),
    // and the Android call went with it. Parking must keep the call; a failed resume parks it again.
    @Test
    fun `a resume whose new offer fails keeps the call parked, and the next resume works`() = runTest {
        val r = rig()
        r.conn.deliver(HostMessage.CallParked("id1"))
        runCurrent()
        r.nextOffer = { throw IllegalStateException("createOffer: boom") }
        assertEquals(false, r.client.resume(ResumeWhy.SPEECH))
        runCurrent()
        assertEquals(CallPhase.PARKED, r.call?.phase)
        assertTrue(r.peers.last().closed)
        assertEquals(emptyList<ClientMessage>(), r.conn.sent.toList())
        assertEquals("resume-failed", r.client.state.value.lastError?.code)
        // Speech, a tap or a wake still bring the voice back.
        assertEquals(true, r.client.resume(ResumeWhy.SPEECH))
        runCurrent()
        assertEquals(CallPhase.RESUMING, r.call?.phase)
        assertEquals(listOf<ClientMessage>(ClientMessage.CallResume("id1", offer, ResumeWhy.SPEECH)), r.conn.sent.toList())
        assertEquals(null, r.client.state.value.lastError) // it worked this time
    }

    @Test
    fun `a failed resume is not why a later hang-up ends the call`() = runTest {
        val r = rig()
        r.conn.deliver(HostMessage.CallParked("id1"))
        runCurrent()
        r.nextOffer = { throw IllegalStateException("boom") }
        r.client.resume(ResumeWhy.TAP)
        r.client.hangUp("user")
        runCurrent()
        assertEquals(null, r.call)
        assertEquals(null, r.client.state.value.lastError)
        assertEquals(ClientMessage.CallEnd("id1", "user"), r.conn.sent.last())
    }

    @Test
    fun `a resume whose ICE gathering times out goes back to parked instead of hanging in resuming`() = runTest {
        val r = rig()
        r.conn.deliver(HostMessage.CallParked("id1"))
        runCurrent()
        r.nextOffer = { withTimeout(25_000) { awaitCancellation() } }
        val resumed = async { r.client.resume(ResumeWhy.SPEECH) }
        runCurrent()
        assertEquals(CallPhase.RESUMING, r.call?.phase)
        advanceTimeBy(25_001)
        runCurrent()
        assertEquals(false, resumed.await())
        assertEquals(CallPhase.PARKED, r.call?.phase)
        assertEquals(emptyList<ClientMessage>(), r.conn.sent.toList())
        r.conn.deliver(HostMessage.CallWake("id1"))
        runCurrent()
        assertEquals(CallPhase.RESUMING, r.call?.phase)
        assertEquals(ClientMessage.CallResume("id1", offer, ResumeWhy.WAKE), r.conn.sent.last())
    }

    @Test
    fun `resume says whether it asked the host, so the parked mic can listen again`() = runTest {
        val r = rig()
        r.conn.deliver(HostMessage.CallParked("id1"))
        runCurrent()
        r.client.setHeld(true)
        runCurrent()
        assertEquals(false, r.client.resume(ResumeWhy.SPEECH))
        r.client.setHeld(false)
        runCurrent()
        assertEquals(true, r.client.resume(ResumeWhy.SPEECH))
        assertEquals(false, r.client.resume(ResumeWhy.SPEECH)) // already resuming
    }

    @Test
    fun `hanging up a parked call still ends it, and says who hung up`() = runTest {
        val r = rig()
        r.conn.deliver(HostMessage.CallParked("id1"))
        runCurrent()
        r.client.hangUp("telecom")
        runCurrent()
        assertEquals(null, r.call)
        assertEquals(listOf<ClientMessage>(ClientMessage.CallEnd("id1", "telecom")), r.conn.sent.toList())
        assertEquals(null, r.client.state.value.lastError)
    }

    @Test
    fun `the call knows which handoffs the agent is working on, and when someone last spoke (issue 9)`() = runTest {
        val r = rig()
        fun ev(line: String, e: LineEvent) = r.conn.deliver(HostMessage.Event("2026-12-14T00:00:00Z", line, null, e))
        ev("cos", LineEvent.Transcript(Role.USER, "check the tests", final = true))
        runCurrent()
        val spoke = r.call?.spokeAt
        assertTrue(spoke != null)
        ev("cos", LineEvent.Delegation("d1", DelegationState.SENT, "check the tests"))
        ev("cos", LineEvent.Delegation("d2", DelegationState.WORKING))
        ev("other", LineEvent.Delegation("d3", DelegationState.SENT))
        runCurrent()
        assertEquals(setOf("d1", "d2"), r.call?.working)
        ev("cos", LineEvent.Delegation("d1", DelegationState.DONE, "green"))
        ev("cos", LineEvent.Delegation("d2", DelegationState.FAILED, "nei"))
        runCurrent()
        assertEquals(emptySet<String>(), r.call?.working)
        // A link that comes back forgets what was in flight: its answer may have come meanwhile.
        ev("cos", LineEvent.Delegation("d4", DelegationState.WORKING))
        runCurrent()
        r.conn.deliver(welcome.copy(snapshot = Snapshot(emptyList(), listOf(CallInfo("id1", "cos", "test", CallInfoState.ACTIVE, "2026-12-14T00:00:00Z")))))
        runCurrent()
        assertEquals(emptySet<String>(), r.call?.working)
    }
}
