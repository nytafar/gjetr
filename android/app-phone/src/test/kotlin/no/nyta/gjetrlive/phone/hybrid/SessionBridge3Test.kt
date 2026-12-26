package no.nyta.gjetrlive.phone.hybrid

import java.io.File
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import no.nyta.gjetrlive.core.Subs3
import no.nyta.gjetrlive.core.TermAttention
import no.nyta.gjetrlive.core.Transport3
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The app's end of the native view's bridge over protocol 3, against fixtures/bridge (hostSession3.test.ts reads the same files). */
@OptIn(ExperimentalCoroutinesApi::class)
class SessionBridge3Test {
    private val dir = File(System.getProperty("gjetr.bridgeFixtures") ?: "../../fixtures/bridge")
    private fun fixture(name: String): String = File(dir, "$name.json").readText()
    private fun json(text: String): JsonElement = Json.parseToJsonElement(text)

    @Test
    fun `what it posts is what the page reads`() {
        val snap = json(fixture("app.sub.snap")).jsonObject.getValue("m").jsonObject
        val m = Subs3.Message("sub.snap", "s-1c9e", 41, null, snap.getValue("body").toString())
        assertEquals(json(fixture("app.sub.snap")), json(SessionBridge3.sub(m)))
        assertEquals(json(fixture("app.sub.end")), json(SessionBridge3.sub(Subs3.Message("sub.end", null, null, "exited", "{}"))))
        assertEquals(json(fixture("app.reply.body")), json(SessionBridge3.reply("w9", Subs3.Rep(null, """{"ok":true,"outcome":"sent"}"""))))
        val failed = json(SessionBridge3.reply("w9", Subs3.Rep("busy", """{"message":"The agent is busy."}"""))).jsonObject
        assertEquals("busy", (failed.getValue("code") as JsonPrimitive).content)
        assertEquals("The agent is busy.", (failed.getValue("message") as JsonPrimitive).content)
        assertEquals(json(fixture("app.reply.error")), json(BridgeCodec.error("w5", "busy", "The agent is working.")))
        assertEquals(json(fixture("app.term")), json(BridgeCodec.term(TermFacts(TermAttention.WORKING, link = true, name = "t7"))))
        assertEquals(json(fixture("app.term.gone")), json(BridgeCodec.term(TermFacts(null, link = false))))
    }

    @Test
    fun `ready subscribes, the store's messages reach the page, and a request goes as it came`() = runTest(UnconfinedTestDispatcher()) {
        val subs = Subs3(TestScope())
        val wire = mutableListOf<Pair<JsonObject, String?>>()
        subs.attach({ h, b -> wire += h to b; true }) { true }
        val posted = mutableListOf<String>()
        var line: String? = null
        val bridge = SessionBridge3(this, subs, "t7", MutableStateFlow(TermFacts(TermAttention.WORKING, true)), onTerminal = {}, post = { posted += it })
        bridge.start()
        bridge.receive(fixture("page.ready"))
        runCurrent()
        val sub = wire.single()
        assertEquals("sub", (sub.first["t"] as JsonPrimitive).content)
        assertEquals(json(SessionBridge3.what("t7")), json(sub.second!!))
        val subId = (sub.first["sub"] as JsonPrimitive).content.toInt()
        val header = JsonObject(mapOf("t" to JsonPrimitive("sub.snap"), "sub" to JsonPrimitive(subId), "epoch" to JsonPrimitive("e1"), "rev" to JsonPrimitive(1)))
        subs.onControl(Transport3.Control(0, header, """{"turns":[]}""".encodeToByteArray()))
        runCurrent()
        val ts = posted.map { (json(it).jsonObject.getValue("t") as JsonPrimitive).content }
        // `opening`, then the subscription as it came: the page reads live, or how it ended, from that (live.ts).
        assertEquals(listOf("term", "state", "sub"), ts)
        assertEquals("opening", (json(posted[1]).jsonObject.getValue("phase") as JsonPrimitive).content)

        bridge.receive(fixture("page.req.prompt"))
        runCurrent()
        val req = wire.last()
        assertEquals("req", (req.first["t"] as JsonPrimitive).content)
        assertEquals(json(fixture("page.req.prompt")).jsonObject.getValue("body"), json(req.second!!))
        val rid = (req.first["rid"] as JsonPrimitive).content
        subs.onControl(Transport3.Control(0, JsonObject(mapOf("t" to JsonPrimitive("rep"), "rid" to JsonPrimitive(rid))), "{}".encodeToByteArray()))
        runCurrent()
        assertEquals(true, (json(posted.last()).jsonObject.getValue("ok") as JsonPrimitive).content.toBoolean())

        // A CoS line: the prompt's text goes to the line.
        val cos = SessionBridge3(this, subs, "cos", MutableStateFlow(TermFacts(null, true)), onTerminal = {}, sendPrompt = { line = it }, post = { posted += it })
        cos.receive(fixture("page.req.prompt"))
        runCurrent()
        assertEquals("Run the tests", line)
        bridge.stop()
    }

