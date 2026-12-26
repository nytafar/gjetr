package no.nyta.gjetrlive.phone.notify

import java.time.Instant
import no.nyta.gjetrlive.core.Alert3
import no.nyta.gjetrlive.core.AlertRequest
import no.nyta.gjetrlive.core.AlertSummary
import no.nyta.gjetrlive.core.AlertsBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** What each alert set of the host's draws, redraws and takes away. */
class AlertNotesTest {
    private val now = 1_800_000_000_000L
    private fun iso(ms: Long) = Instant.ofEpochMilli(ms).toString()
    private fun set(vararg a: Alert3) = AlertsBody(a.toList(), AlertSummary(0, 0, 0))
    private fun perm(addr: String, req: String, decidable: Boolean = true, parent: String? = null) =
        Alert3("p:$addr:$req", "permission", iso(now), addr, "box", "claude", addr, "gjetr / 1", parent = parent, request = AlertRequest(req, "permission", "Bash: npm test", decidable), actions = listOf("approve", "deny"))
    private fun question(addr: String, req: String) = Alert3("q:$addr:$req", "question", iso(now), addr, "box", "claude", addr, request = AlertRequest(req, "question", "Which one?"))
    private fun done(addr: String, turn: Int, at: Long = now, last: String? = null) = Alert3("d:$addr:$turn", "done", iso(at), addr, "box", "codex", addr, turnId = "$turn", last = last)
    private fun down(name: String) = Alert3("m:$name", "machine-down", iso(now), machine = name)

    private val open = GateInput(NotifyPrefs(), bell = true, muteUntil = null, now = now, minuteOfDay = 12 * 60, inCall = false, looking = null)
    private val muted = open.copy(bell = false)

    /** What was drawn, in words, since the last look. */
    private val drawn = mutableListOf<String>()
    private val shown = mutableMapOf<String, Note>()
    private var doneNote: DoneNote? = null
    private var saved = listOf<String>()

    private fun phone(handled: List<String> = saved) = AlertNotes(
        shade = object : Shade {
            override fun isShown(tag: String) = tag in shown
            override fun show(note: Note, silent: Boolean) {
                shown[note.tag] = note
                drawn += "${if (silent) "redraw" else "show"} ${note.tag}"
            }
            override fun cancel(tag: String) {
                shown.remove(tag)
                drawn += "cancel $tag"
            }
            override fun showDone(done: DoneNote?) {
                doneNote = done
                drawn += "done: ${done?.title}"
            }
        },
        clock = { now },
        loadHandled = { handled },
        saveHandled = { saved = it },
        finished = { addr, _ -> drawn += "finished $addr" },
    )

    private fun AlertNotes.draws(set: AlertsBody, gate: GateInput = open): List<String> {
        drawn.clear()
        next(set, gate)
        return drawn.toList()
    }

    @Test
    fun `what was not handled notifies once, and the first set is news too`() {
        val s = set(perm("a", "r1"), done("b", 3, last = "All tests pass."), down("mac"))
        val phone = phone()
        assertEquals(listOf("show agent:a", "finished b", "done: b is done", "show machine:mac"), phone.draws(s))
        assertEquals("All tests pass.", doneNote?.text)
        assertEquals(listOf("p:a:r1", "d:b:3", "m:mac"), saved)
        assertEquals(emptyList<String>(), phone.draws(s))
        assertEquals("a new process: nothing again", emptyList<String>(), phone().draws(s))
    }

    @Test
    fun `what went is taken away, except a done that aged out`() {
        val phone = phone()
        phone.next(set(perm("a", "r1"), done("b", 3), done("c", 1, at = now - AlertNotes.DONE_KEEP_MS), down("mac")), open)
        assertEquals(listOf("cancel agent:a", "done: c is done", "cancel machine:mac"), phone.draws(set()))
    }

