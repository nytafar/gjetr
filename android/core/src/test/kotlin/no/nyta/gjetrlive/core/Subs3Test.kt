package no.nyta.gjetrlive.core

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class Subs3Test {
    private val what = """{"kind":"session","addr":"t1"}"""
    private val sent = mutableListOf<Pair<JsonObject, String?>>()
    private val port = Subs3.Port { h, b -> sent += h to b; true }

    private fun ctl(t: String, sub: Int, epoch: String? = null, rev: Long? = null, body: String = "{}"): Transport3.Control {
        val h = buildMap {
            put("t", JsonPrimitive(t))
            put("sub", JsonPrimitive(sub))
            epoch?.let { put("epoch", JsonPrimitive(it)) }
            rev?.let { put("rev", JsonPrimitive(it)) }
        }
        return Transport3.Control(0, JsonObject(h), body.encodeToByteArray())
    }

    private fun Subs3.up() = attach(port) { true }

    @Test
    fun `a page that comes later gets the snapshot and the patches after it, then what follows`() {
        val subs = Subs3(TestScope())
        subs.up()
        val first = mutableListOf<String>()
        subs.subscribe(what) { first += "${it.t}:${it.rev}" }
        assertEquals("sub" to what, sent.single().let { (it.first["t"] as JsonPrimitive).content to it.second })
        val sub = (sent.single().first["sub"] as JsonPrimitive).content.toInt()
        subs.onControl(ctl("sub.snap", sub, "e1", 3, """{"turns":[]}"""))
        subs.onControl(ctl("sub.patch", sub, "e1", 4))
        val later = mutableListOf<String>()
        subs.subscribe(what) { later += "${it.t}:${it.rev}" }
        subs.onControl(ctl("sub.patch", sub, "e1", 5))
        assertEquals(listOf("sub.snap:3", "sub.patch:4", "sub.patch:5"), first)
        assertEquals(listOf("sub.snap:3", "sub.patch:4", "sub.patch:5"), later)
        assertEquals("one sub for both pages", 1, sent.size)
    }

    @Test
    fun `a gap asks for the whole once, and patches wait for it`() {
        val subs = Subs3(TestScope())
        subs.up()
        val got = mutableListOf<String>()
        subs.subscribe(what) { got += "${it.t}:${it.rev}" }
        val sub = (sent.single().first["sub"] as JsonPrimitive).content.toInt()
        subs.onControl(ctl("sub.snap", sub, "e1", 1, """{"turns":[]}"""))
        subs.onControl(ctl("sub.patch", sub, "e1", 3)) // 2 is missing
        subs.onControl(ctl("sub.patch", sub, "e1", 4))
        assertEquals("asked again once", 2, sent.size)
        assertTrue("without epoch or rev", sent[1].first.keys == setOf("t", "sub"))
        subs.onControl(ctl("sub.snap", sub, "e1", 4, """{"turns":[]}"""))
        assertEquals(listOf("sub.snap:1", "sub.snap:4"), got)
    }

    @Test
    fun `hello names what is held with its epoch and rev, and a link that went leaves a newer one alone`() {
        val subs = Subs3(TestScope())
        subs.up()
        subs.subscribe(what) {}
        val sub = (sent.single().first["sub"] as JsonPrimitive).content.toInt()
        subs.onControl(ctl("sub.snap", sub, "e1", 7, "{}"))
        val other = Subs3.Port { _, _ -> true }
        var named: List<JsonObject> = emptyList()
        subs.attach(other) { named = it; true }
        assertEquals("e1", (named.single()["epoch"] as JsonPrimitive).content)
        assertEquals(7L, (named.single()["rev"] as JsonPrimitive).content.toLong())
        subs.detach(port) // the old link's end comes after the new link is up
        sent.clear()
        subs.subscribe("""{"kind":"alerts"}""") {}
        assertTrue("the old port got nothing", sent.isEmpty())
    }

    @Test
    fun `the last page gone lets go after 30 s, unless one comes back`() {
        val scope = TestScope()
        val subs = Subs3(scope)
        subs.up()
        val release = subs.subscribe(what) {}
        release()
        scope.advanceTimeBy(Subs3.RELEASE_MS - 1)
        scope.runCurrent()
        val back = subs.subscribe(what) {}
        scope.advanceTimeBy(Subs3.RELEASE_MS * 2)
        scope.runCurrent()
        assertEquals(1, sent.size)
        back()
        scope.advanceTimeBy(Subs3.RELEASE_MS + 1)
        scope.runCurrent()
        assertEquals("unsub", (sent.last().first["t"] as JsonPrimitive).content)
        assertTrue(subs.held.isEmpty())
    }

    @Test
    fun `past six held, the longest idle goes first, and a new link names only what pages follow`() {
        val subs = Subs3(TestScope())
        subs.up()
        val releases = (1..6).map { i -> subs.subscribe("""{"kind":"session","addr":"t$i"}""") {} }
        releases[1]()
        releases[0]()
        subs.subscribe("""{"kind":"session","addr":"t7"}""") {}
        assertEquals("unsub", (sent.last { (it.first["t"] as JsonPrimitive).content != "sub" }.first["t"] as JsonPrimitive).content)
        val t1 = """{"kind":"session","addr":"t1"}"""
        assertTrue("t2 went idle first", """{"kind":"session","addr":"t2"}""" !in subs.held)
        assertTrue(t1 in subs.held)
        var named: List<JsonObject> = emptyList()
        subs.attach(Subs3.Port { _, _ -> true }) { named = it; true }
        assertEquals("t3 to t7: t1 is idle, so not named and gone", 5, named.size)
        assertTrue(t1 !in subs.held)
    }

    @Test
    fun `what an ended link still delivers is dropped, and a new pairing starts empty`() {
        val subs = Subs3(TestScope())
        subs.up()
        val got = mutableListOf<String>()
        subs.subscribe(what) { got += it.t }
        val sub = (sent.single().first["sub"] as JsonPrimitive).content.toInt()
        val next = Subs3.Port { _, _ -> true }
        subs.attach(next) { true }
        subs.onControl(ctl("sub.end", sub), from = port) // the old link's reader, late
        assertEquals(setOf(what), subs.held)
        subs.onControl(ctl("sub.snap", sub, "e1", 1), from = next)
        assertEquals(listOf("sub.snap"), got)
        subs.clear()
        assertTrue(subs.held.isEmpty())
    }

    @Test
    fun `a watched terminal's facts go to its listeners, last first, and the watch is sent again on a new link`() {
        val subs = Subs3(TestScope())
        subs.up()
        val got = mutableListOf<String>()
        val release = subs.watchTerm("t7") { got += "${it.name}:${it.attention}" }
        assertEquals("term.watch" to """{"addr":"t7","on":true}""", sent.single().let { (it.first["t"] as JsonPrimitive).content to it.second })
        val info = """{"addr":"t7","live":true,"name":"fix","machine":"box","attention":"working","isAgent":true,"session":"codex"}"""
        subs.onControl(Transport3.Control(0, JsonObject(mapOf("t" to JsonPrimitive("term.info"))), info.encodeToByteArray()), port)
        val later = mutableListOf<String>()
        subs.watchTerm("t7") { later += it.name }
        assertEquals(listOf("fix:WORKING"), got)
        assertEquals(listOf("fix"), later)
        assertEquals("one watch for both", 1, sent.size)
        sent.clear()
        subs.detach(port)
        subs.up()
        assertEquals("again on the new link", listOf("""{"addr":"t7","on":true}"""), sent.map { it.second })
        release()
        assertEquals("still one listener: no off", 1, sent.size)
    }

    // ---------- the shelf (#35) ----------

    private fun shelfDir() = java.nio.file.Files.createTempDirectory("subs-shelf").toFile().also { it.deleteOnExit() }

    @Test
    fun `a session comes back from disk after a cold start, and the sub names what it holds`() {
        val dir = shelfDir()
        val scope = TestScope()
        val subs = Subs3(scope, SubsShelf(dir))
        subs.up()
        subs.subscribe(what) {}
        val sub = (sent.single().first["sub"] as JsonPrimitive).content.toInt()
        subs.onControl(ctl("sub.snap", sub, "e1", 3, """{"turns":["a"]}"""))
        subs.onControl(ctl("sub.patch", sub, "e1", 4, """{"turns":["b"]}"""))
        scope.advanceTimeBy(Subs3.SAVE_MS + 1)
        scope.runCurrent()

        // A new process: nothing in memory, the link not up yet.
        sent.clear()
        val cold = Subs3(TestScope(), SubsShelf(dir))
        val got = mutableListOf<String>()
        cold.subscribe(what) { got += "${it.t}:${it.rev}:${it.body}" }
        assertEquals(listOf("""sub.snap:3:{"turns":["a"]}""", """sub.patch:4:{"turns":["b"]}"""), got)
        var named: List<JsonObject> = emptyList()
        cold.attach(port) { named = it; true }
        assertEquals("e1", (named.single()["epoch"] as JsonPrimitive).content)
        assertEquals(4L, (named.single()["rev"] as JsonPrimitive).content.toLong())
    }

    @Test
    fun `a subscription on an up link resumes from the shelf, and an ended one is forgotten`() {
        val dir = shelfDir()
        val shelf = SubsShelf(dir)
        shelf.write(SubsShelf.Held(what, "e1", 9, listOf(SubsShelf.Stored("sub.snap", "e1", 9, null, "{}"))))
        val scope = TestScope()
        val subs = Subs3(scope, shelf)
        subs.up()
        subs.subscribe(what) {}
        val h = sent.single().first
        assertEquals("e1", (h["epoch"] as JsonPrimitive).content)
        assertEquals(9L, (h["rev"] as JsonPrimitive).content.toLong())
        subs.onControl(ctl("sub.end", (h["sub"] as JsonPrimitive).content.toInt()))
        scope.runCurrent()
        assertEquals(null, shelf.read(what))
    }

    @Test
    fun `the shelf keeps sessions only, drops the oldest past its caps, and a new pairing empties it`() {
        val dir = shelfDir()
        var clock = 1_000_000L
        val shelf = SubsShelf(dir, maxCount = 2, now = { clock })
        fun held(addr: String) = SubsShelf.Held("""{"kind":"session","addr":"$addr"}""", "e", 1, listOf(SubsShelf.Stored("sub.snap", body = "{}")))
        shelf.write(SubsShelf.Held("""{"kind":"alerts"}""", "e", 1, emptyList()))
        assertEquals(0, shelf.count)
        for (a in listOf("t1", "t2", "t3")) { clock += 10_000; shelf.write(held(a)) }
        assertEquals(2, shelf.count)
        assertEquals(null, shelf.read("""{"kind":"session","addr":"t1"}"""))
        val subs = Subs3(TestScope(), shelf)
        subs.clear()
        assertEquals(0, shelf.count)
    }
}
