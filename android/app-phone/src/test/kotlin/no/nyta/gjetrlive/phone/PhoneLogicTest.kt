package no.nyta.gjetrlive.phone

import no.nyta.gjetrlive.core.CallPhase
import no.nyta.gjetrlive.core.CallView
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.core.HistoryItem
import no.nyta.gjetrlive.core.HistoryKind
import no.nyta.gjetrlive.core.LineInfo
import no.nyta.gjetrlive.core.LineKind
import no.nyta.gjetrlive.core.LineSort
import no.nyta.gjetrlive.core.LineState
import no.nyta.gjetrlive.core.Subs3
import no.nyta.gjetrlive.core.Term
import no.nyta.gjetrlive.core.TermAttention
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.LocalDate
import java.time.ZoneId

class PhoneLogicTest {
    private fun line(id: String, kind: LineKind = LineKind.SESSION, pinned: Boolean? = null) =
        LineInfo(id, kind, id, state = LineState.IDLE, unheard = 0, pinned = pinned)

    private fun term(addr: String, lineId: String?) =
        Term(addr = addr, machine = "m", isAgent = true, cwd = "/", attention = TermAttention.IDLE, turn = 0, pinned = false, lineId = lineId)

    private fun info(addr: String, live: Boolean, movedTo: String? = null) =
        no.nyta.gjetrlive.core.TermInfo3(addr, live, addr, "m", attention = TermAttention.IDLE, lineId = "hc:t5", movedTo = movedTo)

    @Test
    fun `the middle follows its line to the terminal that carries it now`() {
        val opened = Center.Terminal("t5", "hc:t5")
        // The server is still there: stay.
        assertNull(movedTerminal(opened, info("t5", live = true)))
        // The server ended and the TUI carries the line: go there.
        assertEquals(Center.Terminal("t6", "hc:t5"), movedTerminal(opened, info("t5", live = false, movedTo = "t6")))
        assertEquals(Center.Terminal("t6", "hc:t5"), movedTerminal(Center.Terminal("t5", null), info("t5", live = false, movedTo = "t6")))
        // Ended with no successor, facts of another terminal, or not a terminal: stay.
        assertNull(movedTerminal(opened, info("t5", live = false)))
        assertNull(movedTerminal(opened, info("t9", live = false, movedTo = "t6")))
        assertNull(movedTerminal(Center.Cos("cos"), info("t5", live = false, movedTo = "t6")))
    }

    @Test
    fun `an hc line names its terminal, other lines do not`() {
        assertEquals("t8v", addrOfLine("hc:t8v"))
        assertEquals("mac/t4", addrOfLine("hc:mac/t4"))
        assertNull(addrOfLine("cos"))
        assertNull(addrOfLine("hc:"))
    }

    @Test
    fun `assist calls the pinned cos, then any cos`() {
        assertEquals("cos", assistTarget(listOf(line("s", pinned = true), line("cos", LineKind.COS)))?.id)
        assertEquals("s", assistTarget(listOf(line("s", pinned = true), line("t")))?.id)
        assertNull(assistTarget(listOf(line("t"))))
    }

    @Test
    fun `unheard ids are the unheard results`() {
        val items = listOf(
            HistoryItem("t", HistoryKind.DELEGATION, "x", "d1"),
            HistoryItem("t", HistoryKind.RESULT, "x", "d1", unheard = true),
            HistoryItem("t", HistoryKind.RESULT, "x", "d2", unheard = false),
            HistoryItem("t", HistoryKind.RESULT, "x", "d3", unheard = true),
            HistoryItem("t", HistoryKind.RESULT, "x", null, unheard = true),
        )
        assertEquals(listOf("d1", "d3"), unheardIds(items))
    }

    @Test
    fun `only rows mostly on screen count as read`() {
        // Viewport 0..1000. Row 0 is above it, row 1 is cut in half, row 2 shows a quarter, row 3 is a tall
        // row filling the viewport, row 4 is just below.
        val rows = listOf(
            RowSpan(0, -300, 200),
            RowSpan(1, -100, 200),
            RowSpan(2, 950, 200),
            RowSpan(3, 100, 3000),
            RowSpan(4, 1000, 100),
        )
        assertEquals(setOf(1, 3), readIndices(rows, 0, 1000))
        assertEquals(emptySet<Int>(), readIndices(emptyList(), 0, 1000))
    }

    @Test
    fun `elapsed and times`() {
        assertEquals("0:00", formatElapsed(-5))
        assertEquals("1:05", formatElapsed(65_000))
        assertEquals("1:00:01", formatElapsed(3_601_000))
        val oslo = ZoneId.of("Europe/Oslo")
        assertEquals("14:05", formatAt("2026-12-12T13:05:46.000Z", oslo, LocalDate.of(2026, 12, 12)))
        assertEquals("11.12. 14:05", formatAt("2026-12-11T13:05:46Z", oslo, LocalDate.of(2026, 12, 12)))
        assertEquals("now", formatAt("now", oslo))
    }

