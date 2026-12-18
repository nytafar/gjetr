// The terminal's colours from the theme (ADR-0016: the terminal's palette comes from the theme), for both
// engines: the ground, the text, the cursor, the selection and the sixteen, as Android's 0xAARRGGBB ints (what
// Ghostty's GhosttyTheme and termlib's setters take). Ghostty wants all 256 colours: the theme gives the first
// sixteen, and the rest are xterm's own 6×6×6 cube and 24-step grey ramp, the same in every theme.
package no.nyta.gjetrlive.phone

import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.toArgb
import no.nyta.gjetrlive.phone.theme.GjPalette

@Immutable
data class TerminalColors(
    val foreground: Int,
    val background: Int,
    val cursor: Int,
    /** The selection's wash, opaque: the selection over the ground (an engine draws it without alpha). */
    val selection: Int,
    val ansi: List<Int>,
) {
    /** The 256 colours: the theme's sixteen, then xterm's cube and grey ramp. */
    val palette256: List<Int> get() = ansi + XTERM_REST

    companion object {
        /** xterm's cube steps. */
        private val STEPS = intArrayOf(0, 95, 135, 175, 215, 255)

        private fun rgb(r: Int, g: Int, b: Int): Int = (0xFF shl 24) or (r shl 16) or (g shl 8) or b

        /** Colours 16 … 255. */
        val XTERM_REST: List<Int> = buildList {
            for (r in 0 until 6) for (g in 0 until 6) for (b in 0 until 6) add(rgb(STEPS[r], STEPS[g], STEPS[b]))
            for (i in 0 until 24) (8 + 10 * i).let { add(rgb(it, it, it)) }
        }

        /** [over] at its alpha over the opaque [under], as one opaque colour. */
        internal fun flatten(over: Int, under: Int): Int {
            val a = (over ushr 24) and 0xFF
            fun ch(shift: Int): Int {
                val o = (over shr shift) and 0xFF
                val u = (under shr shift) and 0xFF
                return (o * a + u * (255 - a) + 127) / 255
            }
            return rgb(ch(16), ch(8), ch(0))
        }

        fun of(p: GjPalette): TerminalColors {
            val bg = p.termBg.toArgb() or (0xFF shl 24)
            return TerminalColors(
                foreground = p.termFg.toArgb(),
                background = bg,
                cursor = p.termCursor.toArgb(),
                selection = flatten(p.termSelection.toArgb(), bg),
                ansi = p.ansi.map { it.toArgb() },
            )
        }
    }
}
