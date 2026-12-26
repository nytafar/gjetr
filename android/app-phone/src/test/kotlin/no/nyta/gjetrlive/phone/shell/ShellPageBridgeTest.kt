package no.nyta.gjetrlive.phone.shell

import androidx.webkit.JavaScriptExecutionException
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewOutcomeReceiver
import java.io.File
import kotlin.concurrent.thread
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.ClientMessage
import no.nyta.gjetrlive.core.DeviceKind
import no.nyta.gjetrlive.core.HookAction
import no.nyta.gjetrlive.core.HookState
import no.nyta.gjetrlive.core.HostInfo
import no.nyta.gjetrlive.core.HostMessage
import no.nyta.gjetrlive.core.Limits
import no.nyta.gjetrlive.core.LiveChoice
import no.nyta.gjetrlive.core.LiveKind
import no.nyta.gjetrlive.core.LocalDevice
import no.nyta.gjetrlive.core.MediaKind
import no.nyta.gjetrlive.core.MediaPlan
import no.nyta.gjetrlive.core.Protocol3
import no.nyta.gjetrlive.core.Snapshot
import no.nyta.gjetrlive.core.Subs3
import no.nyta.gjetrlive.core.Transport3
import no.nyta.gjetrlive.core.testing.FakeConnector
import no.nyta.gjetrlive.core.testing.FakeMediaPeer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The app's end of a shell page's bridge, from the page's side: what it says goes in as text and what it is
 * sent comes out as text, over a real Subs3 and a real CallClient, against fixtures/bridge/shell (the pages'
 * tests read the same files). The world, the prefs and the panel are texts the bridge does not read.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class ShellPageBridgeTest {
    private val bridge = File(System.getProperty("gjetr.bridgeFixtures") ?: "../../fixtures/bridge")
    private val dir = File(bridge, "shell")
    private fun fixture(name: String): String = File(dir, "$name.json").readText()
    private fun json(text: String): JsonElement = Json.parseToJsonElement(text)
    private fun JsonObject.str(k: String): String? = (get(k) as? JsonPrimitive)?.content
    private val ready = fixture("page.ready")
    private val resync = fixture("page.resync")

    /** The host as the store sees it: what it was sent, and what it says. */
    private inner class Host(val subs: Subs3) {
        val wire = mutableListOf<Pair<JsonObject, String?>>()
        /** The subscriptions the last hello named. */
        var held = emptyList<JsonObject>()
        private val port = Subs3.Port { h, b -> wire += h to b; true }

        fun up() = subs.attach(port) { held = it; true }
        fun down() = subs.detach(port)
        fun sent(t: String) = wire.filter { it.first.str("t") == t }

        private fun control(body: String, vararg header: Pair<String, JsonPrimitive>) {
            subs.onControl(Transport3.Control(0, JsonObject(header.toMap()), body.encodeToByteArray()))
        }

        /** A message of the workspace subscription last asked for. */
        fun workspace(t: String, rev: Long, body: String = body(t, rev)) =
            control(body, "t" to JsonPrimitive(t), "sub" to JsonPrimitive(sent("sub").last().first.str("sub")!!.toInt()), "epoch" to JsonPrimitive("e1"), "rev" to JsonPrimitive(rev))

        /** Answers the last request. */
        fun rep(body: String, code: String? = null) {
            val rid = "rid" to JsonPrimitive(sent("req").last().first.str("rid"))
            if (code == null) control(body, "t" to JsonPrimitive("rep"), rid) else control(body, "t" to JsonPrimitive("rep"), rid, "code" to JsonPrimitive(code))
        }
    }

    /** What one loaded page is sent. */
    private class Loaded : JavaScriptReplyProxy() {
        val got = mutableListOf<String>()
        override fun postMessage(message: String) { got += message }
        override fun postMessage(arrayBuffer: ByteArray) = error("only text goes to a page")
        override fun executeJavaScript(script: String, receiver: WebViewOutcomeReceiver<String, JavaScriptExecutionException>?) = error("only text goes to a page")
    }

    /** A shell page on the screen, wired as ShellPage wires it: its scope ends when it leaves. */
    private class Page(test: TestScope, private val subs: Subs3, private val page: String = "agents", private val client: () -> CallClient? = { null }) {
        private val scope = CoroutineScope(test.backgroundScope.coroutineContext + Job(test.backgroundScope.coroutineContext.job))
        /** What reached the frame. */
        val heard = mutableListOf<ShellMessage>()
        private val link = ShellLink()
        private val workspace = ShellWorkspace(subs, scope, link)
        private var world = "world 1"
        private var prefs = "prefs 1"
        private var panel: String? = null

        fun show(world: String = this.world, prefs: String = this.prefs, panel: String? = this.panel) {
            this.world = world
            this.prefs = prefs
            this.panel = panel
            link.send("world", world)
            link.send("prefs", prefs)
            panel?.let { link.send("panel", it) }
        }

        fun back() = link.event(ShellCodec.back())

        fun says(text: String, from: Loaded) {
            ShellCodec.request(text)?.let { r ->
                scope.launch { link.event(ShellCodec.answer(r, if (page == "settings") ({ appRequest(client(), it) }) else null) { body, timeout -> subs.request(body, timeout) }) }
                return
            }
            val m = ShellCodec.decode(text) ?: return
            if (m == ShellMessage.Ready) {
                link.ready(from, listOfNotNull("world" to world, "prefs" to prefs, panel?.let { "panel" to it }).toMap())
                workspace.follow()
            } else if (m == ShellMessage.Resync) {
                workspace.follow()
            } else {
                heard += m
            }
        }

        /** The page leaves the screen. */
        fun leaves() {
            workspace.stop()
            scope.cancel()
        }
    }

    private fun TestScope.host(): Host = Host(Subs3(backgroundScope)).also { it.up() }

    /** A sample body; a snapshot's is long, since the store asks for the whole again once its patches outweigh it. */
    private fun body(t: String, rev: Long) = if (t == "sub.snap") """{"rev":$rev,"all":"${"x".repeat(200)}"}""" else """{"rev":$rev}"""
    private fun sub(t: String, rev: Long) = """{"v":1,"t":"sub","m":{"t":"$t","epoch":"e1","rev":$rev,"body":${body(t, rev)}}}"""
    private fun failed(id: String, code: String, message: String) = json("""{"v":1,"t":"reply","id":"$id","ok":false,"code":"$code","message":"$message"}""")
    private fun req(body: String, id: String = "q1") = """{"v":1,"t":"req","id":"$id","body":$body}"""

    // ---------- ready, resync and what is sent ----------

    @Test
    fun `ready is answered with the world, the prefs and the panel, then the workspace as the host sent it`() = runTest {
        val host = host()
        val page = Page(this, host.subs)
        val web = Loaded()
        page.show(panel = "panel 1")
        assertEquals(emptyList<String>(), web.got)
        page.says(ready, web)
        assertEquals(listOf("world 1", "prefs 1", "panel 1"), web.got)
        assertEquals(listOf(Protocol3.WHAT_WORKSPACE), host.sent("sub").map { it.second })

        val ws = json(File(bridge, "../protocol/valid/host.workspace.json").readText()).jsonObject
        host.workspace("sub.snap", 7, JsonObject(ws - "v" - "t" - "rev").toString())
        runCurrent()
        assertEquals(4, web.got.size)
        assertEquals(json(fixture("app.sub.workspace")), json(web.got.last()))
        assertEquals(emptyList<ShellMessage>(), page.heard)
    }

    @Test
    fun `a page without a panel is not sent one, and one whose panel went is not told`() = runTest {
        val page = Page(this, host().subs)
        val web = Loaded()
        page.says(ready, web)
        assertEquals(listOf("world 1", "prefs 1"), web.got)
        page.show(panel = "panel 1")
        page.show(panel = null)
        page.show(panel = "panel 1")
        assertEquals(listOf("world 1", "prefs 1", "panel 1"), web.got)
        page.show(panel = null)
        web.got.clear()
        page.says(ready, web)
        assertEquals(listOf("world 1", "prefs 1"), web.got)
    }

    @Test
    fun `only what changed is sent again, and Back each time`() = runTest {
        val page = Page(this, host().subs)
        val web = Loaded()
        page.show(panel = "panel 1")
        page.says(ready, web)
        web.got.clear()
        page.show()
        assertEquals(emptyList<String>(), web.got)
        page.show(world = "world 2")
        page.show(prefs = "prefs 2")
        page.show(panel = "panel 2")
        page.show(world = "world 1")
        page.show(world = "world 3", prefs = "prefs 3", panel = "panel 3")
        assertEquals(listOf("world 2", "prefs 2", "panel 2", "world 1", "world 3", "prefs 3", "panel 3"), web.got)
        web.got.clear()
        page.back()
        page.back()
        assertEquals(List(2) { json(fixture("app.back")) }, web.got.map(::json))
    }

    @Test
    fun `nothing is sent before ready, and ready then brings what is current`() = runTest {
        val host = host()
        val page = Page(this, host.subs)
        val web = Loaded()
        page.show(world = "world 2")
        page.back()
        // A page that asks before it is ready: the host is asked, and the answer has nowhere to go.
        page.says(fixture("page.req.term-mark"), web)
        page.says(resync, web)
        runCurrent()
        host.rep("{}")
        host.workspace("sub.snap", 1)
        runCurrent()
        assertEquals(emptyList<String>(), web.got)
        page.says(ready, web)
        runCurrent()
        assertEquals(listOf("world 2", "prefs 1", sub("sub.snap", 1)), web.got)
        assertEquals(1, host.sent("sub").size)
    }

    @Test
    fun `a page that loads again gets everything once more, and the one before it nothing`() = runTest {
        val host = host()
        val page = Page(this, host.subs)
        val old = Loaded()
        val new = Loaded()
        page.show(panel = "panel 1")
        page.says(ready, old)
        host.workspace("sub.snap", 1)
        host.workspace("sub.patch", 2)
        runCurrent()
        assertEquals(listOf("world 1", "prefs 1", "panel 1", sub("sub.snap", 1), sub("sub.patch", 2)), old.got)
        // What the new page says before its ready is still answered where the last ready came from.
        page.says(req("""{"t":"session.prompt"}""", "early"), new)
        runCurrent()
        assertEquals(failed("early", "unsupported", "A shell page cannot ask for session.prompt."), json(old.got.last()))
        old.got.clear()

        page.says(ready, new)
        runCurrent()
        host.workspace("sub.patch", 3)
        page.show(prefs = "prefs 2")
        runCurrent()
        assertEquals(listOf("world 1", "prefs 1", "panel 1", sub("sub.snap", 1), sub("sub.patch", 2), "prefs 2", sub("sub.patch", 3)), new.got)
        assertEquals(emptyList<String>(), old.got)
        // The store had it all: the host was asked once, and each message came once.
        assertEquals(1, host.sent("sub").size)
    }

    @Test
    fun `resync follows the workspace again, and only that`() = runTest {
        val host = host()
        val page = Page(this, host.subs)
        val web = Loaded()
        page.says(ready, web)
        host.workspace("sub.snap", 1)
        host.workspace("sub.patch", 2)
        runCurrent()
        web.got.clear()
        page.says(resync, web)
        runCurrent()
        assertEquals(listOf(sub("sub.snap", 1), sub("sub.patch", 2)), web.got)
        host.workspace("sub.patch", 3)
        runCurrent()
        assertEquals(sub("sub.patch", 3), web.got.last())
        assertEquals(3, web.got.size)

        // Another host was paired: nothing until the page follows again, and then the host is asked afresh.
        host.subs.clear()
        web.got.clear()
        page.says(resync, web)
        assertEquals(2, host.sent("sub").size)
        host.workspace("sub.snap", 1)
        runCurrent()
        assertEquals(listOf(sub("sub.snap", 1)), web.got)
    }

    @Test
    fun `what the store hands over on the link's thread reaches the page on the page's own`() = runTest {
        val host = host()
        val page = Page(this, host.subs)
        val web = Loaded()
        page.says(ready, web)
        web.got.clear()
        thread {
            host.workspace("sub.snap", 1)
            host.workspace("sub.patch", 2)
        }.join()
        assertEquals(emptyList<String>(), web.got)
        runCurrent()
        assertEquals(listOf(sub("sub.snap", 1), sub("sub.patch", 2)), web.got)
    }

    // ---------- the link, and the page's coming and going ----------

    @Test
    fun `a lost link says nothing to the page, and the next one goes on from where the store was`() = runTest {
        val host = host()
        val page = Page(this, host.subs)
        val web = Loaded()
        page.says(ready, web)
        host.workspace("sub.snap", 1)
        runCurrent()
        web.got.clear()
        host.down()
        runCurrent()
        host.up()
        runCurrent()
        assertEquals(emptyList<String>(), web.got)
        assertEquals(listOf("e1" to "1"), host.held.map { it.str("epoch") to it.str("rev") })
        host.workspace("sub.patch", 2)
        runCurrent()
        assertEquals(listOf(sub("sub.patch", 2)), web.got)
    }

    @Test
    fun `a page that leaves lets the workspace go after a while, and one that comes before that has it at once`() = runTest {
        val host = host()
        val first = Page(this, host.subs)
        val web = Loaded()
        first.says(ready, web)
        host.workspace("sub.snap", 1)
        runCurrent()
        first.says(fixture("page.req.term-mark"), web)
        runCurrent()
        web.got.clear()
        first.leaves()
        // The answer to what it asked, and what the workspace says, go nowhere.
        host.rep("{}")
        host.workspace("sub.patch", 2)
        runCurrent()
        assertEquals(emptyList<String>(), web.got)

        advanceTimeBy(Subs3.RELEASE_MS - 1)
        val second = Page(this, host.subs)
        val next = Loaded()
        second.says(ready, next)
        runCurrent()
        assertEquals(listOf("world 1", "prefs 1", sub("sub.snap", 1), sub("sub.patch", 2)), next.got)
        assertEquals(1, host.sent("sub").size)
        second.leaves()
        advanceTimeBy(Subs3.RELEASE_MS + 1)
        assertEquals(1, host.sent("unsub").size)
        assertEquals(emptySet<String>(), host.subs.held)
    }

    @Test
    fun `two pages share one subscription, and one leaving takes nothing from the other`() = runTest {
        val host = host()
        val agents = Page(this, host.subs)
        val workspace = Page(this, host.subs, "workspace")
        val a = Loaded()
        val w = Loaded()
        agents.says(ready, a)
        workspace.says(ready, w)
        host.workspace("sub.snap", 1)
        runCurrent()
        assertEquals(a.got, w.got)
        assertEquals(1, host.sent("sub").size)
        agents.leaves()
        advanceTimeBy(Subs3.RELEASE_MS + 1)
        host.workspace("sub.patch", 2)
        runCurrent()
        assertEquals(sub("sub.patch", 2), w.got.last())
        assertEquals(3, a.got.size)
    }

    // ---------- what the page says ----------

    @Test
    fun `what the reader did reaches the frame, and what the app cannot read goes nowhere`() = runTest {
        val host = host()
        val page = Page(this, host.subs)
        val web = Loaded()
        page.says(ready, web)
        web.got.clear()
        for (f in listOf("page.open", "page.set.preset", "page.pin", "page.depth")) page.says(fixture(f), web)
        assertEquals(listOf(ShellMessage.Open("term:t7"), ShellMessage.Set("preset", "space"), ShellMessage.Pin, ShellMessage.Depth(1)), page.heard)
        page.heard.clear()
        for (text in listOf(
            "not json", "[]", """{"v":2,"t":"ready"}""", """{"v":1,"t":"later-thing","id":"q1"}""",
            // A request with no id or no body is not one, and gets no answer.
            """{"v":1,"t":"req","body":{"t":"term.mark"}}""", """{"v":1,"t":"req","id":7,"body":{"t":"term.mark"}}""", """{"v":1,"t":"req","id":"q1"}""",
        )) page.says(text, web)
        runCurrent()
        assertEquals(emptyList<ShellMessage>(), page.heard)
        assertEquals(emptyList<String>(), web.got)
        assertEquals(1, host.wire.size)
    }

    @Test
    fun `every page fixture is one the app reads`() = runTest {
        val pages = dir.listFiles { f -> f.name.startsWith("page.") }!!
        assertTrue(pages.size > 8)
        for (f in pages) {
            val host = host()
            val page = Page(this, host.subs, "settings")
            val web = Loaded()
            page.says(ready, web)
            host.workspace("sub.snap", 1)
            runCurrent()
            val before = web.got.size
            page.says(f.readText(), web)
            runCurrent()
            // It was heard, or something was sent back, or the host was asked.
            assertTrue(f.name, page.heard.size + (web.got.size - before) + host.sent("req").size > 0)
            assertTrue(f.name, web.got.none { "\"unsupported\"" in it })
            page.leaves()
        }
    }

    // ---------- requests the host answers ----------

    /** A page that is ready, with nothing sent to it yet, and the host. */
    private fun TestScope.opened(page: String = "agents", client: () -> CallClient? = { null }): Triple<Host, Page, Loaded> {
        val host = host()
        val web = Loaded()
        val p = Page(this, host.subs, page, client)
        p.says(ready, web)
        web.got.clear()
        return Triple(host, p, web)
    }

    @Test
    fun `a request goes to the host as the page wrote it, and the host's answer comes back`() = runTest {
        val (host, page, web) = opened()
        for ((ask, answer) in listOf("page.req.term-start" to "app.reply.started", "page.req.term-mark" to "app.reply.ack", "page.req.term-stop" to "app.reply.error")) {
            page.says(fixture(ask), web)
            runCurrent()
            assertEquals(json(fixture(ask)).jsonObject["body"], json(host.sent("req").last().second!!))
            val want = json(fixture(answer)).jsonObject
            if (want.str("ok") == "true") host.rep(want["body"].toString()) else host.rep("""{"message":"${want.str("message")}"}""", want.str("code"))
            runCurrent()
            assertEquals(want, json(web.got.last()))
        }
        assertEquals(3, web.got.size)
        assertEquals(emptyList<ShellMessage>(), page.heard)
    }

    @Test
    fun `a host's error without words says its code`() = runTest {
        val (host, page, web) = opened()
        page.says(req("""{"t":"term.mark"}"""), web)
        runCurrent()
        host.rep("{}", "busy")
        runCurrent()
        assertEquals(failed("q1", "busy", "busy"), json(web.got.single()))
    }

    @Test
    fun `answers come in the order the host gives them`() = runTest {
        val (host, page, web) = opened()
        page.says(req("""{"t":"term.stop"}""", "slow"), web)
        runCurrent()
        val slow = host.sent("req").last()
        page.says(req("""{"t":"term.mark"}""", "quick"), web)
        runCurrent()
        host.rep("{}")
        runCurrent()
        host.wire += slow
        host.rep("{}")
        runCurrent()
        assertEquals(listOf("quick", "slow"), web.got.map { json(it).jsonObject.str("id") })
    }

    @Test
    fun `an answer goes to the page that is ready when it comes`() = runTest {
        val (host, page, web) = opened()
        page.says(req("""{"t":"term.mark"}"""), web)
        runCurrent()
        val again = Loaded()
        page.says(ready, again)
        host.rep("{}")
        runCurrent()
        assertEquals(emptyList<String>(), web.got)
        assertEquals("q1", json(again.got.last()).jsonObject.str("id"))
    }

    @Test
    fun `an agent's start waits 35 s for the host, and the rest 20`() = runTest {
        val (_, page, web) = opened()
        page.says(req("""{"t":"term.start"}""", "start"), web)
        page.says(req("""{"t":"term.stop"}""", "stop"), web)
        runCurrent()
        advanceTimeBy(19_999)
        assertEquals(emptyList<String>(), web.got)
        advanceTimeBy(2)
        assertEquals(listOf(failed("stop", "timeout", "The host did not answer.")), web.got.map(::json))
        advanceTimeBy(14_998)
        assertEquals(1, web.got.size)
        advanceTimeBy(2)
        assertEquals(failed("start", "timeout", "The host did not answer."), json(web.got.last()))
    }

    @Test
    fun `a request without a link, or whose link goes, is answered link-lost`() = runTest {
        val (host, page, web) = opened()
        page.says(req("""{"t":"term.mark"}"""), web)
        runCurrent()
        host.down()
        runCurrent()
        assertEquals(failed("q1", "link-lost", "Lost the host."), json(web.got.single()))
        page.says(req("""{"t":"term.mark"}""", "q2"), web)
        runCurrent()
        assertEquals(failed("q2", "link-lost", "The host is not connected."), json(web.got.last()))
    }

    @Test
    fun `what a shell page may not ask is unsupported, and the host is not asked`() = runTest {
        val (host, page, web) = opened()
        page.says(req("""{"t":"session.prompt","text":"hi"}""", "sk3x9q-4"), web)
        page.says(req("{}"), web)
        // The host's settings and Claude's hook are the settings page's alone.
        page.says(req("""{"t":"host.setting","parkAfterSec":30}"""), web)
        page.says(req("""{"t":"claude.hook","action":"check"}"""), web)
        assertEquals(emptyList<String>(), web.got)
        runCurrent()
        assertEquals(
            listOf(
                json(fixture("app.reply.unsupported")),
                failed("q1", "unsupported", "A shell page cannot ask for that."),
                failed("q1", "unsupported", "A shell page cannot ask for host.setting."),
                failed("q1", "unsupported", "A shell page cannot ask for claude.hook."),
            ),
            web.got.map(::json),
        )
        assertEquals(0, host.sent("req").size)
    }

    // ---------- requests the app makes itself (the settings page) ----------

    /** A client with its link up, and its host. */
    private fun TestScope.client(): Pair<FakeConnector, CallClient> {
        val conn = FakeConnector()
        var n = 0
        val client = CallClient(conn, "ws://test#t", LocalDevice(DeviceKind.PHONE, "test"), { FakeMediaPeer() }, backgroundScope, newId = { "id${++n}" })
        runCurrent()
        conn.deliver(HostMessage.Welcome(1, HostInfo("h", "laptop", "0"), MediaPlan(MediaKind.WEBRTC, emptyList()), Limits(30_000), Snapshot(emptyList(), emptyList())))
        runCurrent()
        conn.sent.clear()
        return conn to client
    }

    @Test
    fun `the settings page sets what the host stores, one message for each`() = runTest {
        val (conn, client) = client()
        val (host, page, web) = opened("settings") { client }
        page.says(fixture("page.req.host-setting"), web)
        runCurrent()
        assertEquals(listOf<ClientMessage>(ClientMessage.HostSetting("id1", parkAfterSec = 30)), conn.sent.toList())
        assertEquals(emptyList<String>(), web.got)
        conn.deliver(HostMessage.Ack("id1"))
        runCurrent()
        assertEquals(json("""{"v":1,"t":"reply","id":"sk3x9q-5","ok":true,"body":{}}"""), json(web.got.single()))

        conn.sent.clear()
        page.says(req("""{"t":"host.setting","live":{"kind":"codex","provider":"stock-bare"},"parkAfterSec":0,"requireTap":true}"""), web)
        for (id in listOf("id2", "id3", "id4")) {
            runCurrent()
            assertEquals(1, web.got.size)
            conn.deliver(HostMessage.Ack(id))
        }
        runCurrent()
        assertEquals(2, web.got.size)
        assertEquals(
            listOf<ClientMessage>(
                ClientMessage.HostSetting("id2", requireTap = true),
                ClientMessage.HostSetting("id3", parkAfterSec = 0),
                ClientMessage.HostSetting("id4", live = LiveChoice(LiveKind.CODEX, "stock-bare")),
            ),
            conn.sent.toList(),
        )
        // Its other requests go through the store as any page's do.
        page.says(fixture("page.req.term-mark"), web)
        runCurrent()
        assertEquals(1, host.sent("req").size)
        assertEquals(3, conn.sent.size)
    }

    @Test
    fun `the settings page has Claude's hook checked or installed, and gets its state as the fixture holds it`() = runTest {
        val (conn, client) = client()
        val (_, page, web) = opened("settings") { client }
        page.says(fixture("page.req.claude-hook"), web)
        runCurrent()
        assertEquals(listOf<ClientMessage>(ClientMessage.ClaudeHook("id1", "studio", HookAction.INSTALL)), conn.sent.toList())
        conn.deliver(
            HostMessage.ClaudeHookState(
                "id1", "studio", HookState.INSTALLED,
                settingsPath = "/home/user/.claude/settings.json", scriptPath = "/home/user/.local/share/gjetr-live/claude-hook.sh",
            ),
        )
        runCurrent()
        assertEquals(json(fixture("app.reply.hook")), json(web.got.single()))
        // No machine: the host's own.
        page.says(req("""{"t":"claude.hook","action":"check"}"""), web)
        runCurrent()
        assertEquals(ClientMessage.ClaudeHook("id2", null, HookAction.CHECK), conn.sent.last())
    }

    @Test
    fun `a setting the app cannot read, or the protocol does not take, is a bad message`() = runTest {
        val (conn, client) = client()
        val (_, page, web) = opened("settings") { client }
        fun says(body: String, message: String) {
            page.says(req(body), web)
            runCurrent()
            assertEquals(body, failed("q1", "bad-message", message), json(web.got.last()))
        }
        says("""{"t":"host.setting"}""", "Nothing to set.")
        says("""{"t":"host.setting","requireTap":"yes"}""", "Nothing to set.")
        says("""{"t":"host.setting","parkAfterSec":"30"}""", "Nothing to set.")
        says("""{"t":"host.setting","live":{"kind":"watch","provider":"fused"}}""", "Nothing to set.")
        says("""{"t":"host.setting","live":{"kind":"cos","provider":"<b>"}}""", "Nothing to set.")
        says("""{"t":"host.setting","live":{"kind":"cos","provider":7}}""", "Nothing to set.")
        says("""{"t":"host.setting","parkAfterSec":601}""", "parkAfterSec must be 0..600")
        says("""{"t":"claude.hook","action":"remove"}""", "Check or install?")
        says("""{"t":"claude.hook","action":"check","machine":""}""", "machine must be 1..100 characters")
        assertEquals(emptyList<ClientMessage>(), conn.sent.toList())
        assertEquals(9, web.got.size)
    }

    @Test
    fun `a host's error to the app's own request comes with its code, and what was left to set is not set`() = runTest {
        val (conn, client) = client()
        val (_, page, web) = opened("settings") { client }
        page.says(req("""{"t":"host.setting","parkAfterSec":30,"live":{"kind":"cos","provider":"other"}}"""), web)
        runCurrent()
        conn.deliver(HostMessage.Error(code = "bad-setting", message = "Not here.", reqId = "id1", fatal = false))
        runCurrent()
        assertEquals(failed("q1", "bad-setting", "Not here."), json(web.got.single()))
        assertEquals(1, conn.sent.size)
    }

    @Test
    fun `the app's own request with no client, no link, a link that goes or a silent host`() = runTest {
        var client: CallClient? = null
        val (_, page, web) = opened("settings") { client }
        val ask = req("""{"t":"host.setting","requireTap":true}""")
        page.says(ask, web)
        runCurrent()
        assertEquals(failed("q1", "link-lost", "The host is not connected."), json(web.got.last()))

        // The client there is when the page asks, so a new pairing's answers at once.
        val (conn, paired) = client()
        client = paired
        page.says(ask, web)
        runCurrent()
        assertEquals(1, conn.sent.size)
        conn.drop()
        runCurrent()
        assertEquals(failed("q1", "link-lost", "lost the host"), json(web.got.last()))
        page.says(ask, web)
        runCurrent()
        assertEquals(failed("q1", "not-connected", "not connected to the host"), json(web.got.last()))

        val (_, silent) = client()
        client = silent
        page.says(ask, web)
        runCurrent()
        assertEquals(3, web.got.size)
        advanceTimeBy(10_001)
        assertEquals(failed("q1", "timeout", "the host did not answer in 10 s"), json(web.got.last()))
    }
}