    @Test
    fun `session detail and enum fallback`() {
        val l = line("a").copy(where = "vault / vault", machine = "x1", agent = "claude-code")
        assertEquals("vault / vault · x1 · claude-code", sessionDetail(l))
        assertEquals("", sessionDetail(line("b")))
        assertEquals(LineSort.NAME, enumOr("NAME", LineSort.STATE))
        assertEquals(LineSort.STATE, enumOr("nope", LineSort.STATE))
        assertEquals(LineSort.STATE, enumOr(null, LineSort.STATE))
    }

    @Test
    fun `fused CoS switches between native and terminal with separate Messages access`() {
        assertEquals(CosViews(PaneView.SESSION, PaneView.TERMINAL, true), cosViews(native = true, terminal = true, picked = null))
        assertEquals(CosViews(PaneView.TERMINAL, PaneView.SESSION, true), cosViews(native = true, terminal = true, picked = PaneView.TERMINAL))
        assertEquals(CosViews(PaneView.MESSAGES, PaneView.SESSION, false), cosViews(native = true, terminal = true, picked = PaneView.MESSAGES))
    }

    @Test
    fun `CoS retains Messages while a TUI or native view is unavailable`() {
        assertEquals(CosViews(PaneView.SESSION, PaneView.MESSAGES, false), cosViews(native = true, terminal = false, picked = null))
        assertEquals(CosViews(PaneView.MESSAGES, PaneView.SESSION, false), cosViews(native = true, terminal = false, picked = PaneView.TERMINAL))
        assertEquals(CosViews(PaneView.MESSAGES, null, false), cosViews(native = false, terminal = false, picked = PaneView.SESSION))
        assertEquals(CosViews(PaneView.TERMINAL, PaneView.MESSAGES, false), cosViews(native = false, terminal = true, picked = PaneView.TERMINAL))
    }

    @Test
    fun `the host's CoS TUI sequence gives the pane its terminal by address, and the fallback without one`() {
        // apps/host cosWorkspace.test.ts writes this; the pages' shell.test.ts reads it too.
        val bridge = java.io.File(System.getProperty("gjetr.bridgeFixtures") ?: "../../fixtures/bridge")
        val steps = kotlinx.serialization.json.Json.parseToJsonElement(java.io.File(bridge, "shell/app.sub.workspace.cos.json").readText())
            .jsonArray.map { it.jsonObject.getValue("m").jsonObject }
            .map { m -> Subs3.Message(m.getValue("t").jsonPrimitive.content, m["epoch"]?.jsonPrimitive?.content, m["rev"]?.jsonPrimitive?.long, null, m.getValue("body").toString()) }
        val chief = line("cos", LineKind.COS, pinned = true)
        val state = ClientState(lines = listOf(chief, line("hc:t7")))
        var lines = emptyMap<String, String>()
        val seen = steps.map { m ->
            lines = workspaceLines(lines, m)
            val addr = cosTerminalAddr(chief.id, state, lines)
            Triple(addr, cosViews(native = true, terminal = addr != null, picked = PaneView.TERMINAL).shown, addr?.let { Center.Terminal(it, null).cosLine(state, lines) })
        }
        assertEquals(
            listOf(
                Triple(null, PaneView.MESSAGES, null),
                Triple("tui", PaneView.TERMINAL, Center.Cos(chief.id)),
                Triple("tui2", PaneView.TERMINAL, Center.Cos(chief.id)),
                Triple(null, PaneView.MESSAGES, null),
            ),
            seen,
        )
        // A session line is never a CoS terminal, even with a workspace entry on it.
        assertNull(cosTerminalAddr("hc:t7", state, lines))
    }

    @Test
    fun `CoS home line notification and workspace TUI keep the same call target through a replacement`() {
        val chief = line("chief", LineKind.COS, pinned = true)
        val state = ClientState(lines = listOf(chief, line("hc:other")))
        val home = Center.Cos(assistTarget(state.lines)!!.id)
        assertEquals(home, Center.ofLine(chief.id, state))
        val snapshot = Subs3.Message("sub.snap", "workspace", 1, null,
            """{"terms":[{"addr":"srv","lineId":"hc:srv"},{"addr":"tui","lineId":"chief"},{"addr":"other","lineId":"hc:other"}]}""")
        val first = workspaceLines(emptyMap(), snapshot)
        assertEquals(home, Center.Terminal("tui", null).cosLine(state, first))
        assertNull(Center.Terminal("srv", null).cosLine(state, first))
        assertNull(Center.Terminal("other", null).cosLine(state, first))
        val replaced = workspaceLines(first, Subs3.Message("sub.patch", "workspace", 2, null,
            """{"removed":["srv","tui"],"terms":[{"addr":"new-tui","lineId":"chief"}]}"""))
        assertEquals("new-tui", replaced.entries.single { it.value == chief.id }.key)
        assertNull(Center.Terminal("tui", null).cosLine(state, replaced))
        // A notification may still contain the previous address, but names the stable line.
        assertEquals(home, Center.Terminal("tui", chief.id).cosLine(state, replaced))
        assertEquals(chief, focusedLine(home, state))
        val ended = workspaceLines(replaced, Subs3.Message("sub.patch", "workspace", 3, null,
            """{"terms":[{"addr":"new-tui"}]}"""))
        assertEquals(mapOf("other" to "hc:other"), ended)
        assertEquals(emptyMap<String, String>(), workspaceLines(replaced, Subs3.Message("sub.end", null, null, "unsupported", "")))
    }

