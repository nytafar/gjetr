package no.nyta.gjetrlive.phone.hybrid

import no.nyta.gjetrlive.phone.Appearance
import no.nyta.gjetrlive.phone.ReadingPick
import no.nyta.gjetrlive.phone.UiPrefs
import no.nyta.gjetrlive.phone.theme.ThemeResolver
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
    fun `pages load from the app's own origin, in the theme that applies`() {
        val night = ThemeResolver.resolve(UiPrefs(), systemDark = false, tablet = false, host = null)
        assertEquals(
            "https://appassets.androidplatform.net/assets/ui/native.html?embed=1&live=1&theme=default&mode=dark&oled=0&dens=standard&shape=soft&read=follow&display=screen&zen=off&fontUi=geist&fontRead=ui&fontMono=adwaita&addr=t7",
            HybridPages.session(night, addr = "t7"),
        )
        val tablet = ThemeResolver.resolve(UiPrefs(appearance = Appearance.LIGHT, lightTheme = "claude", readingSize = ReadingPick.L, fontUi = "space", fontRead = "newsreader", fontMono = "iosevka"), systemDark = true, tablet = true, host = null)
        assertEquals(
            "https://appassets.androidplatform.net/assets/ui/native.html?embed=1&live=1&theme=claude&mode=light&oled=0&dens=airy&shape=round&read=l&display=screen&zen=off&fontUi=space&fontRead=newsreader&fontMono=iosevka&addr=a%26b",
            HybridPages.session(tablet, addr = "a&b"),
        )
        assertEquals(
            "https://appassets.androidplatform.net/assets/ui/native.html?embed=1&document=1&theme=default&mode=dark&oled=0&dens=standard&shape=soft&read=follow&display=screen&zen=off&fontUi=geist&fontRead=ui&fontMono=adwaita",
            HybridPages.document(night),
        )
        // An e-ink reader's session page is on the ink display too, as its panels are (ADR-0020).
        val ink = ThemeResolver.resolve(UiPrefs(), systemDark = false, tablet = true, host = null, einkDevice = true)
        assertTrue(HybridPages.session(ink, addr = "t7").contains("&display=ink&"))
        // Zen reaches the session page as it reaches the panels, on any display.
        val zen = ThemeResolver.resolve(UiPrefs(zen = no.nyta.gjetrlive.phone.ZenPick.ON), systemDark = false, tablet = false, host = null)
        assertTrue(HybridPages.session(zen, addr = "t7").contains("&display=screen&zen=on&"))
        // Every key a page reads its theme from (fixtures/theme/query.json, theme-attrs.js THEME_QUERY), in its order.
        val dir = java.io.File(System.getProperty("gjetr.themeFixtures") ?: "../../fixtures/theme")
        val keys = Regex("\"([A-Za-z]+)\"").findAll(java.io.File(dir, "query.json").readText()).map { it.groupValues[1] }.toList()
        assertEquals(keys, HybridPages.themeQuery(ink).split("&").map { it.substringBefore("=") })
        assertTrue(HybridPages.isOwn("https://appassets.androidplatform.net/assets/ui/app.js"))
        assertFalse(HybridPages.isOwn("https://example.com/design"))
        assertFalse(HybridPages.isOwn("https://appassets.androidplatform.net.evil.example/assets/ui/native.html"))
    }
}
