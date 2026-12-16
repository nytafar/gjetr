package no.nyta.gjetrlive.core

import java.io.File
import java.nio.file.Files
import java.time.Instant
import java.time.ZoneOffset
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import no.nyta.gjetrlive.core.testing.FakeConnector
import no.nyta.gjetrlive.core.testing.FakeMediaPeer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Design 10: the `usage` message and the shelf that keeps it. The view is pinned by
 * fixtures/bridge/shell/app.world.usage.json (its `usage`), which the web shell's tests read too.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class UsageTest {
    private val fixtures = File(System.getProperty("gjetr.fixtures") ?: "../../fixtures")
    private fun protocol(name: String) = File(fixtures, "protocol/valid/$name.json").readText()
    private fun body(name: String) = (Protocol.decodeHostText(protocol(name)) as HostMessage.Usage).body
    private val host = HostInfo("h-desktop", "desktop", "0.1.0")

    /** The fixture's picture: the body came at 13:01:30 (no clock skew), drawn at 13:02 UTC. */
    private val received = Instant.parse("2026-12-12T13:01:30Z").toEpochMilli()
    private val drawn = Instant.parse("2026-12-12T13:02:00Z").toEpochMilli()
    private val min = 60_000L

    /** A clock on the test's virtual time, starting at [start]. */
    private fun TestScope.clock(start: Long) = object : Clock {
        private val base = start - testScheduler.currentTime
        override fun now() = base + testScheduler.currentTime
        override suspend fun sleep(ms: Long) = delay(ms)
    }

    private fun TestScope.shelf(dir: File, start: Long): UsageShelf {
        val io = StandardTestDispatcher(testScheduler)
        return UsageShelf(dir, clock(start), backgroundScope, zone = { ZoneOffset.UTC }, io = io)
    }

    private fun tempDir(): File = Files.createTempDirectory("usage-shelf").toFile().also { it.deleteOnExit() }

    // ---------- the wire ----------

    @Test
    fun `usage is a feature, and the account rides on a terminal and a session`() {
        assertEquals("usage", Feature.USAGE.wire)
        val patch = Protocol.decodeHostText(protocol("host.workspace.patch.account")) as HostMessage.WorkspacePatch
        assertEquals("6a0c41f2d9b3e857", patch.terms!!.single().account)
        val snap = Protocol.decodeHostText(protocol("host.session.snapshot.account")) as HostMessage.SessionSnapshot
        assertEquals("93e2a6b0f4c71d58", snap.info.account)
    }

    @Test
    fun `a value this client does not know reads as unknown, unavailable, or a blockedBy to drop`() = runTest {
        val text = protocol("host.usage")
            .replaceFirst("\"state\": \"ok\"", "\"state\": \"paused\"")
            .replace("\"blockedBy\": \"limit\"", "\"blockedBy\": \"policy\"")
            .replace("\"kind\": \"login\"", "\"kind\": \"quota-gone\"")
        val m = Protocol.decodeHostText(text) as HostMessage.Usage
        assertEquals(UsageState.UNKNOWN, m.accounts[0].state)
        assertEquals(BlockedBy.UNKNOWN, m.accounts[2].blockedBy)
        assertEquals(FailKind.UNAVAILABLE, m.accounts[4].failing!!.kind)
        val shelf = shelf(tempDir(), received)
        runCurrent()
        shelf.accept(host, m.body)
        val view = shelf.view.value
        assertEquals(AccountViewState.UNKNOWN, view.accounts[0].state)
        assertNull(view.accounts[2].blockedBy)
        assertEquals("Blocked · usable 15:40", view.accounts[2].notes.first().text)
        assertEquals("unavailable", view.accounts[4].failing!!.kind)
    }

    // ---------- the shelf ----------

    @Test
    fun `the view of the fixture's body at 13 02 is what the bridge fixture holds`() = runTest {
        val shelf = shelf(tempDir(), received)
        runCurrent()
        shelf.accept(host, body("host.usage"))
        advanceTimeBy(30_000)
        runCurrent()
        assertEquals(drawn, received + 30_000)
        val want = (Json.parseToJsonElement(File(fixtures, "bridge/shell/app.world.usage.json").readText()) as JsonObject)["usage"]
        assertEquals(want, shelf.current().toJson())
    }

    @Test
    fun `a saved snapshot is judged when it is drawn - resets pass, a block ends, figures age`() = runTest {
        val dir = tempDir()
        val live = shelf(dir, received)
        runCurrent()
        live.accept(host, body("host.usage"))
        val later = shelf(dir, Instant.parse("2026-12-12T15:45:00Z").toEpochMilli())
        val v = later.current()
        assertEquals(UsageAge.OLD, v.age)
        assertEquals("13:01", v.readAt)
        val work = v.accounts[1]
        assertNull(work.windows[0].percent)
        assertEquals("14:10", work.windows[0].rolled)
        assertEquals(UsageLevel.UNKNOWN, work.windows[0].level)
        assertEquals("7d", work.tight!!.code)
        val spare = v.accounts[2]
        assertEquals(AccountViewState.BLOCK_ENDED, spare.state)
        assertEquals("Usable again from 15:40 · not read since", spare.notes.first().text)
        assertEquals(UsageLevel.OK, spare.level)
        val aging = shelf(dir, Instant.parse("2026-12-12T13:30:00Z").toEpochMilli()).current()
        assertEquals(UsageAge.AGING, aging.age)
        assertTrue(aging.accounts[0].windows.all { it.stale })
    }

    @Test
    fun `host timestamps are moved onto the phone's clock`() = runTest {
        // The host's clock is ten minutes ahead: its figure read 30 s before it sent looks 30 s old, not 10 min in the future.
        val hostAt = Instant.parse("2026-12-12T13:11:30Z")
        val win = UsageWindow("5h", null, Opt.Some(40.0), 300, "2026-12-12T16:00:00Z", hostAt.minusSeconds(30).toString())
        val body = UsageBody(hostAt.toString(), listOf(UsageAccount("a1", UsageProvider.CLAUDE, "work", state = UsageState.OK, windows = listOf(win), running = 1)))
        val shelf = shelf(tempDir(), received)
        runCurrent()
        shelf.accept(host, body)
        val v = shelf.view.value
        assertEquals("13:01", v.readAt)
        assertEquals(UsageAge.FRESH, v.age)
        assertFalse(v.accounts[0].windows[0].stale)
    }

    @Test
    fun `the view is judged again when somebody starts to collect it, then once a minute, and not otherwise`() = runTest {
        val shelf = shelf(tempDir(), received)
        runCurrent()
        shelf.accept(host, body("host.usage"))
        assertEquals(UsageAge.FRESH, shelf.view.value.age)
        advanceTimeBy(20 * min)
        runCurrent()
        assertEquals(UsageAge.FRESH, shelf.view.value.age) // nobody collects: not re-derived
        val seen = mutableListOf<UsageAge>()
        backgroundScope.launch { shelf.view.collect { seen.add(it.age) } }
        runCurrent()
        assertEquals(UsageAge.AGING, shelf.view.value.age) // at once, not a minute later
        advanceTimeBy(100 * min)
        runCurrent()
        assertEquals(UsageAge.OLD, shelf.view.value.age)
        assertEquals(listOf(UsageAge.FRESH, UsageAge.AGING, UsageAge.OLD), seen.distinct())
    }

    @Test
    fun `a file that does not decode is the empty view, and the next accept replaces it`() = runTest {
        val dir = tempDir()
        File(dir, UsageShelf.FILE).writeText("{\"v\":1,\"host\":")
        val shelf = shelf(dir, received)
        runCurrent()
        assertEquals(UsageView.EMPTY, shelf.view.value)
        assertEquals(UsageView.EMPTY, shelf.current())
        shelf.accept(host, body("host.usage.empty"))
        assertEquals("desktop", shelf.current().host)
        assertEquals(listOf(UsageShelf.FILE), dir.list()!!.toList())
    }

    @Test
    fun `an accept before the saved file has loaded is not overwritten by it, and forget clears both`() = runTest {
        val dir = tempDir()
        shelf(dir, received).also { runCurrent() }.accept(HostInfo("old", "laptop", "0"), body("host.usage"))
        val shelf = shelf(dir, received)
        shelf.accept(host, body("host.usage.empty")) // the load has not run yet
        runCurrent()
        assertEquals("desktop", shelf.view.value.host)
        assertEquals(0, shelf.view.value.total)
        shelf.forget()
        assertEquals(UsageView.EMPTY, shelf.view.value)
        assertEquals(UsageView.EMPTY, shelf.current())
    }

    @Test
    fun `account answers null for null and for an id the host did not send`() = runTest {
        val shelf = shelf(tempDir(), received)
        runCurrent()
        shelf.accept(host, body("host.usage"))
        assertNull(shelf.view.value.account(null))
        assertNull(shelf.view.value.account("nope"))
        assertEquals("spare", shelf.view.value.account("c83f5d1e07a4b692")!!.label)
    }

    @Test
    fun `the client asks for usage and hands each usage message to the shelf`() = runTest {
        val shelf = shelf(tempDir(), received)
        val conn = FakeConnector()
        CallClient(
            connector = conn, endpoint = "ws://test#t", device = LocalDevice(DeviceKind.PHONE, "test"),
            mediaFactory = { FakeMediaPeer() }, scope = backgroundScope, clock = clock(received),
            app = AppInfo("test", "0"), features = listOf(Feature.WORKSPACE, Feature.USAGE), usage = shelf,
        )
        runCurrent()
        assertEquals(ClientMessage.Hello(listOf(1), AppInfo("test", "0"), listOf("workspace", "usage")), conn.sent.first())
        conn.deliver(HostMessage.Welcome(1, host, MediaPlan(MediaKind.WEBRTC, emptyList()), Limits(30_000), Snapshot(emptyList(), emptyList()), listOf("workspace", "usage")))
        conn.deliver(Protocol.decodeHostText(protocol("host.usage"))!!)
        runCurrent()
        assertEquals("desktop", shelf.view.value.host)
        assertEquals(5, shelf.view.value.total)
    }
}
