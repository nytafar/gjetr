package no.nyta.gjetrlive.phone.frame

import no.nyta.gjetrlive.core.AgentRow
import no.nyta.gjetrlive.core.CallPhase
import no.nyta.gjetrlive.core.CallView
import no.nyta.gjetrlive.core.Caption
import no.nyta.gjetrlive.core.LineInfo
import no.nyta.gjetrlive.core.LineKind
import no.nyta.gjetrlive.core.LineState
import no.nyta.gjetrlive.core.Role
import no.nyta.gjetrlive.core.SessionAgent
import no.nyta.gjetrlive.core.Term
import no.nyta.gjetrlive.core.TermAttention
import no.nyta.gjetrlive.core.TermStatus
import no.nyta.gjetrlive.phone.Center
import no.nyta.gjetrlive.phone.DrawerSide
import no.nyta.gjetrlive.phone.BackStep
import no.nyta.gjetrlive.phone.UiPrefs
import no.nyta.gjetrlive.phone.ViewPick
import no.nyta.gjetrlive.phone.agentTab
import no.nyta.gjetrlive.phone.backStep
import no.nyta.gjetrlive.phone.hybrid.DragOwner
import no.nyta.gjetrlive.phone.session.AgentTab
import no.nyta.gjetrlive.phone.shell.ZoneRect
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FrameLogicTest {
    private val call = CallView("c1", "cos", CallPhase.ACTIVE, muted = false)
    private fun caption(role: Role, final: Boolean, line: String = "cos") = Caption(line, role, "text", final)

    @Test
    fun `the strip's word follows the call, then who is talking`() {
        assertEquals(VoiceState.RINGING, voiceState(call.copy(phase = CallPhase.STARTING), emptyList()))
        assertEquals(VoiceState.RINGING, voiceState(call.copy(phase = CallPhase.CONNECTING), emptyList()))
        assertEquals(VoiceState.HOLD, voiceState(call.copy(held = true, muted = true), emptyList()))
        assertEquals(VoiceState.PARKED, voiceState(call.copy(phase = CallPhase.PARKED), emptyList()))
        assertEquals(VoiceState.MUTED, voiceState(call.copy(muted = true), emptyList()))
        assertEquals(VoiceState.SPEAKING, voiceState(call, listOf(caption(Role.ASSISTANT, final = false))))
        assertEquals(VoiceState.LISTENING, voiceState(call, listOf(caption(Role.ASSISTANT, final = true))))
        assertEquals(VoiceState.LISTENING, voiceState(call, listOf(caption(Role.USER, final = false))))
        // Another line's caption says nothing about this call.
        assertEquals(VoiceState.LISTENING, voiceState(call, listOf(caption(Role.ASSISTANT, final = false, line = "hc:t7"))))
    }

    @Test
    fun `the strip leads elsewhere unless the middle is the call's line`() {
        val cos = LineInfo("cos", LineKind.COS, "Chief of Staff", state = LineState.IDLE, unheard = 0)
        val other = cos.copy(id = "hc:t7", kind = LineKind.SESSION)
        assertFalse(voiceElsewhere(call, cos))
        assertTrue(voiceElsewhere(call, other))
        assertTrue(voiceElsewhere(call, null))
    }

    @Test
    fun `the pill counts what waits and what finished, not CoS and not the offline`() {
        fun row(a: TermAttention?, cos: Boolean = false) = AgentRow("k$a$cos", "t", null, null, a, null, false, cos, null, null, null, null)
        assertEquals(
            WaitCounts(2, 1),
            waitCounts(listOf(row(TermAttention.BLOCKED), row(TermAttention.BLOCKED), row(TermAttention.DONE), row(TermAttention.BLOCKED, cos = true), row(null), row(TermAttention.WORKING))),
        )
        assertFalse(WaitCounts(0, 0).any)
    }

    @Test
    fun `an error report reads as an error, not only as blocked`() {
        val t = Term("t1", "oma", isAgent = true, cwd = "/", attention = TermAttention.BLOCKED, turn = 0, pinned = false)
        assertEquals(RowLook.BLOCKED, rowLook(t))
        assertEquals(RowLook.ERROR, rowLook(t.copy(status = TermStatus("error", msg = "529"))))
        assertEquals(RowLook.WORKING, rowLook(t.copy(attention = TermAttention.WORKING)))
    }

    @Test
    fun `a panel leaves a gutter and has a maximum`() {
        assertEquals(364f, panelWidth(412f, 48f, 440f))
        assertEquals(440f, panelWidth(900f, 48f, 440f))
        assertEquals(0f, panelWidth(20f, 48f, 440f))
    }

    @Test
    fun `a sideways drag on the chip row scrolls the chips instead of closing the panel`() {
        // The chips sit at 16,52 (CSS px) on a page drawn from 48,100 at 2.5 px per CSS px.
        val zones = listOf(ZoneRect(16f, 52f, 348f, 44f))
        val onChips = Pair(48f + 100f * 2.5f, 100f + 70f * 2.5f)
        val below = Pair(onChips.first, 100f + 200f * 2.5f)
        // Rightward, toward the right-hand panel's edge: on the chips it is the page's, below them the frame's.
        assertEquals(DragOwner.CONTENT, panelDragOwner(onChips.first, onChips.second, 40f, 2f, 8f, 1f, zones, 48f, 100f, 2.5f))
        assertEquals(DragOwner.FRAME, panelDragOwner(below.first, below.second, 40f, 2f, 8f, 1f, zones, 48f, 100f, 2.5f))
        // No zones reported (the chips fit): the frame decides everywhere.
        assertEquals(DragOwner.FRAME, panelDragOwner(onChips.first, onChips.second, 40f, 2f, 8f, 1f, emptyList(), 48f, 100f, 2.5f))
        assertFalse(inZones(0f, 0f, zones, 0f, 0f, 0f))
    }

    @Test
    fun `an agent opens in its type's view until the reader picks one`() {
        val claude = Term("t1", "oma", agent = "claude-code", isAgent = true, cwd = "/", attention = TermAttention.IDLE, turn = 0, pinned = false, session = SessionAgent.CLAUDE_CODE)
        val codex = claude.copy(agent = "codex", session = SessionAgent.CODEX)
        val prefs = UiPrefs(viewCodex = ViewPick.TERMINAL)
        assertEquals(AgentTab.SESSION, agentTab(claude, null, true, prefs.defaultTab(claude.session)))
        assertEquals(AgentTab.TERMINAL, agentTab(codex, null, true, prefs.defaultTab(codex.session)))
        assertEquals(AgentTab.SESSION, agentTab(codex, AgentTab.SESSION, true, prefs.defaultTab(codex.session)))
        // Without a session on offer it is the terminal whatever the setting.
        assertEquals(AgentTab.TERMINAL, agentTab(claude.copy(session = null), null, true, AgentTab.SESSION))
    }

    @Test
    fun `back from the terminal goes to the native view only when that is where the agent starts`() {
        val c = Center.Terminal("t1", null)
        assertEquals(BackStep.ToSession("t1"), backStep(c, AgentTab.TERMINAL, true, null, emptyList(), null))
        assertEquals(BackStep.Reopen(DrawerSide.AGENTS), backStep(c, AgentTab.TERMINAL, true, DrawerSide.AGENTS, emptyList(), null, defaultTab = AgentTab.TERMINAL))
        assertNull(backStep(c, AgentTab.TERMINAL, true, null, emptyList(), null, defaultTab = AgentTab.TERMINAL))
    }
}
