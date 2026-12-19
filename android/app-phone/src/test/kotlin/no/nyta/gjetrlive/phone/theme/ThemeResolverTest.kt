package no.nyta.gjetrlive.phone.theme

import androidx.compose.ui.graphics.Color
import no.nyta.gjetrlive.core.HostMessage
import no.nyta.gjetrlive.core.Protocol
import no.nyta.gjetrlive.phone.Appearance
import no.nyta.gjetrlive.phone.DensityPick
import no.nyta.gjetrlive.phone.DisplayPick
import no.nyta.gjetrlive.phone.ReadingPick
import no.nyta.gjetrlive.phone.ShapePick
import no.nyta.gjetrlive.phone.TermColors
import no.nyta.gjetrlive.phone.UiPrefs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** ADR-0016: the settings' choices, resolved against the phone (dark mode, tablet) and the host's theme. */
class ThemeResolverTest {
    private val protocol = File(System.getProperty("gjetr.protocolFixtures") ?: "../../fixtures/protocol")
    private fun hostTheme(): HostMessage.HostTheme = Protocol.decodeHostText(File(protocol, "valid/host.host.theme.json").readText()) as HostMessage.HostTheme

    @Test
    fun `appearance picks the light or the dark theme, and auto follows the phone`() {
        val ui = UiPrefs(lightTheme = "claude", darkTheme = "melange")
        assertEquals("melange", ThemeResolver.resolve(ui.copy(appearance = Appearance.DARK), systemDark = false, tablet = false, host = null).theme)
        assertEquals("claude", ThemeResolver.resolve(ui.copy(appearance = Appearance.LIGHT), systemDark = true, tablet = false, host = null).theme)
        val auto = ui.copy(appearance = Appearance.AUTO)
        assertEquals("claude" to false, ThemeResolver.resolve(auto, false, false, null).let { it.theme to it.dark })
        assertEquals("melange" to true, ThemeResolver.resolve(auto, true, false, null).let { it.theme to it.dark })
    }

    @Test
    fun `the palette is the generated one for theme, mode and OLED`() {
        val r = ThemeResolver.resolve(UiPrefs(appearance = Appearance.DARK, darkTheme = "miasma", oledBlack = true), false, false, null)
        assertTrue(r.oled)
        assertSame(GjThemes.palette("miasma", dark = true, oled = true), r.palette)
        assertEquals(Color.Black, r.palette.canvas)
        // OLED black is a dark mode's: in light it does nothing.
        val light = ThemeResolver.resolve(UiPrefs(appearance = Appearance.LIGHT, oledBlack = true), false, false, null)
        assertFalse(light.oled)
        assertSame(GjTokens.Day, light.palette)
        assertEquals(GjTokens.Night, ThemeResolver.resolve(UiPrefs(), false, false, null).palette)
    }

    @Test
    fun `a theme without the mode, or the host's before it has sent one, falls back to the default theme`() {
        // Kanagawa Lotus is light only and Miasma is dark only.
        assertEquals(GjThemes.DEFAULT, ThemeResolver.resolve(UiPrefs(appearance = Appearance.DARK, darkTheme = "kanagawa-lotus"), false, false, null).theme)
        assertEquals(GjThemes.DEFAULT, ThemeResolver.resolve(UiPrefs(appearance = Appearance.LIGHT, lightTheme = "miasma"), false, false, null).theme)
        assertEquals(GjThemes.DEFAULT, ThemeResolver.resolve(UiPrefs(darkTheme = GjThemes.HOST), false, false, null).theme)
        assertNull(GjThemes.palette("kanagawa-lotus", dark = true))
    }

