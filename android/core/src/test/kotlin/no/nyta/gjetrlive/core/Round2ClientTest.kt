package no.nyta.gjetrlive.core

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import no.nyta.gjetrlive.core.testing.FakeConnector
import no.nyta.gjetrlive.core.testing.FakeMediaPeer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** CallClient's spec-03 additions: requests with reqId and timeouts, line.heard, hold. */
@OptIn(ExperimentalCoroutinesApi::class)
class Round2ClientTest {
    private val welcome = HostMessage.Welcome(
        protocol = 1,
        host = HostInfo("h", "lasse-x1", "0"),
        mediaPlan = MediaPlan(MediaKind.WEBRTC, listOf("oai-events")),
        limits = Limits(30_000),
        snapshot = Snapshot(emptyList(), emptyList()),
    )

    private class Rig(val conn: FakeConnector, val client: CallClient, val peers: MutableList<FakeMediaPeer>)

    private fun TestScope.rig(): Rig {
        val conn = FakeConnector()
        val peers = mutableListOf<FakeMediaPeer>()
        var n = 0
        val client = CallClient(
            connector = conn, endpoint = "ws://test#t", device = LocalDevice(DeviceKind.PHONE, "test"),
            mediaFactory = { FakeMediaPeer().also(peers::add) }, scope = backgroundScope,
            app = AppInfo("test", "0"), newId = { "id${++n}" },
        )
        runCurrent()
        conn.deliver(welcome)
        runCurrent()
        conn.sent.clear() // hello
        return Rig(conn, client, peers)
    }

    @Test
    fun `readLine sends line read and returns the matching screen`() = runTest {
        val r = rig()
        val answer = async { r.client.readLine("hc:a", lines = 200) }
        runCurrent()
        assertEquals(listOf<ClientMessage>(ClientMessage.LineRead("id1", "hc:a", 200)), r.conn.sent.toList())
        r.conn.deliver(HostMessage.LineScreen("other", "hc:a", "stale", "t0")) // not ours: ignored
        r.conn.deliver(HostMessage.LineScreen("id1", "hc:a", "$ ls", "t1"))
        runCurrent()
        assertEquals("$ ls", answer.await().text)
    }

    @Test
    fun `history returns the items, and an error with the reqId fails only that request`() = runTest {
        val r = rig()
        val items = listOf(HistoryItem("t", HistoryKind.RESULT, "42 filer", "d1", unheard = true))
        val ok = async { r.client.history("cos", limit = 50) }
        runCurrent()
        r.conn.deliver(HostMessage.LineHistory("id1", "cos", items))
        runCurrent()
        assertEquals(items, ok.await())

        val bad = async { runCatching { r.client.readLine("cos") } }
        runCurrent()
        r.conn.deliver(HostMessage.Error("not-a-terminal", "CoS is not a terminal", fatal = false, reqId = "id2"))
        runCurrent()
        val e = bad.await().exceptionOrNull() as RequestException
        assertEquals("not-a-terminal", e.code)
        assertNull("a request's error is not the client's lastError", r.client.state.value.lastError)
    }

    @Test
    fun `a request times out, and a late answer is ignored`() = runTest {
        val r = rig()
        val slow = async { runCatching { r.client.readLine("hc:a", timeoutMs = 1_000) } }
        runCurrent()
        advanceTimeBy(1_001)
        runCurrent()
        assertEquals("timeout", (slow.await().exceptionOrNull() as RequestException).code)
        r.conn.deliver(HostMessage.LineScreen("id1", "hc:a", "late", "t"))
        r.conn.deliver(HostMessage.Error("x", "late", fatal = false, reqId = "id1"))
        runCurrent()
        assertNull(r.client.state.value.lastError)
    }

    @Test
    fun `requests fail when the link goes, and when not connected`() = runTest {
        val r = rig()
        val open = async { runCatching { r.client.history("cos") } }
        runCurrent()
        r.conn.drop()
        runCurrent()
        assertEquals("link-lost", (open.await().exceptionOrNull() as RequestException).code)
        try {
            r.client.readLine("hc:a")
            fail("expected not-connected")
        } catch (e: RequestException) {
            assertEquals("not-connected", e.code)
        }
    }

    @Test
    fun `markHeard sends line heard and leaves unheard to the host`() = runTest {
        val r = rig()
        r.conn.deliver(HostMessage.Lines(listOf(LineInfo("cos", LineKind.COS, "CoS", state = LineState.IDLE, unheard = 2, pinned = true))))
        runCurrent()
        r.client.markHeard("cos", listOf("d1", "d2"))
        assertEquals(listOf<ClientMessage>(ClientMessage.LineHeard("cos", listOf("d1", "d2"))), r.conn.sent.toList())
        assertEquals(2, r.client.state.value.lines.single().unheard)
    }

    @Test
    fun `hold and mute are independent`() = runTest {
        val r = rig()
        backgroundScope.launch { r.client.dial("cos") }
        runCurrent()
        r.client.setHeld(true)
        r.client.setMuted(true)
        r.client.setHeld(false)
        runCurrent()
        val call = r.client.state.value.call!!
        assertEquals(true, call.muted)
        assertEquals(false, call.held)
        assertEquals(true, r.peers.last().muted)
    }

    @Test
    fun `setHeld holds the peer, updates the call and reports held once per change`() = runTest {
        val r = rig()
        backgroundScope.launch { r.client.dial("cos") }
        runCurrent()
        val callId = r.client.state.value.call!!.callId
        r.conn.sent.clear()
        r.client.setHeld(true)
        r.client.setHeld(true)
        runCurrent()
        assertTrue(r.peers.last().held)
        assertEquals(true, r.client.state.value.call!!.held)
        r.client.setHeld(false)
        runCurrent()
        assertEquals(false, r.peers.last().held)
        assertEquals(
            listOf<ClientMessage>(ClientMessage.CallState(callId, held = true), ClientMessage.CallState(callId, held = false)),
            r.conn.sent.toList(),
        )
        assertEquals("""{"v":1,"t":"call.state","callId":"$callId","held":true}""", Protocol.encodeClientText(ClientMessage.CallState(callId, held = true)))
    }

    @Test
    fun `setHeld without a call does nothing`() = runTest {
        val r = rig()
        r.client.setHeld(true)
        runCurrent()
        assertTrue(r.conn.sent.isEmpty())
    }
}
