package no.nyta.gjetrlive.phone.hybrid

import kotlin.concurrent.thread
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.job
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import no.nyta.gjetrlive.core.RequestException
import no.nyta.gjetrlive.core.Subs3
import no.nyta.gjetrlive.core.TermAttention
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The app's end of the session page's bridge, from the page's side: what it says goes in as text and what it is
 * sent comes out as text, over a real Subs3, against fixtures/bridge (hostSession3.test.ts reads the same files).
 */
@OptIn(ExperimentalCoroutinesApi::class)
class SessionBridge3Test {
    private fun fixture(name: String): String = bridgeFixtures.resolve("$name.json").readText()
    private val ready = fixture("page.ready")
    private val resync = fixture("page.resync")

    /** The session of t7 on the screen, held as WebSessionPane holds it: its scope ends when it leaves. */
    private class Page(private val test: TestScope, subs: Subs3, facts: TermFacts? = WORKING, sendPrompt: (suspend (String) -> Unit)? = null) {
        private val scope = CoroutineScope(test.backgroundScope.coroutineContext + Job(test.backgroundScope.coroutineContext.job))
        val term = MutableSharedFlow<TermFacts>(replay = 1)
        val finished = MutableSharedFlow<Pair<String, String>>(extraBufferCapacity = 16)
        /** What reached the pane. */
        val heard = mutableListOf<String>()
        /** The page that posted last. */
        private var reply: ((String) -> Unit)? = null
        private val bridge = SessionBridge3(
            scope = scope,
            subs = subs,
            addr = "t7",
            term = term,
            finished = finished,
            sendPrompt = sendPrompt,
            outlive = test.backgroundScope,
            onTerminal = { heard += "terminal" },
            onMarkdown = { heard += "markdown ${it.sessionKey} ${it.reference}" },
            onOverlay = { heard += "overlay $it" },
            post = { reply?.invoke(it) },
        )

        init {
            facts?.let(term::tryEmit)
            bridge.start()
            test.runCurrent()
        }

        fun says(text: String, from: Loaded) {
            reply = { from.got += it }
            bridge.receive(text)
        }
        fun back() = reply?.invoke(SessionCodec.back())
        fun markdownClosed() = reply?.invoke(SessionCodec.markdownClosed())

        /** The pane has a new client, and a new bridge with it: this one stops while the page stays loaded. */
        fun stops() = bridge.stop()

        /** The page leaves the screen. */
        fun leaves() {
            bridge.stop()
            scope.cancel()
        }
    }

    private companion object {
        val WORKING = TermFacts(TermAttention.WORKING, link = true, name = "t7")
        const val OPENING = """{"v":1,"t":"state","phase":"opening"}"""
        const val DONE = """{"v":1,"t":"term","attention":"done","link":true,"name":"t7"}"""
    }

    private val working = fixture("app.term")

    private fun assertSent(web: Loaded, vararg want: String) {
        assertEquals(want.map(::json), web.got.map(::json))
        web.got.clear()
    }

    /** A page that is ready, with nothing sent to it yet, and the host. */
    private fun TestScope.opened(sendPrompt: (suspend (String) -> Unit)? = null): Triple<StoreHost, Page, Loaded> {
        val host = host()
        val web = Loaded()
        val page = Page(this, host.subs, sendPrompt = sendPrompt)
        page.says(ready, web)
        web.got.clear()
        page.heard.clear()
        return Triple(host, page, web)
    }

    // ---------- ready, resync and what is sent ----------

    @Test
    fun `ready is answered with the terminal's facts and opening, then the session as the host sent it`() = runTest {
        val host = host()
        val page = Page(this, host.subs)
        val web = Loaded()
        page.says(ready, web)
        assertSent(web, working, OPENING)
        assertEquals(listOf("""{"kind":"session","addr":"t7"}"""), host.sent("sub").map { it.second })
        val snap = json(fixture("app.sub.snap")).jsonObject.getValue("m").jsonObject
        host.says("sub.snap", 1, snap.getValue("body").toString())
        host.says("sub.patch", 2)
        runCurrent()
        assertSent(web, """{"v":1,"t":"sub","m":{"t":"sub.snap","epoch":"e1","rev":1,"body":${snap["body"]}}}""", sub("sub.patch", 2))
    }

    @Test
    fun `the terminal's facts wait for ready, and then go when they change`() = runTest {
        val page = Page(this, host().subs, facts = null)
        val web = Loaded()
        // Not known yet: only that the session opens.
        page.says(ready, web)
        assertSent(web, OPENING)
        page.term.emit(WORKING)
        page.term.emit(WORKING.copy())
        runCurrent()
        assertSent(web, working)
        page.term.emit(TermFacts(null, link = false))
        page.term.emit(WORKING.copy(attention = TermAttention.DONE))
        runCurrent()
        assertSent(web, fixture("app.term.gone"), DONE)
    }

