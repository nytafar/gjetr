package no.nyta.gjetrlive.core

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import no.nyta.gjetrlive.core.testing.FakeConnector
import no.nyta.gjetrlive.core.testing.FakeMediaPeer
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * TermStreams through CallClient and a fake link, with synthetic frames: what goes out (attach, CREDIT,
 * keys, RESIZE, detach) for what comes in, across reconnects and closes.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class TermStreamsTest {
    private fun welcome(features: List<String>? = listOf("workspace", "term")) = HostMessage.Welcome(
        protocol = 1,
        host = HostInfo("h", "laptop", "0"),
        mediaPlan = MediaPlan(MediaKind.WEBRTC, listOf("oai-events")),
        limits = Limits(30_000),
        snapshot = Snapshot(emptyList(), emptyList()),
        features = features,
    )

    private fun term(addr: String) = Term(addr = addr, machine = "laptop", isAgent = true, cwd = "/", attention = TermAttention.IDLE, turn = 0, pinned = false)

    private class Rig(val conn: FakeConnector, val client: CallClient, val outputs: MutableList<TermOutput>, val watches: MutableMap<String, (TermInfo3) -> Unit>)

    private fun info(addr: String, live: Boolean = true, error: Boolean = false) = TermInfo3(addr, live = live, name = addr, machine = "laptop", attention = TermAttention.IDLE, error = error)

    private fun TestScope.rig(features: List<String>? = listOf("workspace", "term")): Rig {
        val conn = FakeConnector()
        val watches = mutableMapOf<String, (TermInfo3) -> Unit>()
        var n = 0
        val clock = object : Clock {
            override fun now(): Long = testScheduler.currentTime
            override suspend fun sleep(ms: Long) = delay(ms)
        }
        val client = CallClient(
            connector = conn, endpoint = "ws://test#t", device = LocalDevice(DeviceKind.PHONE, "test"),
            mediaFactory = { FakeMediaPeer() }, scope = backgroundScope, clock = clock,
            app = AppInfo("test", "0"), newId = { "r${++n}" }, features = listOf(Feature.WORKSPACE, Feature.TERM),
            watchTerm = { addr, l -> watches[addr] = l; { watches.remove(addr) } },
        )
        runCurrent()
        conn.deliver(welcome(features))
        runCurrent()
        return Rig(conn, client, mutableListOf(), watches)
    }

    /** Opens a stream on [addr] and collects its output into [Rig.outputs]. */
    private fun TestScope.open(r: Rig, addr: String = "t7", observe: Boolean = false): TermStreams.TermStream {
        val s = r.client.terms.open(addr, cols = 48, rows = 30, observe = observe)
        backgroundScope.launch { s.output.collect { r.outputs.add(it) } }
        runCurrent()
        return s
    }

    private fun data(id: Long, text: String) = TermFrames.encode(id, TermFrames.DATA, text.toByteArray())
    private fun frames(conn: FakeConnector) = conn.sentBinary.map { TermFrames.decode(it)!! }
    private fun texts(r: Rig) = r.outputs.filterIsInstance<TermOutput.Data>().map { String(it.bytes) }

    @Test
    fun `hello asks for workspace and term, and welcome features are kept`() = runTest {
        val r = rig()
        val hello = r.conn.sent.first() as ClientMessage.Hello
        assertEquals(listOf("workspace", "term"), hello.features)
        assertEquals(listOf("workspace", "term"), r.client.state.value.hostFeatures)
        assertEquals("""{"v":1,"t":"hello","protocols":[1],"app":{"name":"test","version":"0"},"features":["workspace","term"]}""",
            Protocol.encodeClientText(hello))
    }

    @Test
    fun `attach, data in order, credit only after written, keys as DATA`() = runTest {
        val r = rig()
        r.conn.sent.clear()
        val s = open(r)
        assertEquals(listOf<ClientMessage>(ClientMessage.TermAttach("r1", "t7", 48, 30, observe = false)), r.conn.sent.toList())
        assertEquals(TermStreamState.Attaching, s.state.value)

        r.conn.deliver(HostMessage.TermAttached("r1", 3, "t7", observe = false, automaticInput = false, resizeNotifications = false))
        runCurrent()
        r.conn.deliverBinary(data(3, "\u001b[2J\u001b[Hfirst paint"))
        r.conn.deliverBinary(data(3, "\r\nmore"))
        r.conn.deliverBinary(data(9, "someone else's"))
        runCurrent()
        assertEquals(TermStreamState.Live(3, false, false, false), s.state.value)
        assertEquals(TermOutput.Start(3, false, false), r.outputs.first())
        assertEquals(listOf("\u001b[2J\u001b[Hfirst paint", "\r\nmore"), texts(r))
        assertTrue("no credit before the emulator took the bytes", r.conn.sentBinary.isEmpty())

        r.outputs.filterIsInstance<TermOutput.Data>().forEach(s::written)
        s.input("ls\r".toByteArray())
        runCurrent()
        val out = frames(r.conn)
        assertEquals(listOf(TermFrames.CREDIT, TermFrames.CREDIT, TermFrames.DATA), out.map { it.kind })
        assertEquals(listOf(3L, 3L, 3L), out.map { it.streamId })
        assertEquals(listOf("\u001b[2J\u001b[Hfirst paint".length.toLong(), 6L), out.take(2).map { TermFrames.readCredit(it.payload) })
        assertEquals("ls\r", String(out[2].payload))
    }

    @Test
    fun `frames that beat term attached are kept and delivered after it`() = runTest {
        val r = rig()
        open(r)
        r.conn.deliverBinary(data(5, "paint"))
        runCurrent()
        assertTrue(r.outputs.isEmpty())
        r.conn.deliver(HostMessage.TermAttached("r1", 5, "t7", false, false, false))
        r.conn.deliverBinary(data(5, " then output"))
        runCurrent()
        assertEquals(listOf("paint", " then output"), texts(r))
    }

    @Test
    fun `big input is cut at 64 KiB and resize goes as RESIZE`() = runTest {
        val r = rig()
        val s = open(r)
        r.conn.deliver(HostMessage.TermAttached("r1", 1, "t7", false, false, false))
        runCurrent()
        s.input(ByteArray(150 * 1024) { 'x'.code.toByte() })
        s.resize(50, 31)
        s.resize(50, 31) // unchanged: nothing
        s.focus(true)
        runCurrent()
        val out = frames(r.conn)
        assertEquals(listOf(65536, 65536, 22528), out.take(3).map { it.payload.size })
        assertEquals(TermFrames.RESIZE, out[3].kind)
        assertEquals(50 to 31, TermFrames.readResize(out[3].payload))
        assertEquals(TermFrames.FOCUS, out[4].kind)
        assertArrayEquals(byteArrayOf(1), out[4].payload)
        assertEquals(5, out.size)
    }

    @Test
    fun `automatic input uses kind 6 only when the attach confirmed it`() = runTest {
        val r = rig()
        val s = open(r)
        r.conn.deliver(HostMessage.TermAttached("r1", 1, "t7", observe = false, automaticInput = true, resizeNotifications = false))
        runCurrent()
        s.automaticInput("\u001b[?1;2c".toByteArray())
        runCurrent()
        assertEquals(TermFrames.AUTOMATIC_INPUT, frames(r.conn).last().kind)

        val r2 = rig()
        val s2 = open(r2)
        r2.conn.deliver(HostMessage.TermAttached("r1", 1, "t7", observe = false, automaticInput = false, resizeNotifications = false))
        runCurrent()
        s2.automaticInput("\u001b[?1;2c".toByteArray())
        runCurrent()
        assertEquals(TermFrames.DATA, frames(r2.conn).last().kind)
    }

    @Test
    fun `Bare se re-attaches as observer, gets RESIZE before DATA, and never types or resizes`() = runTest {
        val r = rig()
        val s = open(r)
        r.conn.deliver(HostMessage.TermAttached("r1", 1, "t7", false, false, false))
        runCurrent()
        r.conn.sent.clear()
        s.setObserve(true)
        runCurrent()
        assertEquals(
            listOf(ClientMessage.TermDetach(1), ClientMessage.TermAttach("r2", "t7", 48, 30, observe = true)),
            r.conn.sent.toList(),
        )
        r.conn.deliver(HostMessage.TermAttached("r2", 2, "t7", observe = true, automaticInput = false, resizeNotifications = true))
        r.conn.deliverBinary(data(1, "late bytes of the old stream"))
        r.conn.deliverBinary(TermFrames.resize(2, 120, 40))
        r.conn.deliverBinary(data(2, "\u0018paint at 120x40"))
        runCurrent()
        val after = r.outputs.dropWhile { it != TermOutput.Start(2, true, true) }
        assertEquals(TermOutput.Resize(2, 120, 40), after[1])
        assertEquals("\u0018paint at 120x40", String((after[2] as TermOutput.Data).bytes))
        assertTrue(texts(r).none { it.startsWith("late") })

        r.conn.sentBinary.clear()
        s.input("x".toByteArray())
        s.resize(60, 20)
        s.focus(true)
        runCurrent()
        assertTrue(r.conn.sentBinary.isEmpty())
    }

    @Test
    fun `credit for bytes of an earlier attachment is not given to the new one`() = runTest {
        val r = rig()
        val s = open(r)
        r.conn.deliver(HostMessage.TermAttached("r1", 1, "t7", false, false, false))
        r.conn.deliverBinary(data(1, "old"))
        runCurrent()
        val old = r.outputs.filterIsInstance<TermOutput.Data>().single()
        s.setObserve(true)
        runCurrent()
        r.conn.deliver(HostMessage.TermAttached("r2", 2, "t7", true, false, false))
        runCurrent()
        r.conn.sentBinary.clear()
        s.written(old)
        runCurrent()
        assertTrue(r.conn.sentBinary.isEmpty())
    }

    @Test
    fun `streams wait while the link is down and attach again after welcome with the latest size`() = runTest {
        val r = rig()
        val s = open(r)
        r.conn.deliver(HostMessage.TermAttached("r1", 1, "t7", false, false, false))
        runCurrent()
        r.conn.drop()
        runCurrent()
        assertEquals(TermStreamState.Waiting, s.state.value)
        s.resize(40, 25) // while down: goes with the next attach
        runCurrent()
        r.conn.sent.clear()
        r.conn.up = true
        advanceTimeBy(1_100)
        runCurrent()
        r.conn.deliver(welcome())
        runCurrent()
        assertEquals(ClientMessage.TermAttach("r2", "t7", 40, 25, observe = false), r.conn.sent.last())
        r.conn.deliver(HostMessage.TermAttached("r2", 1, "t7", false, false, false))
        r.conn.deliverBinary(data(1, "repaint"))
        runCurrent()
        assertEquals(2, r.outputs.count { it is TermOutput.Start })
        assertEquals("repaint", texts(r).last())
    }

    @Test
    fun `a closed stream attaches again when term info shows the terminal, at most every 2 s`() = runTest {
        val r = rig()
        val s = open(r)
        r.conn.deliver(HostMessage.TermAttached("r1", 1, "t7", false, false, false))
        runCurrent()
        r.conn.deliver(HostMessage.TermClosed(1, "lost"))
        runCurrent()
        assertEquals(TermStreamState.Closed("lost"), s.state.value)
        r.conn.sent.clear()
        val watch = r.watches.getValue("t7")
        watch(info("t7", live = false))
        advanceTimeBy(3_000)
        runCurrent()
        assertTrue("a terminal that is gone is not attached", r.conn.sent.none { it is ClientMessage.TermAttach })
        // An agent that reports an error still has its terminal: that attaches.
        watch(info("t7", error = true))
        runCurrent()
        assertEquals(ClientMessage.TermAttach("r2", "t7", 48, 30, observe = false), r.conn.sent.last())
        s.close()
        runCurrent()
        assertTrue("a closed stream stops watching", "t7" !in r.watches)
    }

    @Test
    fun `term info too soon after an attach tries again when it may`() = runTest {
        val r = rig()
        val s = open(r)
        r.conn.deliver(HostMessage.TermAttached("r1", 1, "t7", false, false, false))
        runCurrent()
        r.conn.deliver(HostMessage.TermClosed(1, "lost"))
        runCurrent()
        r.conn.sent.clear()
        r.watches.getValue("t7")(info("t7"))
        runCurrent()
        assertTrue("too soon after the last attach", r.conn.sent.none { it is ClientMessage.TermAttach })
        advanceTimeBy(2_100)
        runCurrent()
        assertEquals(ClientMessage.TermAttach("r2", "t7", 48, 30, observe = false), r.conn.sent.last())
        s.close()
    }

    @Test
    fun `a refused attach fails with the host's code`() = runTest {
        val r = rig()
        val s = open(r, addr = "t404")
        r.conn.deliver(HostMessage.Error("unknown-terminal", "no t404", fatal = false, reqId = "r1"))
        runCurrent()
        assertEquals(TermStreamState.Failed("unknown-terminal", "no t404"), s.state.value)
    }

    @Test
    fun `without term in welcome nothing is attached`() = runTest {
        val r = rig(features = null)
        r.conn.sent.clear()
        val s = open(r)
        assertTrue(r.conn.sent.isEmpty())
        assertEquals("unsupported", (s.state.value as TermStreamState.Failed).code)
    }

    @Test
    fun `close detaches, ends the output, and a late attach answer is detached too`() = runTest {
        val r = rig()
        val s = open(r)
        r.conn.deliver(HostMessage.TermAttached("r1", 1, "t7", false, false, false))
        runCurrent()
        r.conn.sent.clear()
        val all = async { s.output.toList() }
        s.close()
        runCurrent()
        assertEquals(listOf<ClientMessage>(ClientMessage.TermDetach(1)), r.conn.sent.toList())
        assertEquals(TermStreamState.Detached, s.state.value)
        all.await()

        val s2 = open(r, addr = "t8")
        s2.close()
        runCurrent()
        r.conn.sent.clear()
        r.conn.deliver(HostMessage.TermAttached("r2", 2, "t8", false, false, false))
        runCurrent()
        assertEquals(listOf<ClientMessage>(ClientMessage.TermDetach(2)), r.conn.sent.toList())
    }

    @Test
    fun `looking follows the middle and is sent again after a reconnect`() = runTest {
        val r = rig()
        r.conn.sent.clear()
        r.client.setLooking("t1", true)
        r.client.setLooking("t1", true)
        r.client.setLooking("t2", true)
        r.client.setLooking("t1", false) // not the one in the middle: nothing
        runCurrent()
        assertEquals(
            listOf(ClientMessage.TermLooking("t1", true), ClientMessage.TermLooking("t1", false), ClientMessage.TermLooking("t2", true)),
            r.conn.sent.toList(),
        )
        r.conn.drop()
        runCurrent()
        r.conn.up = true
        advanceTimeBy(1_100)
        runCurrent()
        r.conn.sent.clear()
        r.conn.deliver(welcome())
        runCurrent()
        assertEquals(ClientMessage.TermLooking("t2", true), r.conn.sent.last())
    }

    @Test
    fun `markTerm sends term mark and returns on ack`() = runTest {
        val r = rig()
        r.conn.sent.clear()
        val done = async { r.client.markTerm("t7", unread = true) }
        runCurrent()
        assertEquals(listOf<ClientMessage>(ClientMessage.TermMark("r1", "t7", unread = true)), r.conn.sent.toList())
        r.conn.deliver(HostMessage.Ack("r1"))
        runCurrent()
        done.await()
        val pin = async { r.client.markTerm("t7", pinned = false) }
        runCurrent()
        assertEquals(ClientMessage.TermMark("r2", "t7", pinned = false), r.conn.sent.last())
        r.conn.deliver(HostMessage.Ack("r2"))
        runCurrent()
        pin.await()
    }
}
