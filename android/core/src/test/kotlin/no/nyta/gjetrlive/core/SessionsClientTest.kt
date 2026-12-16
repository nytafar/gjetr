package no.nyta.gjetrlive.core

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import no.nyta.gjetrlive.core.testing.FakeConnector
import no.nyta.gjetrlive.core.testing.FakeMediaPeer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The SessionClient on CallClient's link (spec 05, 4.5-4.6, 6.2), against the fake connector. */
@OptIn(ExperimentalCoroutinesApi::class)
class SessionsClientTest {
    private val welcome = HostMessage.Welcome(
        protocol = 1,
        host = HostInfo("h", "laptop", "0"),
        mediaPlan = MediaPlan(MediaKind.WEBRTC, listOf("oai-events")),
        limits = Limits(30_000),
        snapshot = Snapshot(emptyList(), emptyList()),
        features = listOf("workspace", "term", "session", "ui"),
    )
    private val picker = Picker(Opt.Null, options = emptyList(), scopes = emptyList(), enabled = false)
    private val info = SessionInfo(SessionAgent.CODEX, cwd = "/rig", model = picker, effort = Opt.Null, mode = picker)
    private fun turn(id: String, n: Int) = Turn(id, n, Opt.Some(TurnPrompt("p$n")), emptyList(), live = false)
    private fun snap(reqId: String?, key: String = "codex:b:th", rev: Int = 1, turns: List<Turn> = listOf(turn("u1", 1)), replaces: String? = null) =
        HostMessage.SessionSnapshot(reqId, key, replaces, "t7", SessionAgent.CODEX, rev, info, turns, Earlier.Count(3), Opt.Null, emptyList())

    private class Rig(val conn: FakeConnector, val client: CallClient)

    private fun TestScope.rig(): Rig {
        val conn = FakeConnector()
        var n = 0
        val client = CallClient(
            connector = conn, endpoint = "ws://test#t", device = LocalDevice(DeviceKind.PHONE, "test"),
            mediaFactory = { FakeMediaPeer() }, scope = backgroundScope,
            app = AppInfo("test", "0"), newId = { "id${++n}" }, features = listOf(Feature.WORKSPACE, Feature.TERM, Feature.SESSION, Feature.UI),
        )
        runCurrent()
        conn.deliver(welcome)
        runCurrent()
        conn.sent.clear()
        return Rig(conn, client)
    }

    @Test
    fun `open, snapshot, patch, and a rev hole opens again`() = runTest {
        val r = rig()
        val s = async { r.client.sessions.open("t7") }
        runCurrent()
        val session = s.await()
        assertEquals(listOf<ClientMessage>(ClientMessage.SessionOpen("id1", "t7")), r.conn.sent.toList())
        assertEquals(SessionPhase.Opening, session.state.value.phase)
        r.conn.deliver(snap("id1"))
        runCurrent()
        assertEquals(SessionPhase.Live, session.state.value.phase)
        assertEquals(1, session.state.value.view!!.rev)

        r.conn.deliver(HostMessage.SessionPatch("codex:b:th", 2, turns = listOf(TurnPatch.Full(turn("u2", 2)))))
        runCurrent()
        assertEquals(listOf("u1", "u2"), session.state.value.view!!.turns.map { it.id })

        r.conn.sent.clear()
        r.conn.deliver(HostMessage.SessionPatch("codex:b:th", 9))
        r.conn.deliver(HostMessage.SessionPatch("codex:b:th", 3)) // ignored while resyncing
        runCurrent()
        assertEquals(listOf<ClientMessage>(ClientMessage.SessionOpen("id2", "t7")), r.conn.sent.toList())
        assertEquals(2, session.state.value.view!!.rev)
        r.conn.deliver(snap("id2", rev = 9))
        runCurrent()
        assertEquals(9, session.state.value.view!!.rev)
    }

