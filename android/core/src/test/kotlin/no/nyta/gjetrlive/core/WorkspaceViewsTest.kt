package no.nyta.gjetrlive.core

import org.junit.Assert.assertEquals
import org.junit.Test

class WorkspaceViewsTest {
    private fun term(
        addr: String,
        attention: TermAttention = TermAttention.IDLE,
        machine: String = "x1",
        at: String? = null,
        pinned: Boolean = false,
        agent: Boolean = true,
        name: String? = addr,
        cwd: String = "/h",
    ) = Term(addr = addr, machine = machine, name = name, isAgent = agent, cwd = cwd, attention = attention, turn = 1, pinned = pinned, statusAt = at)

    private val cos = LineInfo("cos", LineKind.COS, "Chief of Staff", state = LineState.IDLE, unheard = 3, pinned = true)

    private fun state(vararg terms: Term, spaces: List<Space> = emptyList()) = ClientState(
        lines = listOf(cos),
        workspace = WorkspaceView(1, listOf(Machine("x1", MachineState.LOCAL), Machine("mac", MachineState.CONNECTED)), spaces, terms.toList()),
    )

    @Test
    fun `CoS, then pinned, then blocked, done, working, idle, newest first, no shells`() {
        val rows = AgentList.rows(
            state(
                term("idle-old", at = "2026-12-12T10:00:00Z"),
                term("working", TermAttention.WORKING),
                term("shell", agent = false),
                term("done-old", TermAttention.DONE, at = "2026-12-12T10:00:00Z"),
                term("done-new", TermAttention.DONE, at = "2026-12-12T11:00:00Z"),
                term("pinned-idle", pinned = true),
                term("blocked", TermAttention.BLOCKED),
            ),
        )
        assertEquals(listOf("Chief of Staff", "pinned-idle", "blocked", "done-new", "done-old", "working", "idle-old"), rows.map { it.title })
        assertEquals(1, AgentList.waiting(rows))
    }

    @Test
    fun `without a workspace the session lines stand in`() {
        val s = ClientState(
            lines = listOf(
                LineInfo("hc:a", LineKind.SESSION, "a", state = LineState.IDLE, unheard = 0, activity = LineActivity.WAITING),
                cos,
                LineInfo("hc:b", LineKind.SESSION, "b", state = LineState.OFFLINE, unheard = 0),
            ),
        )
        val rows = AgentList.rows(s)
        assertEquals(listOf("cos", "hc:a", "hc:b"), rows.map { it.lineId })
        assertEquals(listOf(null, TermAttention.BLOCKED, null), rows.map { if (it.isCos) null else it.attention })
    }

    @Test
    fun `display name falls back to title, folder, address`() {
        assertEquals("t", AgentList.displayName(term("a", name = "t")))
        assertEquals("proj", AgentList.displayName(term("a", name = null, cwd = "/home/proj/")))
        assertEquals("a", AgentList.displayName(term("a", name = " ", cwd = "/")))
    }

    @Test
    fun `tree keeps document order, labels unnamed tabs by position, and puts the rest outside by machine and folder`() {
        val spaces = listOf(
            Space("s1", "vault", "/h", listOf(Tab("a", "", listOf("t2", "mac/t1", "gone")), Tab("b", "review", listOf("t1")))),
            Space("s2", "empty", "/e", listOf(Tab("c", "", emptyList()))),
        )
        val view = state(
            term("t1"), term("t2"), term("mac/t1", machine = "mac"),
            term("t9", cwd = "/z"), term("t8", cwd = "/a"), term("mac/t5", machine = "mac", cwd = "/m"),
            spaces = spaces,
        ).workspace!!
        val tree = WorkspaceTrees.build(view)
        assertEquals(listOf("1", "review"), tree.spaces[0].tabs.map { it.label })
        assertEquals(listOf("t2", "mac/t1"), tree.spaces[0].tabs[0].terms.map { it.addr })
        assertEquals(2, tree.spaces.size)
        assertEquals(listOf("x1", "mac"), tree.outside.map { it.machine })
        assertEquals(listOf("/a", "/z"), tree.outside[0].folders.map { it.first })

        val mac = WorkspaceTrees.build(view, machine = "mac")
        assertEquals(listOf("s1"), mac.spaces.map { it.id })
        assertEquals(listOf("1"), mac.spaces[0].tabs.map { it.label })
        assertEquals(listOf("mac/t1"), mac.spaces[0].tabs[0].terms.map { it.addr })
        assertEquals(listOf("mac"), mac.outside.map { it.machine })
    }
}
