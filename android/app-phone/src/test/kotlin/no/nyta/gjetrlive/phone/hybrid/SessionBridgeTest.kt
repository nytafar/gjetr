package no.nyta.gjetrlive.phone.hybrid

import java.io.File
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import no.nyta.gjetrlive.core.AnswerOutcome
import no.nyta.gjetrlive.core.ClosedReason
import no.nyta.gjetrlive.core.CodexDecision
import no.nyta.gjetrlive.core.HostMessage
import no.nyta.gjetrlive.core.Protocol
import no.nyta.gjetrlive.core.PromptWhen
import no.nyta.gjetrlive.core.QueueAction
import no.nyta.gjetrlive.core.RequestException
import no.nyta.gjetrlive.core.SessionPhase
import no.nyta.gjetrlive.core.SessionUi
import no.nyta.gjetrlive.core.SessionView
import no.nyta.gjetrlive.core.SettingName
import no.nyta.gjetrlive.core.TermAttention
import no.nyta.gjetrlive.core.WaitingAnswer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The app's end of the native view's bridge, against fixtures/bridge (the page's tests read the same files). */
@OptIn(ExperimentalCoroutinesApi::class)
class SessionBridgeTest {
    private val dir = File(System.getProperty("gjetr.bridgeFixtures") ?: "../../fixtures/bridge")
    private fun fixture(name: String): String = File(dir, "$name.json").readText()
    private fun json(text: String): JsonElement = Json.parseToJsonElement(text)
    private fun frameOf(name: String): HostMessage = Protocol.decodeHost(json(fixture(name)).jsonObject.getValue("msg"))!!

    @Test
    fun `each page message in the fixtures reads as what the page meant`() {
        assertEquals(PageMessage.Ready, BridgeCodec.decode(fixture("page.ready")))
        assertEquals(PageMessage.Resync, BridgeCodec.decode(fixture("page.resync")))
        assertEquals(PageMessage.Terminal, BridgeCodec.decode(fixture("page.terminal")))
        val prompt = BridgeCodec.decode(fixture("page.prompt")) as PageMessage.Prompt
        assertEquals(PromptWhen.NOW, prompt.whenTo)
        assertEquals(PromptWhen.STEER, (BridgeCodec.decode(fixture("page.prompt.steer")) as PageMessage.Prompt).whenTo)
        assertEquals(
            PageMessage.Answer("w1", "r", WaitingAnswer.Codex(CodexDecision.ACCEPT)),
            BridgeCodec.decode(fixture("page.answer.codex")),
        )
        for (name in listOf("page.answer.choose", "page.answer.permit", "page.answer.trust")) {
            assertTrue(name, BridgeCodec.decode(fixture(name)) is PageMessage.Answer)
        }
        assertEquals(PageMessage.Queue("w6", "p-lost-1", QueueAction.RETRY), BridgeCodec.decode(fixture("page.queue")))
        // The host's queue (ADR-0010): a prompt held there, and every action on its rows.
        assertEquals(PromptWhen.QUEUE, (BridgeCodec.decode(fixture("page.prompt.queue")) as PageMessage.Prompt).whenTo)
        for ((name, action) in listOf("edit" to QueueAction.EDIT, "discard" to QueueAction.DISCARD, "send-now" to QueueAction.SEND_NOW, "send-anyway" to QueueAction.SEND_ANYWAY)) {
            assertEquals(PageMessage.Queue("w7", "p-queued-1", action), BridgeCodec.decode(fixture("page.queue.$name")))
        }
        assertEquals(PageMessage.Setting("w7", SettingName.MODEL, "gpt-6.2"), BridgeCodec.decode(fixture("page.setting")))
        assertTrue(BridgeCodec.decode(fixture("page.interrupt")) is PageMessage.Interrupt)
        assertTrue(BridgeCodec.decode(fixture("page.earlier")) is PageMessage.Earlier)
    }

    @Test
    fun `a message the app cannot act on is ignored`() {
        assertNull(BridgeCodec.decode("not json"))
        assertNull(BridgeCodec.decode("""{"v":2,"t":"ready"}"""))
        assertNull(BridgeCodec.decode("""{"v":1,"t":"later-thing","id":"w1"}"""))
        // A way to send, or a row action, this app does not know.
        assertNull(BridgeCodec.decode("""{"v":1,"t":"prompt","id":"w1","promptId":"p","text":"x","when":"later"}"""))
        assertNull(BridgeCodec.decode("""{"v":1,"t":"queue","id":"w1","promptId":"p","action":"reorder"}"""))
        assertNull(BridgeCodec.decode("""{"v":1,"t":"prompt","id":"w1","text":"x","when":"now"}"""))
    }

    @Test
    fun `what the app sends is what the fixtures hold`() {
        assertEquals(json(fixture("app.state")), json(BridgeCodec.state(SessionUi("t7", phase = SessionPhase.Live))))
        assertEquals(
            json(fixture("app.state.failed")),
            json(BridgeCodec.state(SessionUi("t7", phase = SessionPhase.Failed("no-session", "The session hook is not installed.")))),
        )
        assertEquals(json(fixture("app.term")), json(BridgeCodec.term(TermFacts(TermAttention.WORKING, link = true, name = "t7"))))
        assertEquals(json(fixture("app.term.gone")), json(BridgeCodec.term(TermFacts(null, link = false))))
        for (name in listOf("app.frame.snapshot", "app.frame.patch", "app.frame.page")) {
            assertEquals(name, json(fixture(name)), json(BridgeCodec.frame(frameOf(name))))
        }
        assertEquals(json(fixture("app.reply.ok")), json(BridgeCodec.ok(json(fixture("app.reply.ok")).jsonObject.str("id"))))
        val answered = json(fixture("app.reply.answered")).jsonObject
        assertEquals(
            answered,
            json(BridgeCodec.ok(answered.str("id"), Protocol.decodeHost(answered.getValue("answered")) as HostMessage.SessionAnswered)),
        )
        val error = json(fixture("app.reply.error")).jsonObject
        assertEquals(error, json(BridgeCodec.error(error.str("id"), error.str("code"), error.str("message"))))
        val closed = json(BridgeCodec.state(SessionUi("t7", phase = SessionPhase.Closed(ClosedReason.EXITED)))).jsonObject
        assertEquals("exited", closed.str("code"))
    }

    private fun JsonObject.str(k: String) = getValue(k).jsonPrimitive.content

    private class FakeSession : BridgeSession {
        val calls = mutableListOf<String>()
        var fail: RequestException? = null
        var retried = 0
        private fun call(what: String) {
            calls += what
            fail?.let { throw it }
        }
        override suspend fun prompt(text: String, whenTo: PromptWhen, promptId: String) = call("prompt $promptId $whenTo $text")
        override suspend fun answer(requestId: String, answer: WaitingAnswer): HostMessage.SessionAnswered {
            call("answer $requestId")
            return HostMessage.SessionAnswered("r9", ok = true, sent = "accept", outcome = AnswerOutcome.SENT)
        }
        override suspend fun interrupt() = call("interrupt")
        override suspend fun rowAction(promptId: String, action: QueueAction) = call("queue $promptId $action")
        override suspend fun setting(setting: SettingName, value: String) = call("setting $setting $value")
        override suspend fun earlier() = call("earlier")
        override fun retry() {
            retried++
        }
    }

    @Test
    fun `nothing goes to the page before ready, then the state, the terminal and the session, and frames after`() = runTest {
        val snapshot = frameOf("app.frame.snapshot") as HostMessage.SessionSnapshot
        val ui = MutableStateFlow(SessionUi("t7", view = SessionView.of(snapshot), phase = SessionPhase.Live))
        val applied = MutableSharedFlow<HostMessage>(extraBufferCapacity = 8)
        val term = MutableStateFlow(TermFacts(TermAttention.IDLE, link = true))
        val posted = mutableListOf<JsonObject>()
        val session = FakeSession()
        var terminal = 0
        val bridge = SessionBridge(backgroundScope, session, ui, { ui.value }, applied, term, { terminal++ }) { posted += json(it).jsonObject }
        bridge.start()
        runCurrent()
        applied.emit(frameOf("app.frame.patch"))
        runCurrent()
        assertEquals(emptyList<JsonObject>(), posted)

        bridge.receive(fixture("page.ready"))
        assertEquals(listOf("state", "term", "frame"), posted.map { it.str("t") })
        assertEquals("session.snapshot", posted[2].getValue("msg").jsonObject.str("t"))
        assertEquals(snapshot.rev.toString(), posted[2].getValue("msg").jsonObject.str("rev"))

        posted.clear()
        applied.emit(frameOf("app.frame.patch"))
        term.value = TermFacts(TermAttention.WORKING, link = true)
        ui.value = ui.value.copy(loadingEarlier = true)
        runCurrent()
        assertEquals(listOf("frame", "term", "state"), posted.map { it.str("t") })

        posted.clear()
        bridge.receive(fixture("page.terminal"))
        assertEquals(1, terminal)
        bridge.receive(fixture("page.resync"))
        assertEquals(listOf("frame"), posted.map { it.str("t") })
        assertEquals(0, session.retried)
    }

    @Test
    fun `each request gets one reply, with the host's error code when it fails`() = runTest {
        val ui = MutableStateFlow(SessionUi("t7", phase = SessionPhase.Live))
        val posted = mutableListOf<JsonObject>()
        val session = FakeSession()
        val bridge = SessionBridge(backgroundScope, session, ui, { ui.value }, MutableSharedFlow(), MutableStateFlow(TermFacts(null, false)), {}) { posted += json(it).jsonObject }
        bridge.start()
        runCurrent()
        bridge.receive(fixture("page.ready"))
        posted.clear()

        bridge.receive(fixture("page.prompt.steer"))
        bridge.receive(fixture("page.answer.codex"))
        bridge.receive(fixture("page.interrupt"))
        bridge.receive(fixture("page.queue"))
        bridge.receive(fixture("page.setting"))
        bridge.receive(fixture("page.earlier"))
        // The host's queue: the prompt and each action go on as they came.
        bridge.receive(fixture("page.prompt.queue"))
        for (name in listOf("edit", "discard", "send-now", "send-anyway")) bridge.receive(fixture("page.queue.$name"))
        runCurrent()
        assertEquals(
            listOf(
                "prompt p2 STEER Also the lint", "answer r", "interrupt", "queue p-lost-1 RETRY", "setting MODEL gpt-6.2", "earlier",
                "prompt p3 QUEUE Then run the tests",
                "queue p-queued-1 EDIT", "queue p-queued-1 DISCARD", "queue p-queued-1 SEND_NOW", "queue p-queued-1 SEND_ANYWAY",
            ),
            session.calls,
        )
        assertTrue(posted.all { it.str("t") == "reply" && it.str("ok") == "true" })
        assertEquals("w1", posted[1].str("id"))
        assertEquals("sent", posted[1].getValue("answered").jsonObject.str("outcome"))

        posted.clear()
        session.fail = RequestException("busy", "The agent is working.")
        bridge.receive(fixture("page.prompt"))
        runCurrent()
        assertEquals(1, posted.size)
        assertEquals("false", posted[0].str("ok"))
        assertEquals("busy", posted[0].str("code"))
    }

    @Test
    fun `a Markdown link opens a document for the session that rendered it`() = runTest {
        val ui = MutableStateFlow(SessionUi("t7", phase = SessionPhase.Live))
        val opened = mutableListOf<PageMessage.Markdown>()
        val bridge = SessionBridge(
            backgroundScope, FakeSession(), ui, { ui.value }, MutableSharedFlow(),
            MutableStateFlow(TermFacts(null, true)), {}, onMarkdown = { opened.add(it) },
        ) {}
        bridge.receive("""{"v":1,"t":"markdown","reference":"docs/plan.md"}""")
        bridge.receive("""{"v":1,"t":"markdown","sessionKey":"codex:s","reference":"docs/plan.md"}""")
        assertEquals(listOf(PageMessage.Markdown("codex:s", "docs/plan.md")), opened)
    }

    @Test
    fun `try again on a session the host closed opens it again`() = runTest {
        val ui = MutableStateFlow(SessionUi("t7", phase = SessionPhase.Closed(ClosedReason.EXITED)))
        val session = FakeSession()
        val bridge = SessionBridge(backgroundScope, session, ui, { ui.value }, MutableSharedFlow(), MutableStateFlow(TermFacts(null, false)), {}) {}
        bridge.start()
        bridge.receive(fixture("page.ready"))
        bridge.receive(fixture("page.resync"))
        assertEquals(1, session.retried)
    }
}
