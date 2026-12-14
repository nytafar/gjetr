package no.nyta.gjetrlive.phone.hybrid

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HybridLogicTest {
    private val slop = 10f

    @Test
    fun `a drag inside the slop is not decided yet`() {
        assertEquals(DragOwner.UNDECIDED, dragOwner(dx = 6f, dy = -4f, slop = slop, toward = 1f))
        assertEquals(DragOwner.UNDECIDED, dragOwner(dx = 0f, dy = 0f, slop = slop, toward = -1f))
    }

    @Test
    fun `a sideways drag the frame's way is the frame's`() {
        // The open drawer on the right closes toward +x; the closed one opens toward -x.
        assertEquals(DragOwner.FRAME, dragOwner(dx = 14f, dy = 3f, slop = slop, toward = 1f))
        assertEquals(DragOwner.FRAME, dragOwner(dx = -14f, dy = -3f, slop = slop, toward = -1f))
    }

    @Test
    fun `a sideways drag the other way stays with the page`() {
        // A chip row that scrolls sideways keeps that drag.
        assertEquals(DragOwner.CONTENT, dragOwner(dx = -14f, dy = 0f, slop = slop, toward = 1f))
        assertEquals(DragOwner.CONTENT, dragOwner(dx = 14f, dy = 0f, slop = slop, toward = -1f))
    }

    @Test
    fun `a vertical drag, or a diagonal one, is the page's scroll`() {
        assertEquals(DragOwner.CONTENT, dragOwner(dx = 2f, dy = 14f, slop = slop, toward = 1f))
        assertEquals(DragOwner.CONTENT, dragOwner(dx = 12f, dy = -12f, slop = slop, toward = 1f))
        // Past the slop sideways, but more down than across.
        assertEquals(DragOwner.CONTENT, dragOwner(dx = 11f, dy = 20f, slop = slop, toward = 1f))
    }

    @Test
    fun `a release settles by its fling, else by how far the drawer is in`() {
        val fling = 1000f
        assertTrue(settlesOpen(fraction = 0.6f, velocityTowardOpen = 0f, flingThreshold = fling))
        assertFalse(settlesOpen(fraction = 0.4f, velocityTowardOpen = 0f, flingThreshold = fling))
        assertTrue(settlesOpen(fraction = 0.1f, velocityTowardOpen = 1500f, flingThreshold = fling))
        assertFalse(settlesOpen(fraction = 0.9f, velocityTowardOpen = -1500f, flingThreshold = fling))
        // A slow drag counts as no fling.
        assertTrue(settlesOpen(fraction = 0.7f, velocityTowardOpen = -400f, flingThreshold = fling))
    }

    @Test
    fun `pages load from the app's own origin, in the system's theme`() {
        assertEquals("https://appassets.androidplatform.net/assets/ui/native.html?embed=1&theme=natt&rounds=12", HybridPages.native(dark = true))
        assertEquals("https://appassets.androidplatform.net/assets/ui/agents.html?embed=1&theme=dag&v=A&preset=needs&open=all", HybridPages.agents(dark = false))
        assertEquals("https://appassets.androidplatform.net/assets/ui/native.html?embed=1&live=1&theme=natt&addr=t7", HybridPages.session(dark = true, addr = "t7"))
        assertEquals("https://appassets.androidplatform.net/assets/ui/native.html?embed=1&live=1&theme=dag&addr=a%26b", HybridPages.session(dark = false, addr = "a&b"))
        assertTrue(HybridPages.isOwn("https://appassets.androidplatform.net/assets/ui/app.js"))
        assertFalse(HybridPages.isOwn("https://example.com/design"))
        assertFalse(HybridPages.isOwn("https://appassets.androidplatform.net.evil.example/assets/ui/native.html"))
    }
}
