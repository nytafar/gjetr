package no.nyta.gjetrlive.phone.frame

import no.nyta.gjetrlive.phone.DrawerSide
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The frame's picks while a handle is dragged and a pin is tapped (Docks.kt), on the policy's rules. */
class FrameStateTest {
    private var saved: FramePrefs? = null
    private fun state(prefs: FramePrefs = FramePrefs()) = FrameState(prefs) { saved = it }

    @Test
    fun `a dragged width shows at once and is kept only when let go`() {
        val s = state()
        s.drag(DrawerSide.WORKSPACE, 333f, windowWidth = 1000)
        assertEquals(DrawerSide.WORKSPACE to DragWidth(340, true), s.dragging)
        assertEquals(340, s.prefs.widthWorkspace)
        assertNull(saved)
        s.dragEnd()
        assertNull(s.dragging)
        assertEquals(FramePrefs(widthWorkspace = 340), saved)
    }

    @Test
    fun `a drag never takes the middle's 320`() {
        val s = state()
        // 1000 wide with the agents docked at 340: the workspace can have 340 at most.
        s.drag(DrawerSide.WORKSPACE, 470f, windowWidth = 1000)
        assertEquals(DragWidth(340, false), s.dragging?.second)
    }

    @Test
    fun `the pin keeps what the policy says`() {
        val s = state(FramePrefs(dockAgents = false))
        s.pin(DrawerSide.AGENTS, s.layout(1000))
        assertEquals(FramePrefs(last = DrawerSide.AGENTS), saved)
    }
}
