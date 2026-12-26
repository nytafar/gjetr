package no.nyta.gjetrlive.phone.notify

import no.nyta.gjetrlive.core.Alert3
import no.nyta.gjetrlive.core.AlertMachine
import no.nyta.gjetrlive.core.AlertRequest
import no.nyta.gjetrlive.core.AlertSummary
import no.nyta.gjetrlive.core.LinkState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** What notifies, what is held back, what it says, and the permanent notification (design 07 §3c, F3b). */
class NotifyLogicTest {
    private fun alert(kind: String, addr: String, request: AlertRequest? = null, name: String? = null, parent: String? = null, message: String? = null, last: String? = null) =
        Alert3("$kind:$addr", kind, "", addr, "xl", "codex", name, "gjetr / 1", parent = parent, request = request, message = message, last = last)

    private fun permission(addr: String, request: AlertRequest? = command, name: String? = null, parent: String? = null) = alert("permission", addr, request, name, parent)
    private fun error(addr: String, name: String? = null) = alert("error", addr, name = name, message = "API error 529: overloaded")

    private val command = AlertRequest("r1", "codex-command", "npm test", decidable = true)
    private val question = AlertRequest("r2", "question", "Which period should I reconcile?")
    private val claude = AlertRequest("r3", "permission", "Bash: adb install -r app.apk")

    // ---------- gate ----------

    private val noon = 12 * 60
    private fun gate(
        prefs: NotifyPrefs = NotifyPrefs(),
        bell: Boolean = true,
        muteUntil: Long? = null,
        minute: Int = noon,
        inCall: Boolean = false,
        looking: String? = null,
    ) = GateInput(prefs, bell, muteUntil, now = 1_000, minuteOfDay = minute, inCall = inCall, looking = looking)

    private val needs = permission("a")
    private val done = alert("done", "a")

    @Test
    fun `the bell and a mute stop everything`() {
        assertTrue(AlertGate.allows(needs, gate()))
        assertFalse(AlertGate.allows(needs, gate(bell = false)))
        assertFalse(AlertGate.allows(needs, gate(muteUntil = 2_000)))
        assertTrue(AlertGate.allows(needs, gate(muteUntil = 999))) // run out
    }

    @Test
    fun `each kind is sent as the settings say`() {
        assertFalse(AlertGate.allows(needs, gate(NotifyPrefs(permission = false))))
        assertFalse(AlertGate.allows(alert("question", "a", question), gate(NotifyPrefs(question = false))))
        assertFalse(AlertGate.allows(error("a"), gate(NotifyPrefs(error = false))))
        assertFalse(AlertGate.allows(done, gate(NotifyPrefs(done = false))))
        assertFalse(AlertGate.allows(Alert3("m:vps", "machine-down", "", machine = "vps"), gate(NotifyPrefs(machineDown = false))))
        assertTrue(AlertGate.allows(done, gate()))
    }

    @Test
    fun `workers and the agent on screen are quiet by default`() {
        val worker = permission("w", parent = "a")
        assertFalse(AlertGate.allows(worker, gate()))
        assertTrue(AlertGate.allows(worker, gate(NotifyPrefs(workers = true))))
        assertFalse(AlertGate.allows(needs, gate(looking = "a")))
        assertFalse(AlertGate.allows(done, gate(looking = "a")))
        assertTrue(AlertGate.allows(needs, gate(NotifyPrefs(onScreen = true), looking = "a")))
        assertTrue(AlertGate.allows(needs, gate(looking = "b")))
    }

    @Test
    fun `a call holds back, and quiet hours let needs through when asked`() {
        assertFalse(AlertGate.allows(needs, gate(inCall = true)))
        assertTrue(AlertGate.allows(needs, gate(NotifyPrefs(inCall = false), inCall = true)))
        val quiet = NotifyPrefs(quiet = true)
        assertTrue(AlertGate.allows(needs, gate(quiet, minute = 23 * 60 + 30)))
        assertFalse(AlertGate.allows(done, gate(quiet, minute = 23 * 60 + 30)))
        assertFalse(AlertGate.allows(error("a"), gate(quiet, minute = 3 * 60)))
        assertFalse(AlertGate.allows(needs, gate(quiet.copy(quietNeeds = false), minute = 6 * 60 + 59)))
        assertTrue(AlertGate.allows(done, gate(quiet, minute = 7 * 60)))
    }

