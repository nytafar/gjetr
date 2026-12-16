package no.nyta.gjetrlive.phone.notify

import no.nyta.gjetrlive.core.LinkState
import no.nyta.gjetrlive.core.Machine
import no.nyta.gjetrlive.core.MachineState
import no.nyta.gjetrlive.core.RequestKind
import no.nyta.gjetrlive.core.Space
import no.nyta.gjetrlive.core.Term
import no.nyta.gjetrlive.core.TermAttention
import no.nyta.gjetrlive.core.TermAttention.BLOCKED
import no.nyta.gjetrlive.core.TermAttention.DONE
import no.nyta.gjetrlive.core.TermAttention.IDLE
import no.nyta.gjetrlive.core.TermAttention.WORKING
import no.nyta.gjetrlive.core.TermRequest
import no.nyta.gjetrlive.core.TermStatus
import no.nyta.gjetrlive.core.WorkspaceView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** What notifies, what is held back, what it says, and the permanent notification (design 07 §3c, F3b). */
class NotifyLogicTest {
    private fun t(
        addr: String,
        a: TermAttention,
        request: TermRequest? = null,
        agent: Boolean = true,
        status: TermStatus? = null,
        parent: String? = null,
        name: String? = null,
    ) = Term(
        addr = addr, machine = "xl", name = name, agent = "codex", isAgent = agent, cwd = "/home/user/code/$addr", attention = a, turn = 1,
        pinned = false, request = request, status = status, parent = parent, spaceId = "sp1",
    )

    private val command = TermRequest("r1", RequestKind.CODEX_COMMAND, "npm test", decidable = true)
    private val question = TermRequest("r2", RequestKind.QUESTION, "Which period should I reconcile?", decidable = false)
    private val claude = TermRequest("r3", RequestKind.PERMISSION, "Bash: adb install -r app.apk", decidable = false)
    private val error = TermStatus("error", msg = "API error 529: overloaded")

    private fun snap(vararg terms: Term, machines: List<Machine> = emptyList()) = AlertRules.Snapshot(terms.toList(), machines)

    // ---------- rules ----------

    @Test
    fun `the first workspace is a baseline`() {
        assertEquals(emptyList<Alert>(), AlertRules.changes(null, snap(t("a", BLOCKED))))
    }

    @Test
    fun `blocked notifies once, as a permission, a question or an error`() {
        val p = t("a", BLOCKED, command)
        assertEquals(listOf(Alert.Agent(p, AlertKind.PERMISSION)), AlertRules.changes(snap(t("a", WORKING)), snap(p)))
        assertEquals(emptyList<Alert>(), AlertRules.changes(snap(p), snap(p)))
        val q = t("a", BLOCKED, question)
        assertEquals(listOf(Alert.Agent(q, AlertKind.QUESTION)), AlertRules.changes(snap(t("a", WORKING)), snap(q)))
        val e = t("a", BLOCKED, status = error)
        assertEquals(listOf(Alert.Agent(e, AlertKind.ERROR)), AlertRules.changes(snap(t("a", WORKING)), snap(e)))
    }

    @Test
    fun `a new request, or a block that becomes an error, replaces the notification`() {
        val q = t("a", BLOCKED, question)
        assertEquals(listOf(Alert.Agent(q, AlertKind.QUESTION)), AlertRules.changes(snap(t("a", BLOCKED, command)), snap(q)))
        val e = t("a", BLOCKED, status = error)
        assertEquals(listOf(Alert.Agent(e, AlertKind.ERROR)), AlertRules.changes(snap(t("a", BLOCKED)), snap(e)))
    }

    @Test
    fun `done notifies after a turn, not after mark unread, and leaving done takes it out`() {
        val d = t("a", DONE)
        assertEquals(listOf(Alert.Done(d)), AlertRules.changes(snap(t("a", WORKING)), snap(d)))
        assertEquals(listOf(Alert.Clear("a"), Alert.Done(d)), AlertRules.changes(snap(t("a", BLOCKED)), snap(d)))
        assertEquals(emptyList<Alert>(), AlertRules.changes(snap(t("a", IDLE)), snap(d)))
        assertEquals(listOf(Alert.ClearDone("a")), AlertRules.changes(snap(d), snap(t("a", IDLE))))
        assertEquals(listOf(Alert.ClearDone("a")), AlertRules.changes(snap(d), snap(t("a", WORKING))))
    }

