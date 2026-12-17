package no.nyta.gjetrlive.phone.hybrid

import java.io.File
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import no.nyta.gjetrlive.core.CodexDecision
import no.nyta.gjetrlive.core.HostMessage
import no.nyta.gjetrlive.core.Protocol
import no.nyta.gjetrlive.core.PromptWhen
import no.nyta.gjetrlive.core.QueueAction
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
        assertEquals(json(fixture("app.term")), json(BridgeCodec.term(TermFacts(TermAttention.WORKING, link = true, name = "t7"))))
        assertEquals(json(fixture("app.term.gone")), json(BridgeCodec.term(TermFacts(null, link = false))))
        val error = json(fixture("app.reply.error")).jsonObject
        assertEquals(error, json(BridgeCodec.error(error.str("id"), error.str("code"), error.str("message"))))
    }

    private fun JsonObject.str(k: String) = getValue(k).jsonPrimitive.content
}