    @Test
    fun `what went is taken away also when nothing may be sent`() {
        val phone = phone()
        phone.next(set(perm("a", "r1"), done("b", 3)), open)
        assertEquals(listOf("cancel agent:a", "done: null"), phone.draws(set(), muted))
    }

    @Test
    fun `another request for the same agent replaces its notification without clearing it`() {
        val phone = phone()
        phone.next(set(perm("a", "r1")), open)
        assertEquals(listOf("show agent:a"), phone.draws(set(question("a", "r2"))))
        assertEquals(AlertKind.QUESTION, shown["agent:a"]?.kind)
    }

    @Test
    fun `one that is held back takes the agent's older notification away, and is not sent later`() {
        val phone = phone()
        phone.next(set(perm("a", "r1")), open)
        assertEquals(listOf("cancel agent:a"), phone.draws(set(question("a", "r2")), muted))
        assertEquals(emptyList<String>(), phone.draws(set(question("a", "r2"))))
    }

    @Test
    fun `a finished turn is told of when it is not notified, and is not listed later`() {
        val phone = phone()
        assertEquals(listOf("finished b"), phone.draws(set(done("b", 3)), muted))
        assertEquals(listOf("finished c", "done: c is done"), phone.draws(set(done("b", 3), done("c", 1))))
    }

    @Test
    fun `a permission that becomes decidable is drawn again, silently, while it is still there`() {
        val phone = phone()
        phone.next(set(perm("a", "r1", decidable = false)), open)
        assertEquals(listOf("redraw agent:a"), phone.draws(set(perm("a", "r1", decidable = true)), muted))
        assertEquals(listOf(NoteAction.ALLOW, NoteAction.DENY, NoteAction.OPEN), shown["agent:a"]?.actions)
        shown.clear() // swiped away
        assertEquals(emptyList<String>(), phone.draws(set(perm("a", "r1", decidable = false))))
    }

    @Test
    fun `an alert that did not change is not drawn again, even when its time moves`() {
        val phone = phone()
        phone.next(set(perm("a", "r1")), open)
        assertEquals(emptyList<String>(), phone.draws(set(perm("a", "r1").copy(at = iso(now + 5_000)))))
    }

    @Test
    fun `an alert the phone cannot act on is left out`() {
        val bad = Alert3("q:a:x", "question", iso(now), "a", "box", name = "a") // a question without its request
        assertEquals(emptyList<String>(), phone().draws(set(bad)))
        assertEquals(emptyList<String>(), saved)
    }

    @Test
    fun `a swiped done notification starts over`() {
        val phone = phone()
        phone.next(set(done("a", 1), done("b", 1)), open)
        assertEquals("b and a", doneNote?.title)
        phone.doneDismissed()
        assertEquals(listOf("finished c", "done: c is done"), phone.draws(set(done("a", 1), done("b", 1), done("c", 1))))
        assertEquals("what is not listed changes nothing by going", emptyList<String>(), phone.draws(set(done("c", 1))))
    }

    @Test
    fun `an answer from the notification says what came of it, with Open only`() {
        val phone = phone()
        phone.next(set(done("a", 1), perm("a", "r1")), open)
        val alert = phone.waiting("a")!!
        assertNull(phone.waiting("b"))
        drawn.clear()
        phone.next(set(), open) // the request leaves the set as it is answered
        phone.answered(alert, "Sent: Allow")
        val note = shown["agent:a"]!!
        assertEquals("redraw agent:a", drawn.last())
        assertEquals("a needs permission", note.title)
        assertEquals("Sent: Allow", note.text)
        assertEquals(listOf(NoteAction.OPEN), note.actions)
        assertNull(note.requestId)
    }

    @Test
    fun `the oldest handled ids are let go`() {
        val phone = phone((1..AlertNotes.HANDLED_KEPT).map { "old:$it" })
        phone.next(set(perm("a", "r1")), open)
        assertEquals(AlertNotes.HANDLED_KEPT, saved.size)
        assertEquals("old:2", saved.first())
        assertEquals("p:a:r1", saved.last())
    }
}
