package no.nyta.gjetrlive.phone

import androidx.compose.ui.graphics.toArgb
import no.nyta.gjetrlive.phone.theme.GjThemes
import no.nyta.gjetrlive.phone.theme.GjTokens
import org.junit.Assert.assertEquals
import org.junit.Test

/** The terminal's colours from a theme, for both engines (ADR-0016). */
class TerminalColorsTest {
    @Test
    fun `the first sixteen are the theme's, the rest xterm's cube and grey ramp`() {
        val c = TerminalColors.of(GjTokens.Night)
        val all = c.palette256
        assertEquals(256, all.size)
        assertEquals(GjTokens.Night.ansi.map { it.toArgb() }, all.take(16))
        // 16 is the cube's black, 231 its white, 232…255 the greys from 8 to 238.
        assertEquals(0xFF000000.toInt(), all[16])
        assertEquals(0xFF00005F.toInt(), all[17])
        assertEquals(0xFFFFFFFF.toInt(), all[231])
        assertEquals(0xFF080808.toInt(), all[232])
        assertEquals(0xFFEEEEEE.toInt(), all[255])
    }

    @Test
    fun `colours are opaque 0xAARRGGBB, and the selection is flattened onto the ground`() {
        val p = GjThemes.palette("default", dark = true, oled = true)!!
        val c = TerminalColors.of(p)
        // OLED's ground is black, which an engine that reads 0 as "unset" must still get as a colour.
        assertEquals(0xFF000000.toInt(), c.background)
        assertEquals(p.termFg.toArgb(), c.foreground)
        assertEquals(0xFF, (c.selection ushr 24) and 0xFF)
        // #5ea9ff at 30 % over black.
        assertEquals(0xFF1C334D.toInt(), TerminalColors.flatten(0x4D5EA9FF, 0xFF000000.toInt()))
    }
}
