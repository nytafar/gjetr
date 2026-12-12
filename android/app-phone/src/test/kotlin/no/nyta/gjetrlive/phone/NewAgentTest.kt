package no.nyta.gjetrlive.phone

import no.nyta.gjetrlive.core.Machine
import no.nyta.gjetrlive.core.MachineState
import no.nyta.gjetrlive.core.Space
import no.nyta.gjetrlive.core.StartAgent
import no.nyta.gjetrlive.core.Term
import no.nyta.gjetrlive.core.TermAttention
import no.nyta.gjetrlive.core.WorkspaceView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class NewAgentTest {
    private val space = Space("s1", "Gjetr", "/home/u/gjetr", emptyList())
    private fun t(addr: String, machine: String, cwd: String) =
        Term(addr = addr, machine = machine, isAgent = true, cwd = cwd, attention = TermAttention.IDLE, turn = 0, pinned = false)

    @Test
    fun `folders are the space folders, then the machine's cwds, once each`() {
        val v = WorkspaceView(
            1,
            listOf(Machine("a", MachineState.CONNECTED), Machine("b", MachineState.CONNECTED)),
            listOf(space),
            listOf(t("t1", "a", "/home/u/x"), t("t2", "b", "/srv/y"), t("t3", "a", "/home/u/gjetr")),
        )
        assertEquals(listOf("/home/u/gjetr", "/home/u/x"), NewAgent.folders(v, "a"))
        assertEquals(listOf("/home/u/gjetr", "/home/u/x", "/srv/y"), NewAgent.folders(v, null))
    }

    @Test
    fun `codex is managed codex, plain codex is a shell that runs codex`() {
        val m = NewAgent.message("r1", "a", "/x", NewAgentKind.CODEX, space, " ")
        assertEquals(StartAgent.CODEX, m.agent)
        assertEquals("s1", m.spaceId)
        assertNull(m.name)
        assertNull(m.prompt)
        val plain = NewAgent.message("r2", "a", "/x", NewAgentKind.CODEX_PLAIN, null, null)
        assertEquals(StartAgent.SHELL, plain.agent)
        assertEquals("codex", plain.prompt)
        assertEquals("Codex", plain.name)
        assertEquals(StartAgent.CLAUDE, NewAgent.message("r3", null, "/x", NewAgentKind.CLAUDE, null, "Ola").agent)
    }
}
