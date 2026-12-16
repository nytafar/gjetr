package no.nyta.gjetrlive.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WorkspaceStateTest {
    private fun term(addr: String, attention: TermAttention = TermAttention.IDLE, turn: Int = 0) =
        Term(addr = addr, machine = "x1", isAgent = true, cwd = "/", attention = attention, turn = turn, pinned = false)

    private val machines = listOf(Machine("x1", MachineState.LOCAL))
    private val spaces = listOf(Space("s1", "vault", "/h", listOf(Tab("tab1", "", listOf("t1")))))

    private fun full(rev: Int, vararg terms: Term) = HostMessage.Workspace(rev, machines, spaces, terms.toList())

    @Test
    fun `a patch one past ours applies in place, appends new terms and drops removed`() {
        val s = WorkspaceState()
        s.apply(full(1, term("t1"), term("t2"), term("t3")))
        val step = s.apply(HostMessage.WorkspacePatch(2, terms = listOf(term("t4"), term("t2", TermAttention.WORKING)), removed = listOf("t1")))
        assertFalse(step.sync)
        val v = step.view!!
        assertEquals(2, v.rev)
        assertEquals(listOf("t2", "t3", "t4"), v.terms.map { it.addr })
        assertEquals(TermAttention.WORKING, v.term("t2")?.attention)
        assertEquals(spaces, v.spaces)
        assertEquals(machines, v.machines)
    }

    @Test
    fun `spaces and machines in a patch replace the lists`() {
        val s = WorkspaceState()
        s.apply(full(1, term("t1")))
        val gone = listOf(Machine("x1", MachineState.LOCAL), Machine("desktop", MachineState.UNREACHABLE, "timeout"))
        val v = s.apply(HostMessage.WorkspacePatch(2, spaces = emptyList(), machines = gone)).view!!
        assertEquals(emptyList<Space>(), v.spaces)
        assertEquals(gone, v.machines)
        assertEquals(listOf("t1"), v.terms.map { it.addr })
    }

    @Test
    fun `a gap asks for sync once, ignores patches until the full workspace comes`() {
        val s = WorkspaceState()
        s.apply(full(5, term("t1")))
        val gap = s.apply(HostMessage.WorkspacePatch(7, terms = listOf(term("t9"))))
        assertTrue(gap.sync)
        assertEquals(5, gap.view!!.rev)
        // Still waiting: no second sync, nothing applied, even a patch that would fit.
        assertFalse(s.apply(HostMessage.WorkspacePatch(8)).sync)
        assertFalse(s.apply(HostMessage.WorkspacePatch(6, terms = listOf(term("t8")))).sync)
        assertEquals(listOf("t1"), s.view!!.terms.map { it.addr })
        // The full message ends the wait, whatever its rev (a host restart counts from zero).
        s.apply(full(0, term("t2")))
        assertEquals(listOf("t2"), s.apply(HostMessage.WorkspacePatch(1)).view!!.terms.map { it.addr })
    }

    @Test
    fun `an old or repeated patch also asks for sync, as the spec says`() {
        val s = WorkspaceState()
        s.apply(full(5, term("t1")))
        assertTrue(s.apply(HostMessage.WorkspacePatch(5)).sync)
    }

    @Test
    fun `a patch before any workspace asks for sync`() {
        val s = WorkspaceState()
        val step = s.apply(HostMessage.WorkspacePatch(1, terms = listOf(term("t1"))))
        assertTrue(step.sync)
        assertNull(step.view)
    }

    @Test
    fun `after the link drops the next gap may ask again`() {
        val s = WorkspaceState()
        s.apply(full(1))
        assertTrue(s.apply(HostMessage.WorkspacePatch(3)).sync)
        s.linkLost()
        assertTrue(s.apply(HostMessage.WorkspacePatch(4)).sync)
    }
}