    @Test
    fun `one session under two terminals - both follow it, and the host keeps it open until the last goes`() = runTest {
        val r = rig()
        // A Codex started from the phone opens on its server terminal; at its first turn the middle follows
        // the line to its TUI, which the host answers with the same session.
        val onServer = async { r.client.sessions.open("t5") }
        runCurrent()
        val server = onServer.await()
        r.conn.deliver(snap("id1"))
        runCurrent()
        val onTui = async { r.client.sessions.open("t6") }
        runCurrent()
        val tui = onTui.await()
        r.conn.deliver(snap("id2"))
        runCurrent()
        server.release()
        runCurrent()

        // The session goes on: the view in the middle gets every patch and the request with it.
        r.conn.deliver(HostMessage.SessionPatch("codex:b:th", 2, turns = listOf(TurnPatch.Full(turn("u2", 2)))))
        runCurrent()
        assertEquals(listOf("u1", "u2"), tui.state.value.view!!.turns.map { it.id })
        assertEquals(2, tui.state.value.view!!.rev)

        // The server's handle lingers out, and a peek at it comes and goes: the host keeps the session open.
        r.conn.sent.clear()
        advanceTimeBy(Sessions.LINGER_MS + 1)
        runCurrent()
        val peek = async { r.client.sessions.peek("t5") }
        runCurrent()
        val peekId = (r.conn.sent.last() as ClientMessage.SessionOpen).reqId
        r.conn.deliver(snap(peekId, rev = 2))
        runCurrent()
        peek.await()
        runCurrent()
        assertEquals(emptyList<ClientMessage>(), r.conn.sent.filterIsInstance<ClientMessage.SessionClose>())
        r.conn.deliver(HostMessage.SessionPatch("codex:b:th", 3, turns = listOf(TurnPatch.Full(turn("u3", 3)))))
        runCurrent()
        assertEquals(listOf("u1", "u2", "u3"), tui.state.value.view!!.turns.map { it.id })

        // A switch reaches it too; once the last view of it goes, the host is told.
        r.conn.deliver(HostMessage.SessionClosed("codex:b:th", ClosedReason.SWITCHED))
        runCurrent()
        assertEquals(SessionPhase.Closed(ClosedReason.SWITCHED), tui.state.value.phase)
        tui.release(linger = false)
        runCurrent()
        assertEquals(listOf<ClientMessage>(ClientMessage.SessionClose("codex:b:th")), r.conn.sent.filterIsInstance<ClientMessage.SessionClose>())
    }

    @Test
    fun `a snapshot for a session closed here before it came is closed on the host`() = runTest {
        val r = rig()
        val s = async { r.client.sessions.open("t7") }
        runCurrent()
        s.await().release(linger = false)
        runCurrent()
        r.conn.sent.clear()
        r.conn.deliver(snap("id1"))
        runCurrent()
        assertEquals(listOf<ClientMessage>(ClientMessage.SessionClose("codex:b:th")), r.conn.sent.toList())
    }

    @Test
    fun `a rotation swaps the key and counts it, closed and refused show as phases`() = runTest {
        val r = rig()
        val s = async { r.client.sessions.open("t7") }
        runCurrent()
        val session = s.await()
        r.conn.deliver(snap("id1", key = "claude:old"))
        r.conn.deliver(snap(null, key = "claude:new", rev = 0, replaces = "claude:old"))
        runCurrent()
        assertEquals("claude:new", session.state.value.view!!.sessionKey)
        assertEquals(1, session.state.value.rotations)
        assertEquals("claude:old", session.state.value.replacedKey)

        r.conn.deliver(HostMessage.SessionClosed("claude:new", ClosedReason.SWITCHED))
        runCurrent()
        assertEquals(SessionPhase.Closed(ClosedReason.SWITCHED), session.state.value.phase)

        val other = async { r.client.sessions.open("t9") }
        runCurrent()
        val o = other.await()
        val reqId = (r.conn.sent.last() as ClientMessage.SessionOpen).reqId
        r.conn.deliver(HostMessage.Error("no-session", "Codex startet utenfor Gjetr.", fatal = false, reqId = reqId))
        runCurrent()
        assertEquals(SessionPhase.Failed("no-session", "Codex startet utenfor Gjetr."), o.state.value.phase)
        assertNull("an open error is not the client's lastError", r.client.state.value.lastError)
    }