    @Test
    fun `nothing is sent before the page has said anything, and ready then brings what is current`() = runTest {
        val page = Page(this, host().subs)
        val web = Loaded()
        page.back()
        page.markdownClosed()
        page.term.emit(WORKING.copy(attention = TermAttention.DONE))
        page.finished.emit("t9" to "Other")
        runCurrent()
        page.says(ready, web)
        assertSent(web, DONE, OPENING)
    }

    @Test
    fun `a page that asks before it is ready is answered, and hears nothing else`() = runTest {
        val host = host()
        val page = Page(this, host.subs)
        val web = Loaded()
        page.says(fixture("page.req"), web)
        runCurrent()
        host.rep("""{"ok":true,"outcome":"sent"}""")
        page.term.emit(WORKING.copy(attention = TermAttention.DONE))
        runCurrent()
        assertSent(web, fixture("app.reply.body"))
        assertEquals(0, host.sent("sub").size)
    }

    @Test
    fun `an agent's turn that ended is told, unless it is the page's own`() = runTest {
        val (_, page, web) = opened()
        page.finished.emit("t7" to "Own")
        page.finished.emit("t9" to "Say \"hi\"")
        runCurrent()
        assertSent(web, """{"v":1,"t":"finished","addr":"t9","name":"Say \"hi\""}""")
    }

    @Test
    fun `Back and a closed Markdown file are told each time`() = runTest {
        val (_, page, web) = opened()
        page.back()
        page.back()
        page.markdownClosed()
        page.markdownClosed()
        assertSent(web, """{"v":1,"t":"back"}""", """{"v":1,"t":"back"}""", """{"v":1,"t":"markdown.closed"}""", """{"v":1,"t":"markdown.closed"}""")
    }

    @Test
    fun `a page that loads again gets everything once more, and the one before it nothing`() = runTest {
        val (host, page, old) = opened()
        host.says("sub.snap", 1)
        host.says("sub.patch", 2)
        runCurrent()
        assertSent(old, sub("sub.snap", 1), sub("sub.patch", 2))
        page.says("""{"v":1,"t":"overlay","open":true}""", old)

        val new = Loaded()
        page.says(ready, new)
        runCurrent()
        assertSent(new, working, OPENING, sub("sub.snap", 1), sub("sub.patch", 2))
        // A new page has no overlay open, whatever the last one had.
        assertEquals(listOf("overlay true", "overlay false"), page.heard)
        host.says("sub.patch", 3)
        page.back()
        runCurrent()
        assertSent(new, """{"v":1,"t":"back"}""", sub("sub.patch", 3))
        assertSent(old)
        // The store had it all: the host was asked once.
        assertEquals(1, host.sent("sub").size)
    }

    @Test
    fun `what is sent goes to the page that said something last, ready or not`() = runTest {
        val (host, page, old) = opened()
        val new = Loaded()
        page.says(req("""{"t":"session.interrupt"}"""), old)
        runCurrent()
        page.says("""{"v":1,"t":"overlay","open":false}""", new)
        host.rep("{}")
        host.says("sub.snap", 1)
        page.markdownClosed()
        runCurrent()
        assertSent(new, """{"v":1,"t":"markdown.closed"}""", """{"v":1,"t":"reply","id":"q1","ok":true,"body":{}}""", sub("sub.snap", 1))
        assertSent(old)
    }

    @Test
    fun `resync brings it all again, and leaves an open overlay alone`() = runTest {
        val (host, page, web) = opened()
        host.says("sub.snap", 1)
        host.says("sub.patch", 2)
        runCurrent()
        web.got.clear()
        page.says(resync, web)
        runCurrent()
        assertSent(web, working, OPENING, sub("sub.snap", 1), sub("sub.patch", 2))
        assertEquals(emptyList<String>(), page.heard)
        host.says("sub.patch", 3)
        runCurrent()
        assertSent(web, sub("sub.patch", 3))
        assertEquals(1, host.sent("sub").size)
    }

    @Test
    fun `what the store hands over on the link's thread reaches the page on the page's own`() = runTest {
        val (host, _, web) = opened()
        thread {
            host.says("sub.snap", 1)
            host.says("sub.patch", 2)
        }.join()
        assertSent(web)
        runCurrent()
        assertSent(web, sub("sub.snap", 1), sub("sub.patch", 2))
    }

    @Test
    fun `a session that ended is told as the host ended it`() = runTest {
        val (host, _, web) = opened()
        host.ends("exited")
        runCurrent()
        assertSent(web, fixture("app.sub.end"))
    }

