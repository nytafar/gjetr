package no.nyta.gjetrlive.phone.notify

import java.time.Instant
import no.nyta.gjetrlive.core.Alert3
import no.nyta.gjetrlive.core.AlertRequest
import no.nyta.gjetrlive.core.AlertSummary
import no.nyta.gjetrlive.core.AlertsBody
import no.nyta.gjetrlive.core.RequestKind
import no.nyta.gjetrlive.core.TermAttention
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AlertSetRulesTest {
    private val now = 1_800_000_000_000L
    private fun iso(ms: Long) = Instant.ofEpochMilli(ms).toString()
    private fun set(vararg a: Alert3) = AlertsBody(a.toList(), AlertSummary(0, 0, 0))
    private fun perm(addr: String, req: String, decidable: Boolean = true) =
        Alert3("p:$addr:$req", "permission", iso(now), addr, "box", "claude", addr, "gjetr / 1", request = AlertRequest(req, "permission", "Bash: npm test", decidable), actions = listOf("approve", "deny"))
    private fun question(addr: String, req: String) = Alert3("q:$addr:$req", "question", iso(now), addr, "box", "claude", addr, request = AlertRequest(req, "question", "Which one?"))
    private fun done(addr: String, turn: Int, at: Long = now, last: String? = null) = Alert3("d:$addr:$turn", "done", iso(at), addr, "box", "codex", addr, turnId = "$turn", last = last)
    private fun down(name: String) = Alert3("m:$name", "machine-down", iso(now), machine = name)

    @Test
    fun `what was not handled notifies once, and the first set is news too`() {
        val s = set(perm("a", "r1"), done("b", 3, last = "All tests pass."), down("mac"))
        val step = AlertSetRules.changes(null, s, emptySet(), now)
        assertEquals(listOf("p:a:r1", "d:b:3", "m:mac"), step.handled)
        val agent = step.alerts[0] as Alert.Agent
        assertEquals(AlertKind.PERMISSION, agent.kind)
        assertEquals(RequestKind.PERMISSION, agent.term.request?.kind)
        assertEquals(true, agent.term.request?.decidable)
        val d = step.alerts[1] as Alert.Done
        assertEquals(TermAttention.DONE, d.term.attention)
        assertEquals("All tests pass.", NoteTexts.doneEntry(d.term, emptyList(), null, now).line)
        assertTrue(step.alerts[2] is Alert.MachineDown)
        assertEquals(emptyList<Alert>(), AlertSetRules.changes(s, s, step.handled.toSet(), now).alerts)
        assertEquals("a new link: nothing again", emptyList<Alert>(), AlertSetRules.changes(null, s, step.handled.toSet(), now).alerts)
    }

    @Test
    fun `what went is taken away, except a done that aged out`() {
        val before = set(perm("a", "r1"), done("b", 3), done("c", 1, at = now - AlertSetRules.DONE_KEEP_MS), down("mac"))
        val handled = before.alerts.map { it.id }.toSet()
        val step = AlertSetRules.changes(before, set(), handled, now)
        assertEquals(listOf(Alert.Clear("a"), Alert.ClearDone("b"), Alert.MachineBack("mac")), step.alerts)
    }

    @Test
    fun `another request for the same agent replaces its notification without clearing it`() {
        val before = set(perm("a", "r1"))
        val step = AlertSetRules.changes(before, set(question("a", "r2")), setOf("p:a:r1"), now)
        assertEquals(1, step.alerts.size)
        assertEquals(AlertKind.QUESTION, (step.alerts.single() as Alert.Agent).kind)
    }

    @Test
    fun `a permission that becomes decidable is drawn again, silently`() {
        val step = AlertSetRules.changes(set(perm("a", "r1", decidable = false)), set(perm("a", "r1", decidable = true)), setOf("p:a:r1"), now)
        assertEquals(1, step.alerts.size)
        assertEquals(true, (step.alerts.single() as Alert.Agent).redraw)
        assertTrue(step.handled.isEmpty())
    }

    @Test
    fun `an alert that did not change is not drawn again, even when its time moves`() {
        val later = perm("a", "r1").copy(at = iso(now + 5_000))
        assertEquals(emptyList<Alert>(), AlertSetRules.changes(set(perm("a", "r1")), set(later), setOf("p:a:r1"), now).alerts)
    }

    @Test
    fun `an alert the phone cannot act on is left out`() {
        val bad = Alert3("q:a:x", "question", iso(now), "a", "box", name = "a") // a question without its request
        assertEquals(emptyList<Alert>(), AlertSetRules.changes(null, set(bad), emptySet(), now).alerts)
    }
}