    @Test
    fun `back from a terminal goes to its native view, the drawer, the previous middle, then home`() {
        val t7 = Center.Terminal("t7", "hc:t7")
        val cos = Center.Cos("cos")
        val t2 = Center.Terminal("t2", null)
        // The agent's Terminal tab goes to its native view first, when it has one.
        assertEquals(BackStep.ToSession("t7"), backStep(t7, AgentTab.TERMINAL, sessionOffered = true, DrawerSide.AGENTS, listOf(cos), cos))
        // On the native view (or without one): the drawer it was picked from.
        assertEquals(BackStep.Reopen(DrawerSide.AGENTS), backStep(t7, AgentTab.SESSION, true, DrawerSide.AGENTS, listOf(cos), cos))
        assertEquals(BackStep.Reopen(DrawerSide.WORKSPACE), backStep(t7, AgentTab.TERMINAL, sessionOffered = false, DrawerSide.WORKSPACE, emptyList(), cos))
        // Then the previous middle.
        assertEquals(BackStep.To(t2), backStep(t7, AgentTab.SESSION, true, null, listOf(cos, t2), cos))
        // A terminal with nothing before it goes home; home with nothing before it leaves it to the system.
        assertEquals(BackStep.To(cos), backStep(t7, AgentTab.TERMINAL, false, null, emptyList(), cos))
        assertNull(backStep(cos, null, false, null, emptyList(), cos))
        assertNull(backStep(t7, AgentTab.TERMINAL, false, null, emptyList(), null))
    }

    @Test
    fun `history keeps the middles before, not twice in a row, at most max`() {
        assertEquals(listOf("a"), pushHistory(emptyList(), "a"))
        assertEquals(listOf("a"), pushHistory(listOf("a"), "a"))
        assertEquals(listOf("a", "b", "a"), pushHistory(listOf("a", "b"), "a"))
        assertEquals(listOf("c", "d"), pushHistory(listOf("b", "c"), "d", max = 2))
    }

    @Test
    fun `edge swipes start in the zones and open inward past the threshold`() {
        assertEquals(DrawerSide.WORKSPACE, edgeSideAt(10f, 1000f, 100f))
        assertEquals(DrawerSide.AGENTS, edgeSideAt(950f, 1000f, 100f))
        assertNull(edgeSideAt(500f, 1000f, 100f))
        assertEquals(true, edgeSwipeOpens(120f, DrawerSide.WORKSPACE, 100f))
        assertEquals(false, edgeSwipeOpens(-120f, DrawerSide.WORKSPACE, 100f))
        assertEquals(true, edgeSwipeOpens(-120f, DrawerSide.AGENTS, 100f))
        assertEquals(false, edgeSwipeOpens(60f, DrawerSide.AGENTS, 100f))
    }

    @Test
    fun `a drag after a long press is not a panel swipe, so it can select text`() {
        assertEquals(false, restedTooLongToSwipe(60))
        assertEquals(false, restedTooLongToSwipe(SWIPE_REST_MS))
        assertEquals(true, restedTooLongToSwipe(SWIPE_REST_MS + 1))
        assertEquals(true, restedTooLongToSwipe(500))
    }

    @Test
    fun `a terminal in the middle can be called on its line, not during a call`() {
        val t7 = line("hc:t7")
        val state = ClientState(lines = listOf(line("cos", LineKind.COS), t7))
        assertEquals(t7, terminalCallTarget(Center.Terminal("t7", "hc:t7"), state))
        assertNull(terminalCallTarget(Center.Terminal("t9", null), state))
        assertNull(terminalCallTarget(Center.Cos("cos"), state))
        assertNull(terminalCallTarget(Center.Terminal("t7", "hc:t7"), state.copy(call = CallView("c1", "cos", CallPhase.ACTIVE, muted = false))))
    }

    @Test fun `a drag from the middle opens the panel it moves toward`() {
        assertEquals(DrawerSide.WORKSPACE, swipeSide(30f))
        assertEquals(DrawerSide.AGENTS, swipeSide(-30f))
    }

    @Test fun `only a tab with more than one terminal gets a heading`() {
        assertEquals(false, tabHeading(1))
        assertEquals(true, tabHeading(2))
    }

    @Test fun `a terminal without a line takes the one term info names, for its own terminal only`() {
        val t = Center.Terminal("t9", null)
        val named = no.nyta.gjetrlive.core.TermInfo3("t9", true, "t9", "m", attention = TermAttention.IDLE, lineId = "hc:t8")
        assertEquals(Center.Terminal("t9", "hc:t8"), withInfoLine(t, named))
        assertEquals(t, withInfoLine(t, named.copy(addr = "t1")))
        assertEquals(Center.Terminal("t9", "own"), withInfoLine(Center.Terminal("t9", "own"), named))
        assertEquals(t, withInfoLine(t, null))
    }
}