    @Test
    fun `the host's theme applies for the modes it has`() {
        val host = HostPalettes.from(hostTheme())!!
        assertEquals("Miasma", host.name)
        assertTrue(host.hasDark)
        assertFalse(host.hasLight)
        val dark = ThemeResolver.resolve(UiPrefs(appearance = Appearance.DARK, darkTheme = GjThemes.HOST), false, false, host)
        assertEquals(GjThemes.HOST, dark.theme)
        assertEquals(Color(0xFF222222), dark.palette.surface)
        // OLED black over it is the host's own OLED table.
        val oled = ThemeResolver.resolve(UiPrefs(appearance = Appearance.DARK, darkTheme = GjThemes.HOST, oledBlack = true), false, false, host)
        assertEquals(Color.Black, oled.palette.canvas)
        // It has no light mode: light shows the default theme.
        assertEquals(GjThemes.DEFAULT, ThemeResolver.resolve(UiPrefs(appearance = Appearance.LIGHT, lightTheme = GjThemes.HOST), false, false, host).theme)
        // The same tables as the generated Miasma, which is the same palette read the same way.
        assertEquals(GjThemes.palette("miasma", true), dark.palette)
    }

    @Test
    fun `auto density and shape come from the device, as AXIS_DEFAULTS says`() {
        val phone = ThemeResolver.resolve(UiPrefs(), false, tablet = false, host = null)
        assertEquals("standard" to "soft", phone.density to phone.shape)
        val tablet = ThemeResolver.resolve(UiPrefs(), false, tablet = true, host = null)
        assertEquals("airy" to "round", tablet.density to tablet.shape)
        assertEquals(GjScales.density("airy"), tablet.scale.density)
        assertEquals(12f, tablet.scale.shape.radius.value)
        // A pick wins over the device.
        val set = ThemeResolver.resolve(UiPrefs(densityAxis = DensityPick.COMPACT, shapeAxis = ShapePick.SQUARE), false, tablet = true, host = null)
        assertEquals("compact" to "square", set.density to set.shape)
        assertEquals(46f, set.scale.density.bar.value)
    }

    @Test
    fun `the reading size follows the density until it is set`() {
        assertNull(ThemeResolver.resolve(UiPrefs(), false, false, null).scale.reading)
        val l = ThemeResolver.resolve(UiPrefs(readingSize = ReadingPick.L), false, false, null)
        assertEquals("l", l.reading)
        assertEquals(18f, l.scale.reading!!.prose.value)
    }

    @Test
    fun `the fonts are the settings' choices, apart from the theme, and the default for one that is not offered`() {
        assertEquals(GjFontPick("geist", "ui", "adwaita"), ThemeResolver.resolve(UiPrefs(), false, false, null).fonts)
        val picked = UiPrefs(fontUi = "plex", fontRead = "literata", fontMono = "iosevka")
        assertEquals(GjFontPick("plex", "literata", "iosevka"), ThemeResolver.resolve(picked, true, true, null).fonts)
        // Another theme or mode leaves them as they are.
        assertEquals(GjFontPick("plex", "literata", "iosevka"), ThemeResolver.resolve(picked.copy(appearance = Appearance.LIGHT, lightTheme = "claude"), false, false, null).fonts)
        assertEquals(GjFontPick("geist", "ui", "adwaita"), ThemeResolver.resolve(UiPrefs(fontUi = "iosevka", fontRead = "geist", fontMono = "literata"), false, false, null).fonts)
    }

    @Test
    fun `settings take a font only of its own role, and keep it`() {
        val ui = UiPrefs()
        assertEquals("space", ui.with("fontUi", "space")?.fontUi)
        assertEquals("ui", ui.with("fontRead", "ui")?.fontRead)
        assertEquals("iosevka", ui.with("fontMono", "iosevka")?.fontMono)
        assertNull(ui.with("fontUi", "iosevka"))
        assertNull(ui.with("fontMono", "geist"))
        assertNull(ui.with("fontRead", "plex"))
        val picked = ui.with("fontUi", "work")!!.with("fontRead", "newsreader")!!
        assertEquals(picked, picked.wires().entries.fold(UiPrefs()) { acc, (k, v) -> acc.with(k, v)!! })
        assertTrue(listOf("fontUi", "fontRead", "fontMono").all { it in UiPrefs.NAMES })
    }