    /** What the bridge posts, and calls, for these page messages alone (no `ready` before them). */
    private fun TestScope.heard(vararg messages: String): List<String> {
        val out = mutableListOf<String>()
        val bridge = SessionBridge3(
            this, Subs3(TestScope()), "t7", MutableStateFlow(TermFacts(null, true)),
            onTerminal = { out += "terminal" },
            onMarkdown = { out += "markdown ${it.sessionKey} ${it.reference}" },
            onOverlay = { out += "overlay $it" },
            post = { out += it },
        )
        for (m in messages) bridge.receive(m)
        runCurrent()
        return out
    }

    @Test
    fun `a request the app does not know is answered unsupported, and what asks for no answer gets none`() = runTest(UnconfinedTestDispatcher()) {
        for (m in listOf("""{"v":1,"t":"interrupt","id":"w5"}""", """{"v":1,"t":"later-thing","id":"w5","x":1}""")) assertEquals(
            listOf("""{"v":1,"t":"reply","id":"w5","ok":false,"code":"unsupported","message":"Not over protocol 3."}"""),
            heard(m),
        )
        assertEquals(
            emptyList<String>(),
            heard("""{"v":1,"t":"interrupt"}""", """{"v":1,"t":"later-thing"}""", """{"v":1}""", """{"v":2,"t":"interrupt","id":"w5"}""", "[]", "not json"),
        )
    }

    @Test
    fun `every sample of what the page says is one the app knows`() = runTest(UnconfinedTestDispatcher()) {
        val samples = dir.listFiles { f -> f.name.startsWith("page.") }!!
        assertTrue(samples.isNotEmpty())
        for (f in samples) assertTrue(f.name, heard(f.readText()).none { "\"unsupported\"" in it })
    }

    @Test
    fun `the page's own messages reach the pane, and one that cannot be read goes nowhere`() = runTest(UnconfinedTestDispatcher()) {
        assertEquals(listOf("terminal"), heard(fixture("page.terminal")))
        assertEquals(listOf(SessionBridge3.state("opening")), heard(fixture("page.resync")))
        assertEquals(listOf("markdown k notes/a.md"), heard("""{"v":1,"t":"markdown","sessionKey":"k","reference":"notes/a.md"}"""))
        assertEquals(listOf("overlay true", "overlay false"), heard("""{"v":1,"t":"overlay","open":true}""", """{"v":1,"t":"overlay","open":false}"""))
        assertEquals(
            emptyList<String>(),
            heard(
                """{"v":1,"t":"markdown","reference":"notes/a.md"}""",
                """{"v":1,"t":"markdown","sessionKey":"k","reference":""}""",
                """{"v":1,"t":"markdown","sessionKey":"k","reference":"${"x".repeat(4097)}"}""",
                """{"v":1,"t":"overlay"}""",
            ),
        )
    }
}
