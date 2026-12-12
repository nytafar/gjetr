package no.nyta.gjetrlive.phone

import no.nyta.gjetrlive.core.RequestKind
import no.nyta.gjetrlive.core.Term
import no.nyta.gjetrlive.core.TermAttention
import no.nyta.gjetrlive.core.TermAttention.BLOCKED
import no.nyta.gjetrlive.core.TermAttention.DONE
import no.nyta.gjetrlive.core.TermAttention.IDLE
import no.nyta.gjetrlive.core.TermAttention.WORKING
import no.nyta.gjetrlive.core.TermRequest
import org.junit.Assert.assertEquals
import org.junit.Test

class AgentAlertRulesTest {
    private fun t(addr: String, a: TermAttention, request: TermRequest? = null, agent: Boolean = true) =
        Term(addr = addr, machine = "m", isAgent = agent, cwd = "/", attention = a, turn = 1, pinned = false, request = request)

    private val yes = TermRequest("r1", RequestKind.CODEX_COMMAND, "npm test", decidable = true)
    private val open = TermRequest("r2", RequestKind.QUESTION, "Hvilken?", decidable = false)

    @Test
    fun `the first workspace is a baseline`() {
        assertEquals(emptyList<AgentAlert>(), AgentAlertRules.changes(null, listOf(t("a", BLOCKED)), null, false))
    }

    @Test
    fun `blocked notifies once, with buttons only when required and decidable`() {
        val b = t("a", BLOCKED, yes)
        assertEquals(listOf(AgentAlert.Waiting(b, decide = false)), AgentAlertRules.changes(listOf(t("a", WORKING)), listOf(b), null, false))
        assertEquals(listOf(AgentAlert.Waiting(b, decide = true)), AgentAlertRules.changes(listOf(t("a", WORKING)), listOf(b), null, true))
        val q = t("a", BLOCKED, open)
        assertEquals(listOf(AgentAlert.Waiting(q, decide = false)), AgentAlertRules.changes(listOf(t("a", WORKING)), listOf(q), null, true))
        assertEquals(emptyList<AgentAlert>(), AgentAlertRules.changes(listOf(b), listOf(b), null, true))
    }

    @Test
    fun `a new request while blocked replaces the notification`() {
        val next = t("a", BLOCKED, open)
        assertEquals(listOf(AgentAlert.Waiting(next, false)), AgentAlertRules.changes(listOf(t("a", BLOCKED, yes)), listOf(next), null, true))
    }

    @Test
    fun `the agent in the middle is muted`() {
        assertEquals(emptyList<AgentAlert>(), AgentAlertRules.changes(listOf(t("a", WORKING)), listOf(t("a", BLOCKED, yes)), "a", true))
        assertEquals(emptyList<AgentAlert>(), AgentAlertRules.changes(listOf(t("a", WORKING)), listOf(t("a", DONE)), "a", true))
    }

    @Test
    fun `done notifies after a turn, not after mark unread`() {
        val d = t("a", DONE)
        assertEquals(listOf(AgentAlert.Done(d)), AgentAlertRules.changes(listOf(t("a", WORKING)), listOf(d), null, false))
        assertEquals(listOf(AgentAlert.Clear("a"), AgentAlert.Done(d)), AgentAlertRules.changes(listOf(t("a", BLOCKED)), listOf(d), null, false))
        assertEquals(emptyList<AgentAlert>(), AgentAlertRules.changes(listOf(t("a", IDLE)), listOf(d), null, false))
    }

    @Test
    fun `leaving blocked or going away clears`() {
        assertEquals(listOf(AgentAlert.Clear("a")), AgentAlertRules.changes(listOf(t("a", BLOCKED)), listOf(t("a", WORKING)), null, false))
        assertEquals(listOf(AgentAlert.Clear("a")), AgentAlertRules.changes(listOf(t("a", BLOCKED)), emptyList(), null, false))
    }

    @Test
    fun `shells never notify`() {
        assertEquals(emptyList<AgentAlert>(), AgentAlertRules.changes(listOf(t("s", WORKING, agent = false)), listOf(t("s", BLOCKED, agent = false)), null, false))
    }

    @Test
    fun `flipping require tap redraws decidable waits`() {
        val b = t("a", BLOCKED, yes)
        val q = t("b", BLOCKED, open)
        assertEquals(listOf(AgentAlert.Waiting(b, true)), AgentAlertRules.onRequireTap(listOf(b, q), null, true))
        assertEquals(listOf(AgentAlert.Waiting(b, false)), AgentAlertRules.onRequireTap(listOf(b, q), null, false))
    }
}