    @Test
    fun `leaving blocked or going away clears`() {
        assertEquals(listOf(Alert.Clear("a")), AlertRules.changes(snap(t("a", BLOCKED)), snap(t("a", WORKING))))
        assertEquals(listOf(Alert.Clear("a")), AlertRules.changes(snap(t("a", BLOCKED)), snap()))
        assertEquals(listOf(Alert.ClearDone("a")), AlertRules.changes(snap(t("a", DONE)), snap()))
    }

    @Test
    fun `shells never notify`() {
        assertEquals(emptyList<Alert>(), AlertRules.changes(snap(t("s", WORKING, agent = false)), snap(t("s", BLOCKED, agent = false))))
    }

    @Test
    fun `a machine notifies when it becomes unreachable, and goes when it is back`() {
        val up = Machine("vps", MachineState.CONNECTED)
        val down = Machine("vps", MachineState.UNREACHABLE, "ssh: timeout")
        assertEquals(listOf(Alert.MachineDown(down)), AlertRules.changes(snap(machines = listOf(up)), snap(machines = listOf(down))))
        assertEquals(listOf(Alert.MachineBack("vps")), AlertRules.changes(snap(machines = listOf(down)), snap(machines = listOf(up))))
        // A machine that appears unreachable was never reachable here: not news.
        assertEquals(emptyList<Alert>(), AlertRules.changes(snap(), snap(machines = listOf(down))))
    }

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

    private val needs = Alert.Agent(t("a", BLOCKED, command), AlertKind.PERMISSION)
    private val done = Alert.Done(t("a", DONE))

    @Test
    fun `the bell and a mute stop everything but what takes notifications away`() {
        assertTrue(AlertGate.allows(needs, gate()))
        assertFalse(AlertGate.allows(needs, gate(bell = false)))
        assertFalse(AlertGate.allows(needs, gate(muteUntil = 2_000)))
        assertTrue(AlertGate.allows(needs, gate(muteUntil = 999))) // run out
        assertTrue(AlertGate.allows(Alert.Clear("a"), gate(bell = false)))
        assertTrue(AlertGate.allows(Alert.ClearDone("a"), gate(bell = false)))
        assertTrue(AlertGate.allows(Alert.MachineBack("vps"), gate(bell = false)))
    }

    @Test
    fun `each kind is sent as the settings say`() {
        assertFalse(AlertGate.allows(needs, gate(NotifyPrefs(permission = false))))
        assertFalse(AlertGate.allows(Alert.Agent(t("a", BLOCKED, question), AlertKind.QUESTION), gate(NotifyPrefs(question = false))))
        assertFalse(AlertGate.allows(Alert.Agent(t("a", BLOCKED, status = error), AlertKind.ERROR), gate(NotifyPrefs(error = false))))
        assertFalse(AlertGate.allows(done, gate(NotifyPrefs(done = false))))
        assertFalse(AlertGate.allows(Alert.MachineDown(Machine("vps", MachineState.UNREACHABLE)), gate(NotifyPrefs(machineDown = false))))
        assertTrue(AlertGate.allows(done, gate()))
    }

    @Test
    fun `workers and the agent on screen are quiet by default`() {
        val worker = Alert.Agent(t("w", BLOCKED, command, parent = "a"), AlertKind.PERMISSION)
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
        assertFalse(AlertGate.allows(Alert.Agent(t("a", BLOCKED, status = error), AlertKind.ERROR), gate(quiet, minute = 3 * 60)))
        assertFalse(AlertGate.allows(needs, gate(quiet.copy(quietNeeds = false), minute = 6 * 60 + 59)))
        assertTrue(AlertGate.allows(done, gate(quiet, minute = 7 * 60)))
    }

    // ---------- texts ----------

    private val spaces = listOf(Space("sp1", "gjetr-live", "/home/user/code/gjetr-live", emptyList()))

    @Test
    fun `a decidable command gets Allow, Deny and Open, the rest only Open`() {
        val n = NoteTexts.agent(t("a", BLOCKED, command, name = "device proof"), AlertKind.PERMISSION, spaces, answerFromNotification = true, at = 5)
        assertEquals("device proof needs permission", n.title)
        assertEquals("npm test", n.text)
        assertEquals("xl · gjetr-live", n.where)
        assertEquals(listOf(NoteAction.ALLOW, NoteAction.DENY, NoteAction.OPEN), n.actions)
        assertEquals("agent:a", n.tag)
        assertEquals(listOf(NoteAction.OPEN), NoteTexts.agent(t("a", BLOCKED, command), AlertKind.PERMISSION, spaces, false, 5).actions)
        // Claude's permission is not decidable from here (the host marks it later).
        assertEquals(listOf(NoteAction.OPEN), NoteTexts.agent(t("a", BLOCKED, claude), AlertKind.PERMISSION, spaces, true, 5).actions)
    }