    @Test
    fun `a variable face gives each weight its own wght, a static face its one weight`() {
        val geist = GjFonts.font("ui", "geist")!!.faces.first { !it.italic }
        assertEquals(listOf(400, 500, 600, 650, 700), faceWeights(geist))
        assertEquals(listOf(400f, 500f, 600f, 650f, 700f), faceWeights(geist).map { wghtFor(geist, it) })
        val space = GjFonts.font("ui", "space")!!.faces.single()
        assertEquals(300, space.weightMin)
        // Its default instance is 300: without a wght of its own, 400 would draw as Light.
        assertEquals(400f, wghtFor(space, 400))
        val adwaita = GjFonts.font("mono", "adwaita")!!.faces
        assertEquals(listOf(listOf(400), listOf(700)), adwaita.map(::faceWeights))
        assertNull(wghtFor(adwaita[0], 400))
        for (f in GjFonts.all) for (face in f.faces) assertTrue(face.asset, face.asset.startsWith("ui/typefaces/") && face.asset.endsWith(".ttf"))
    }

    @Test
    fun `the terminal follows the theme, or is always the dark or always the light theme that is picked`() {
        val ui = UiPrefs(appearance = Appearance.LIGHT, lightTheme = "claude", darkTheme = "melange")
        assertSame(GjThemes.palette("claude", false), ThemeResolver.resolve(ui, false, false, null).terminal)
        // Always dark while the app is light: the picked dark theme, and OLED black holds for it.
        assertSame(GjThemes.palette("melange", true), ThemeResolver.resolve(ui.copy(termColors = TermColors.DARK), false, false, null).terminal)
        val black = ThemeResolver.resolve(ui.copy(termColors = TermColors.DARK, oledBlack = true), false, false, null)
        assertSame(GjThemes.palette("melange", true, true), black.terminal)
        assertEquals(false, black.oled)
        // Always light while the app is dark and black: the picked light theme. There is no black light mode.
        assertSame(GjThemes.palette("claude", false), ThemeResolver.resolve(ui.copy(appearance = Appearance.DARK, oledBlack = true, termColors = TermColors.LIGHT), false, false, null).terminal)
        // A picked theme without that mode falls back to the default theme's.
        assertSame(GjTokens.Night, ThemeResolver.resolve(ui.copy(darkTheme = "kanagawa-lotus", termColors = TermColors.DARK), false, false, null).terminal)
    }

    @Test
    fun `the host's sheet carries only the roles a palette has, as packages-theme names them`() {
        val css = HostPalettes.from(hostTheme())!!.css
        assertTrue(css.contains(":root[data-theme='omarchy'][data-mode='dark'] {"))
        assertTrue(css.contains(":root[data-theme='omarchy'][data-mode='dark'][data-oled] {"))
        assertTrue(css.contains("\t--gj-surface: #222222;\n"))
        assertTrue(css.contains("\t--gj-ansi-15: "))
        assertTrue(css.contains("\t--gj-elev-2: 0 8px 28px rgba(0, 0, 0, 0.5);\n"))
        assertTrue(css.contains("\t--gj-shadow: "))
        assertFalse(css.contains("moved"))
    }

    @Test
    fun `a table missing a role is not a palette, and a theme with no complete mode is no theme`() {
        val m = hostTheme()
        val broken = m.copy(modes = m.modes.map { it.copy(colors = it.colors - "canvas") })
        assertNull(HostPalettes.from(broken))
        val half = m.copy(modes = listOf(m.modes[0].copy(colors = m.modes[0].colors - "text"), m.modes[1]))
        val p = HostPalettes.from(half)
        assertNotNull(p)
        // The plain dark mode was broken: it is not offered, and the OLED one does not stand in for it.
        assertFalse(p!!.hasDark)
        assertNull(HostPalettes.color("#12345"))
        assertEquals(Color(0x80123456), HostPalettes.color("#12345680"))
    }