    // ---------- the page's coming and going ----------

    @Test
    fun `a page that leaves lets the session go after a while, and one that comes before that has it at once`() = runTest {
        val (host, first, web) = opened()
        host.says("sub.snap", 1)
        first.says(req("""{"t":"session.interrupt"}"""), web)
        runCurrent()
        web.got.clear()
        first.leaves()
        // The answer to what it asked, and what the session says, go nowhere.
        host.rep("{}")
        host.says("sub.patch", 2)
        runCurrent()
        assertSent(web)

        advanceTimeBy(Subs3.RELEASE_MS - 1)
        val second = Page(this, host.subs)
        val next = Loaded()
        second.says(ready, next)
        runCurrent()
        assertSent(next, working, OPENING, sub("sub.snap", 1), sub("sub.patch", 2))
        assertEquals(1, host.sent("sub").size)
        second.leaves()
        advanceTimeBy(Subs3.RELEASE_MS + 1)
        assertEquals(1, host.sent("unsub").size)
        assertEquals(emptySet<String>(), host.subs.held)
    }

    @Test
    fun `a new client's bridge says nothing to the page the old one has, which is still answered but follows nothing`() = runTest {
        val (host, old, web) = opened()
        host.says("sub.snap", 1)
        // Handed over, but not yet at the page when the bridge stops.
        old.stops()
        val new = Page(this, host.subs)
        host.says("sub.patch", 2)
        old.term.emit(WORKING.copy(attention = TermAttention.DONE))
        old.finished.emit("t9" to "Other")
        new.back()
        new.markdownClosed()
        runCurrent()
        assertSent(web)
        old.says(req("""{"t":"session.interrupt"}"""), web)
        runCurrent()
        host.rep("{}")
        runCurrent()
        assertSent(web, """{"v":1,"t":"reply","id":"q1","ok":true,"body":{}}""")
        // Until it asks for the session again.
        old.says(resync, web)
        runCurrent()
        assertSent(web, working, OPENING, sub("sub.snap", 1), sub("sub.patch", 2))
    }

    @Test
    fun `the dictations a page leaves open are cancelled on the host, though the page is gone`() = runTest {
        val (host, page, web) = opened()
        fun voice(t: String, take: String) {
            page.says(req("""{"t":"voice.take.$t","take":"$take"}"""), web)
            runCurrent()
        }
        voice("start", "k1")
        voice("start", "k2")
        voice("start", "k3")
        voice("start", "k4")
        voice("finish", "k1")
        voice("cancel", "k3")
        val before = host.sent("req").size
        page.leaves()
        runCurrent()
        fun cancelled() = host.sent("req").drop(before).map { json(it.second!!) }
        assertEquals(listOf(json("""{"t":"voice.take.cancel","take":"k2"}""")), cancelled())
        // One at a time, and a host that does not answer holds the next for 5 s.
        advanceTimeBy(5_001)
        assertEquals(listOf("k2", "k4"), cancelled().map { it.jsonObject.field("take") })
        host.rep("{}")
        page.stops()
        runCurrent()
        assertEquals(2, cancelled().size)
    }

    // ---------- requests ----------

    @Test
    fun `a request goes to the host as the page wrote it, and the host's answer comes back`() = runTest {
        val (host, page, web) = opened()
        page.says(fixture("page.req"), web)
        runCurrent()
        assertEquals(json(fixture("page.req")).jsonObject["body"], json(host.sent("req").last().second!!))
        host.rep("""{"ok":true,"outcome":"sent"}""")
        runCurrent()
        assertSent(web, fixture("app.reply.body"))

        page.says(req("""{"t":"session.prompt"}""", "w5"), web)
        runCurrent()
        host.rep("""{"message":"The agent is working."}""", "busy")
        runCurrent()
        assertSent(web, fixture("app.reply.error"))
    }

    @Test
    fun `a request waits 20 s for the host, and a dictation's finish 25 minutes`() = runTest {
        val (_, page, web) = opened()
        page.says(req("""{"t":"voice.take.finish","take":"k1"}""", "take"), web)
        page.says(req("""{"t":"session.prompt"}""", "prompt"), web)
        runCurrent()
        advanceTimeBy(19_999)
        assertSent(web)
        advanceTimeBy(2)
        assertEquals(listOf(failed("prompt", "timeout", "The host did not answer.")), web.got.map(::json))
        advanceTimeBy(25 * 60_000L - 20_002)
        assertEquals(1, web.got.size)
        advanceTimeBy(2)
        assertEquals(failed("take", "timeout", "The host did not answer."), json(web.got.last()))
    }