    @Test
    fun `after a link drop every open session opens again`() = runTest {
        val r = rig()
        val s = async { r.client.sessions.open("t7") }
        runCurrent()
        val session = s.await()
        r.conn.deliver(snap("id1"))
        runCurrent()
        r.conn.drop()
        runCurrent()
        assertEquals(SessionPhase.Waiting, session.state.value.phase)
        r.conn.up = true
        advanceTimeBy(1_100)
        runCurrent()
        r.conn.sent.clear()
        r.conn.deliver(welcome)
        runCurrent()
        assertTrue(r.conn.sent.any { it is ClientMessage.SessionOpen && it.addr == "t7" })
    }

    @Test
    fun `a prompt shows a local row until the ack, and a failure keeps it with the error`() = runTest {
        val r = rig()
        val s = async { r.client.sessions.open("t7") }
        runCurrent()
        val session = s.await()
        r.conn.deliver(snap("id1"))
        runCurrent()

        val sent = async { session.prompt("run the tests", PromptWhen.NOW, promptId = "p1") }
        runCurrent()
        assertEquals(ClientMessage.SessionPrompt("id2", "codex:b:th", "p1", "run the tests", PromptWhen.NOW), r.conn.sent.last())
        assertEquals(listOf("p1"), session.state.value.local.map { it.promptId })
        r.conn.deliver(HostMessage.Ack("id2"))
        runCurrent()
        sent.await()
        assertEquals(emptyList<LocalPrompt>(), session.state.value.local)

        val busy = async { runCatching { session.prompt("again", PromptWhen.NOW, promptId = "p2") } }
        runCurrent()
        r.conn.deliver(HostMessage.Error("busy", "Agenten jobber", fatal = false, reqId = "id3"))
        runCurrent()
        assertEquals("busy", (busy.await().exceptionOrNull() as RequestException).code)
        assertEquals("Agenten jobber", session.state.value.local.single().error)

        // Slash commands get no row (U99).
        val slash = async { session.prompt("/compact", PromptWhen.NOW, promptId = "p3") }
        runCurrent()
        assertEquals(listOf("p2"), session.state.value.local.map { it.promptId })
        r.conn.deliver(HostMessage.Ack("id4"))
        runCurrent()
        slash.await()
    }

    @Test
    fun `the host's own row with the prompt id counts as receipt, and a late ack is harmless`() = runTest {
        val r = rig()
        val s = async { r.client.sessions.open("t7") }
        runCurrent()
        val session = s.await()
        r.conn.deliver(snap("id1"))
        runCurrent()

        val sent = async { session.prompt("run", PromptWhen.STEER, promptId = "p9") }
        runCurrent()
        r.conn.deliver(HostMessage.SessionPatch("codex:b:th", 2, rows = listOf(PromptRow("p9", "run", state = PromptRowState.SENDING, at = "2026-12-12T10:00:00Z"))))
        runCurrent()
        sent.await()
        assertEquals(emptyList<LocalPrompt>(), session.state.value.local)
        r.conn.deliver(HostMessage.Ack("id2"))
        runCurrent()
        assertNull(r.client.state.value.lastError)
    }

    @Test
    fun `applied passes on each frame once it is in the state, and toSnapshot gives the view back`() = runTest {
        val r = rig()
        val s = async { r.client.sessions.open("t7") }
        runCurrent()
        val session = s.await()
        val seen = mutableListOf<HostMessage>()
        backgroundScope.launch { session.applied.collect { seen += it } }
        runCurrent()
        val first = snap("id1", turns = listOf(turn("u4", 4)))
        r.conn.deliver(first)
        r.conn.deliver(HostMessage.SessionPatch("codex:b:th", 2, turns = listOf(TurnPatch.Full(turn("u5", 5)))))
        r.conn.deliver(HostMessage.SessionPatch("codex:b:th", 7)) // a hole: not passed on
        runCurrent()
        assertEquals(listOf("session.snapshot", "session.patch"), seen.map { Protocol.encodeHost(it)["t"]!!.jsonPrimitive.content })
        val view = SessionView.of(first)
        val again = SessionReducer.patched(view, seen[1] as HostMessage.SessionPatch)!!.toSnapshot()
        assertEquals(listOf("u4", "u5"), again.turns.map { it.id })
        assertEquals(2, again.rev)
        assertNull(again.reqId)

        val e = async { session.earlier() }
        runCurrent()
        r.conn.deliver(HostMessage.SessionPage("id3", "codex:b:th", listOf(turn("u3", 3)), Earlier.Count(0)))
        runCurrent()
        e.await()
        assertTrue(seen.last() is HostMessage.SessionPage)
    }