    @Test
    fun `settings take a theme only for a mode it has`() {
        assertNull(UiPrefs().with("darkTheme", "kanagawa-lotus"))
        assertEquals("claude", UiPrefs().with("darkTheme", "claude")?.darkTheme)
        assertNull(UiPrefs().with("lightTheme", "miasma"))
        assertNull(UiPrefs().with("lightTheme", "nonsense"))
        assertEquals("melange", UiPrefs().with("lightTheme", "melange")?.lightTheme)
        // The host's theme is taken before it has arrived: the resolver falls back until it has.
        assertEquals(GjThemes.HOST, UiPrefs().with("darkTheme", GjThemes.HOST)?.darkTheme)
        assertEquals(Appearance.AUTO, Appearance.fromLegacy("system"))
        assertEquals(Appearance.DARK, Appearance.fromLegacy("natt"))
        assertEquals(Appearance.LIGHT, Appearance.fromLegacy("dag"))
        assertNull(Appearance.fromLegacy("sepia"))
    }

    @Test
    fun `the display is the device's on auto, and an ink display lays its own auto and drops the washes`() {
        assertTrue(ThemeResolver.einkMaker("ONYX"))
        assertTrue(ThemeResolver.einkMaker("onyx"))
        assertFalse(ThemeResolver.einkMaker("samsung"))
        assertFalse(ThemeResolver.einkMaker(null))
        val ink = ThemeResolver.resolve(UiPrefs(appearance = Appearance.LIGHT), false, tablet = true, host = null, einkDevice = true)
        assertEquals("ink", ink.display)
        assertTrue(ink.still)
        assertEquals(GjScales.INK_DENSITY to GjScales.INK_SHAPE, ink.density to ink.shape)
        assertEquals(Color.Transparent, ink.palette.blockedSoft)
        assertEquals(Color.Transparent, ink.palette.callSoft)
        val screen = ThemeResolver.resolve(UiPrefs(appearance = Appearance.LIGHT, displayAxis = DisplayPick.SCREEN), false, tablet = true, host = null, einkDevice = true)
        assertEquals("screen", screen.display)
        assertEquals(GjScales.TABLET_DENSITY, screen.density)
        val forced = ThemeResolver.resolve(UiPrefs(displayAxis = DisplayPick.INK), true, tablet = false, host = null)
        assertEquals("ink", forced.display)
    }

    @Test
    fun `a phone and a tablet with default settings resolve as before the display axis`() {
        for (tablet in listOf(false, true)) {
            val now = ThemeResolver.resolve(UiPrefs(), true, tablet, null)
            assertEquals("screen", now.display)
            assertEquals(now, ThemeResolver.resolve(UiPrefs(), true, tablet, null, einkDevice = false))
            assertEquals(if (tablet) GjScales.TABLET_DENSITY else GjScales.PHONE_DENSITY, now.density)
            assertEquals(GjThemes.palette(GjThemes.DEFAULT, dark = true), now.palette)
        }
    }

    @Test
    fun `the ink defaults are written once, and only on an ink display`() {
        assertNull(ThemeResolver.inkPreset(UiPrefs(), einkDevice = false, done = false))
        val preset = ThemeResolver.inkPreset(UiPrefs(), einkDevice = true, done = false)!!
        assertEquals(mapOf("appearance" to "light", "lightTheme" to "ink-bare", "fontRead" to "newsreader"), preset)
        val after = preset.entries.fold(UiPrefs()) { acc, (k, v) -> acc.with(k, v)!! }
        assertEquals(Appearance.LIGHT, after.appearance)
        assertEquals("ink-bare", after.lightTheme)
        assertEquals("newsreader", after.fontRead)
        assertNull(ThemeResolver.inkPreset(after, einkDevice = true, done = true))
        assertNull(ThemeResolver.inkPreset(UiPrefs(displayAxis = DisplayPick.SCREEN), einkDevice = true, done = false))
    }
}