    @Test
    fun `on a Chief of Staff's line a prompt's text goes to the line, and the rest to the host`() = runTest {
        val said = mutableListOf<String>()
        var fails: Exception? = null
        val (host, page, web) = opened { said += it; fails?.let { e -> throw e } }
        page.says(fixture("page.req.prompt"), web)
        runCurrent()
        assertEquals(listOf("Run the tests"), said)
        assertSent(web, fixture("app.reply.ok").replace("w3", "w10"))
        fails = RequestException("busy", "The line is busy.")
        page.says(req("""{"t":"session.prompt","text":"again"}"""), web)
        fails = null
        page.says(req("""{"t":"session.prompt"}""", "q2"), web)
        runCurrent()
        assertEquals(listOf("Run the tests", "again", ""), said)
        assertEquals(0, host.sent("req").size)
        page.says(fixture("page.req"), web)
        runCurrent()
        assertEquals(1, host.sent("req").size)
    }

    @Test
    fun `a prompt the line does not take is answered with why`() = runTest {
        var fails: Exception = RequestException("busy", "The line is busy.")
        val (_, page, web) = opened { throw fails }
        page.says(fixture("page.req.prompt"), web)
        runCurrent()
        fails = IllegalStateException("Broken.")
        page.says(fixture("page.req.prompt"), web)
        runCurrent()
        assertEquals(listOf(failed("w10", "busy", "The line is busy."), failed("w10", "internal", "Broken.")), web.got.map(::json))
    }

    @Test
    fun `a request without a body, and a speech service the app does not call, are answered`() = runTest {
        val (host, page, web) = opened()
        page.says("""{"v":1,"t":"req","id":"q1"}""", web)
        page.says("""{"v":1,"t":"http","id":"q2"}""", web)
        page.says("""{"v":1,"t":"http","id":"q3","body":{"url":"http://studio/say"}}""", web)
        page.says("""{"v":1,"t":"req","body":{"t":"session.interrupt"}}""", web)
        page.says("""{"v":1,"t":"http","body":{"url":"http://studio/say"}}""", web)
        runCurrent()
        assertEquals(
            listOf(
                failed("q1", "bad-message", "A request without a body."),
                failed("q2", "bad-message", "A request without a body."),
                failed("q3", "refused", "Only https: http://studio/say"),
            ),
            web.got.map(::json),
        )
        assertEquals(0, host.sent("req").size)
    }

    // ---------- what the page says ----------

    @Test
    fun `a request the app does not know is answered unsupported, and what asks for no answer gets none`() = runTest {
        val (_, page, web) = opened()
        for (m in listOf("""{"v":1,"t":"interrupt","id":"w5"}""", """{"v":1,"t":"later-thing","id":"w5","x":1}""")) {
            page.says(m, web)
            assertEquals(failed("w5", "unsupported", "Not over protocol 3."), json(web.got.single()))
            web.got.clear()
        }
        for (m in listOf("""{"v":1,"t":"interrupt"}""", """{"v":1,"t":"later-thing"}""", """{"v":1}""", """{"v":2,"t":"interrupt","id":"w5"}""", "[]", "not json")) page.says(m, web)
        runCurrent()
        assertSent(web)
        assertEquals(emptyList<String>(), page.heard)
    }

    @Test
    fun `every page fixture is one the app reads`() = runTest {
        val samples = bridgeFixtures.listFiles { f -> f.name.startsWith("page.") }!!
        assertTrue(samples.isNotEmpty())
        for (f in samples) {
            val (_, page, web) = opened()
            page.says(f.readText(), web)
            runCurrent()
            assertTrue(f.name, web.got.none { "\"unsupported\"" in it })
            page.leaves()
        }
    }

    @Test
    fun `the page's own messages reach the pane, and one that cannot be read goes nowhere`() = runTest {
        val (_, page, web) = opened()
        page.says(fixture("page.terminal"), web)
        page.says("""{"v":1,"t":"markdown","sessionKey":"k","reference":"notes/a.md"}""", web)
        page.says("""{"v":1,"t":"overlay","open":true}""", web)
        page.says("""{"v":1,"t":"overlay","open":false}""", web)
        assertEquals(listOf("terminal", "markdown k notes/a.md", "overlay true", "overlay false"), page.heard)
        page.heard.clear()
        for (m in listOf(
            """{"v":1,"t":"markdown","reference":"notes/a.md"}""",
            """{"v":1,"t":"markdown","sessionKey":"k","reference":""}""",
            """{"v":1,"t":"markdown","sessionKey":"k","reference":"${"x".repeat(4097)}"}""",
            """{"v":1,"t":"overlay"}""",
        )) page.says(m, web)
        runCurrent()
        assertEquals(emptyList<String>(), page.heard)
        assertSent(web)
    }
}