    // ---------- texts ----------

    @Test
    fun `a decidable command gets Allow, Deny and Open, the rest only Open`() {
        val n = NoteTexts.agent(permission("a", name = "device proof"), answerFromNotification = true, at = 5)
        assertEquals("device proof needs permission", n.title)
        assertEquals("npm test", n.text)
        assertEquals("xl · gjetr", n.where)
        assertEquals(listOf(NoteAction.ALLOW, NoteAction.DENY, NoteAction.OPEN), n.actions)
        assertEquals("agent:a", n.tag)
        assertEquals(listOf(NoteAction.OPEN), NoteTexts.agent(permission("a"), false, 5).actions)
        // Claude's permission is not decidable from here (the host marks it later).
        assertEquals(listOf(NoteAction.OPEN), NoteTexts.agent(permission("a", claude), true, 5).actions)
    }

    @Test
    fun `titles say who and what, the text is what the agent said`() {
        val q = NoteTexts.agent(alert("question", "a", question, name = "fiken reconciliation"), true, 5)
        assertEquals("fiken reconciliation asks", q.title)
        assertEquals("Which period should I reconcile?", q.text)
        assertEquals(listOf(NoteAction.OPEN), q.actions)
        val e = NoteTexts.agent(error("a", name = "review"), true, 5)
        assertEquals("review stopped", e.title)
        assertEquals("API error 529: overloaded", e.text)
        assertEquals(NoteState.ERROR, e.state)
        assertEquals("Unlock to see what it asks", q.hiddenText)
        assertEquals("a needs you", NoteTexts.agent(permission("a", null), true, 5).title)
        assertEquals("a has a plan for you", NoteTexts.agent(permission("a", AlertRequest("p", "plan", "")), true, 5).title)
    }

    @Test
    fun `the shade puts the newest need first, then errors, then done`() {
        val older = NoteTexts.agent(permission("a"), true, at = 1_000)
        val newer = NoteTexts.agent(alert("question", "b", question), true, at = 2_000)
        val err = NoteTexts.agent(error("c"), true, at = 3_000)
        val d = NoteTexts.done(listOf(NoteTexts.doneEntry(alert("done", "d", last = "ok"), 4_000)))!!
        assertEquals(listOf(newer.sortKey, older.sortKey, err.sortKey, d.sortKey), listOf(d.sortKey, err.sortKey, older.sortKey, newer.sortKey).sorted())
    }

    @Test
    fun `several done are one notification`() {
        fun entry(addr: String, name: String, last: String?, at: Long) = NoteTexts.doneEntry(alert("done", addr, name = name, last = last), at)
        val one = NoteTexts.done(listOf(entry("a", "release alpha.6", "Published v0.3.0-alpha.6.", 1)))!!
        assertEquals("release alpha.6 is done", one.title)
        assertEquals("Published v0.3.0-alpha.6.", one.text)
        assertEquals("a", one.addr)
        val three = listOf(entry("a", "release alpha.6", "again", 4), entry("c", "c", null, 3), entry("b", "tokens: day theme", null, 2))
        val many = NoteTexts.done(three)!!
        assertEquals("release alpha.6, c and 1 more", many.title)
        assertEquals("3 done", many.where)
        assertEquals(listOf("release alpha.6: again", "c", "tokens: day theme"), many.lines)
        assertNull(many.addr)
        assertEquals("release alpha.6 and tokens: day theme", NoteTexts.done(three - three[1])!!.title)
        assertNull(NoteTexts.done(emptyList()))
    }

    // ---------- the permanent notification ----------

    private val machines = listOf(AlertMachine("xl", "local"), AlertMachine("mac", "connected"), AlertMachine("vps", "unreachable"))
    private fun sum(needs: Int = 0, done: Int = 0, working: Int = 0) = AlertSummary(needs, done, working, machines)
    private val busy = sum(4, 2, 1)
    private fun status(
        link: LinkState = LinkState.UP,
        workspace: AlertSummary? = busy,
        bell: Boolean = true,
        muteUntil: Long? = null,
        onCall: Boolean = false,
        lastUp: Long? = 500,
        hasCos: Boolean = true,
    ) = StatusModel.of(StatusInput(link, "xl", workspace, hasCos, onCall, bell, muteUntil, now = 1_000, lastUp = lastUp)) { "14:20" }