    @Test
    fun `titles say who and what, the text is what the agent said`() {
        val q = NoteTexts.agent(t("a", BLOCKED, question, name = "fiken reconciliation"), AlertKind.QUESTION, spaces, true, 5)
        assertEquals("fiken reconciliation asks", q.title)
        assertEquals("Which period should I reconcile?", q.text)
        assertEquals(listOf(NoteAction.OPEN), q.actions)
        val e = NoteTexts.agent(t("a", BLOCKED, status = error, name = "review"), AlertKind.ERROR, spaces, true, 5)
        assertEquals("review stopped", e.title)
        assertEquals("API error 529: overloaded", e.text)
        assertEquals(NoteState.ERROR, e.state)
        assertEquals("Unlock to see what it asks", q.hiddenText)
        assertEquals("a needs you", NoteTexts.title(t("a", BLOCKED), AlertKind.PERMISSION))
        assertEquals("a has a plan for you", NoteTexts.title(t("a", BLOCKED, TermRequest("p", RequestKind.PLAN, "", false)), AlertKind.PERMISSION))
    }

    @Test
    fun `the shade puts the newest need first, then errors, then done`() {
        val older = NoteTexts.agent(t("a", BLOCKED, command), AlertKind.PERMISSION, spaces, true, at = 1_000)
        val newer = NoteTexts.agent(t("b", BLOCKED, question), AlertKind.QUESTION, spaces, true, at = 2_000)
        val err = NoteTexts.agent(t("c", BLOCKED, status = error), AlertKind.ERROR, spaces, true, at = 3_000)
        val d = NoteTexts.done(listOf(NoteTexts.doneEntry(t("d", DONE), spaces, "ok", 4_000)))!!
        assertEquals(listOf(newer.sortKey, older.sortKey, err.sortKey, d.sortKey), listOf(d.sortKey, err.sortKey, older.sortKey, newer.sortKey).sorted())
    }

    @Test
    fun `several done are one notification`() {
        val digest = DoneDigest()
        digest.add(NoteTexts.doneEntry(t("a", DONE, name = "release alpha.6"), spaces, "Published v0.3.0-alpha.6.", 1))
        val one = NoteTexts.done(digest.entries)!!
        assertEquals("release alpha.6 is done", one.title)
        assertEquals("Published v0.3.0-alpha.6.", one.text)
        assertEquals("a", one.addr)
        digest.add(NoteTexts.doneEntry(t("b", DONE, name = "tokens: day theme"), spaces, null, 2))
        digest.add(NoteTexts.doneEntry(t("c", DONE, name = "c"), spaces, null, 3))
        digest.add(NoteTexts.doneEntry(t("a", DONE, name = "release alpha.6"), spaces, "again", 4)) // moves to the front
        val many = NoteTexts.done(digest.entries)!!
        assertEquals("release alpha.6, c and 1 more", many.title)
        assertEquals("3 done", many.where)
        assertEquals(listOf("release alpha.6: again", "c", "tokens: day theme"), many.lines)
        assertNull(many.addr)
        assertTrue(digest.remove("c"))
        assertFalse(digest.remove("c"))
        assertEquals("release alpha.6 and tokens: day theme", NoteTexts.done(digest.entries)!!.title)
        digest.clear()
        assertNull(NoteTexts.done(digest.entries))
    }

    // ---------- the permanent notification ----------

    private val machines = listOf(Machine("xl", MachineState.LOCAL), Machine("mac", MachineState.CONNECTED), Machine("vps", MachineState.UNREACHABLE))
    private fun ws(vararg terms: Term) = WorkspaceView(1, machines, spaces, terms.toList())
    private val busy = ws(
        t("a", BLOCKED), t("b", BLOCKED), t("c", BLOCKED), t("d", BLOCKED, status = error),
        t("e", DONE), t("f", DONE), t("g", WORKING), t("s", BLOCKED, agent = false),
    )
    private fun status(
        link: LinkState = LinkState.UP,
        workspace: WorkspaceView? = busy,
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
        val s = status(workspace = ws(t("g", WORKING), t("h", WORKING), t("i", IDLE)))
        assertEquals("Connected", s.header)
        assertEquals("All quiet · 2 working", s.title)
        assertEquals("All quiet", status(workspace = ws()).title)
        assertEquals("1 needs you", status(workspace = ws(t("a", BLOCKED))).title)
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
        val many = (1..5).map { Machine("m$it", MachineState.CONNECTED) }
        assertEquals("5 machines connected", StatusModel.machines(WorkspaceView(1, many, emptyList(), emptyList()), "xl"))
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