    @Test
    fun `answer returns session answered, earlier adds a page`() = runTest {
        val r = rig()
        val s = async { r.client.sessions.open("t7") }
        runCurrent()
        val session = s.await()
        r.conn.deliver(snap("id1", turns = listOf(turn("u4", 4))))
        runCurrent()

        val a = async { session.answer("b:1:r7", WaitingAnswer.Codex(CodexDecision.ACCEPT)) }
        runCurrent()
        assertEquals(ClientMessage.SessionAnswer("id2", "codex:b:th", "b:1:r7", WaitingAnswer.Codex(CodexDecision.ACCEPT)), r.conn.sent.last())
        r.conn.deliver(HostMessage.SessionAnswered("id2", ok = true, sent = "Allow (accept)", outcome = AnswerOutcome.SENT))
        runCurrent()
        assertEquals("Allow (accept)", a.await().sent)

        val e = async { session.earlier() }
        runCurrent()
        assertEquals(ClientMessage.SessionEarlier("id3", "codex:b:th", "u4", 20), r.conn.sent.last())
        assertTrue(session.state.value.loadingEarlier)
        r.conn.deliver(HostMessage.SessionPage("id3", "codex:b:th", listOf(turn("u2", 2), turn("u3", 3)), Earlier.Count(1)))
        runCurrent()
        e.await()
        assertEquals(listOf("u2", "u3", "u4"), session.state.value.view!!.turns.map { it.id })
        assertEquals(false, session.state.value.loadingEarlier)
    }

    @Test
    fun `a released session lingers 30 s, and coming back within it keeps it open`() = runTest {
        val r = rig()
        val s = async { r.client.sessions.open("t7") }
        runCurrent()
        val session = s.await()
        r.conn.deliver(snap("id1"))
        runCurrent()
        session.release()
        advanceTimeBy(10_000)
        runCurrent()
        val again = async { r.client.sessions.open("t7") }
        runCurrent()
        assertTrue(again.await() === session)
        session.release()
        advanceTimeBy(31_000)
        runCurrent()
        assertEquals(ClientMessage.SessionClose("codex:b:th"), r.conn.sent.last())
        assertEquals(emptyList<String>(), r.client.sessions.open)
    }

    @Test
    fun `host settings, decide and focus after quiet`() = runTest {
        val r = rig()
        r.conn.deliver(HostMessage.HostSettings(requireTap = true))
        runCurrent()
        assertEquals(true, r.client.state.value.requireTap)

        val d = async { runCatching { r.client.decide("t7", "b:1:r7", Decision.APPROVE) } }
        runCurrent()
        assertEquals(ClientMessage.TermDecide("id1", "t7", "b:1:r7", Decision.APPROVE), r.conn.sent.last())
        r.conn.deliver(HostMessage.Error("request-gone", "Allerede besvart", fatal = false, reqId = "id1"))
        runCurrent()
        assertEquals("request-gone", (d.await().exceptionOrNull() as RequestException).code)

        r.conn.sent.clear()
        r.client.setFocus(Focus(FocusView.TERMINAL, addr = "t7"))
        advanceTimeBy(100)
        r.client.setFocus(Focus(FocusView.SESSION, addr = "t7", turnId = "u4", following = true))
        advanceTimeBy(310)
        runCurrent()
        assertEquals(listOf<ClientMessage>(ClientMessage.UiFocus(2, FocusView.SESSION, addr = "t7", turnId = "u4", following = true)), r.conn.sent.toList())
    }
}