    @Test
    fun `connected, the header is one line, opened it counts and names the machines`() {
        val s = status()
        assertEquals(StatusState.CONNECTED, s.state)
        assertEquals("Connected · 4 need you", s.header)
        assertEquals("4 need you · 2 done · 1 working", s.title)
        assertEquals("xl and mac connected · vps unreachable", s.text)
        assertEquals(listOf(StatusAction.MUTE_HOUR, StatusAction.DISCONNECT), s.actions)
        assertTrue(s.call)
        assertFalse(status(hasCos = false).call)
    }

    @Test
    fun `nothing waits`() {
        val s = status(workspace = sum(working = 2))
        assertEquals("Connected", s.header)
        assertEquals("All quiet · 2 working", s.title)
        assertEquals("All quiet", status(workspace = sum()).title)
        assertEquals("1 needs you", status(workspace = sum(needs = 1)).title)
        assertEquals("xl connected", status(workspace = null).text)
    }

    @Test
    fun `the link down, connecting, muted, off and on a call`() {
        val down = status(link = LinkState.CONNECTING)
        assertEquals(StatusState.LINK_DOWN, down.state)
        assertEquals("Reconnecting…", down.header)
        assertEquals("No link to xl", down.title)
        assertEquals("Last heard at 14:20. Trying again.", down.text)
        assertEquals(listOf(StatusAction.RETRY, StatusAction.DISCONNECT), down.actions)
        assertFalse(down.call)
        assertEquals(500L, down.downSince)
        assertEquals(StatusState.CONNECTING, status(link = LinkState.DOWN, lastUp = null).state)
        val muted = status(muteUntil = 5_000)
        assertEquals("Muted until 14:20", muted.header)
        assertEquals("4 need you · 2 done · 1 working", muted.title)
        assertEquals(listOf(StatusAction.UNMUTE, StatusAction.DISCONNECT), muted.actions)
        assertEquals(StatusState.CONNECTED, status(muteUntil = 999).state)
        val off = status(bell = false)
        assertEquals("Notifications off", off.header)
        assertEquals(listOf(StatusAction.TURN_ON, StatusAction.DISCONNECT), off.actions)
        assertEquals(StatusState.CALL, status(onCall = true).state)
        // The link down wins over a mute.
        assertEquals(StatusState.LINK_DOWN, status(link = LinkState.DOWN, muteUntil = 5_000).state)
    }

    @Test
    fun `with usage in the folded row, muted or off still says in the head what waits`() {
        val usage = NoteUsageTest().view
        fun withUsage(bell: Boolean, muteUntil: Long?) =
            StatusModel.of(StatusInput(LinkState.UP, "xl", busy, true, false, bell, muteUntil, now = 1_000, lastUp = 500, usage = usage)) { "14:20" }
        assertEquals("Muted until 14:20 · 4 need you", withUsage(true, 5_000).header)
        assertEquals("Notifications off · 4 need you", withUsage(false, null).header)
        assertEquals("Connected · 4 need you", withUsage(true, null).header)
        assertEquals("Muted until 14:20", status(muteUntil = 5_000).header)
        // The last picture with no link says when it was read.
        val down = StatusModel.of(StatusInput(LinkState.DOWN, "xl", busy, true, false, true, null, now = 1_000, lastUp = 500, usage = usage)) { "14:20" }
        assertEquals("Reconnecting… · read 13:01", down.header)
    }

    @Test
    fun `many machines are counted`() {
        val many = (1..5).map { AlertMachine("m$it", "connected") }
        assertEquals("5 machines connected", StatusModel.machines(AlertSummary(0, 0, 0, many), "xl"))
    }

    // ---------- prefs ----------

    @Test
    fun `the prefs read back as themselves, and the defaults are the gallery's but background`() {
        val d = NotifyPrefs()
        assertFalse(d.workers)
        assertFalse(d.onScreen)
        assertTrue(d.actions)
        assertFalse(d.background)
        val all = NotifyPrefs(permission = false, lock = LockMode.HIDE, background = true, quiet = true)
        assertEquals(all, all.wires().entries.fold(NotifyPrefs()) { acc, (k, v) -> acc.with(k, v)!! })
        assertEquals(NotifyPrefs.NAMES, all.wires().keys)
        assertNull(d.with("lock", "some"))
        assertNull(d.with("done", "yes"))
        assertNull(d.with("nope", "true"))
    }
}
