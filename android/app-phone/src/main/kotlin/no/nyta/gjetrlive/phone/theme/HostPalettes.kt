// The host's own theme (ADR-0016, "current Omarchy theme"): the finished tables the host sends (`host.theme`,
// already checked by the protocol's rules) as the app draws with them: a GjPalette per mode for Compose and the
// terminals, and the same values as CSS custom properties for the pages. Nothing here computes a colour; the
// softs are the sheet's, made by GjPalette.of.
package no.nyta.gjetrlive.phone.theme

import androidx.compose.ui.graphics.Color
import no.nyta.gjetrlive.core.HostMessage
import no.nyta.gjetrlive.core.HostThemeRules
import no.nyta.gjetrlive.core.ThemeMode
import no.nyta.gjetrlive.core.ThemeTable

/** The host's theme, ready: its name, its palettes by mode, and the sheet that gives the pages the same values. */
class HostPalettes private constructor(
    val name: String,
    val light: GjPalette?,
    val dark: GjPalette?,
    private val darkOled: GjPalette?,
    /** `:root[data-theme='omarchy'][data-mode=…]` blocks, one per mode (packages/theme `cssVars`, the same names). */
    val css: String,
) {
    val hasLight: Boolean get() = light != null
    val hasDark: Boolean get() = dark != null

    /** The palette of a mode; OLED black falls back to the plain dark mode when the host sent none. */
    fun palette(dark: Boolean, oled: Boolean): GjPalette? = if (dark) (if (oled) darkOled ?: this.dark else this.dark) else light

    companion object {
        /** A colour the protocol's rules let through (`#rrggbb`, `#rrggbbaa`) as a Compose colour. */
        fun color(hex: String): Color? {
            if (!HostThemeRules.COLOR.matches(hex)) return null
            val rgb = hex.substring(1, 7).toLong(16)
            val alpha = if (hex.length == 9) hex.substring(7, 9).toLong(16) else 0xFF
            return Color((alpha shl 24) or rgb)
        }

        private fun paletteOf(t: ThemeTable): GjPalette? {
            val ansi = t.ansi.map { color(it) ?: return null }
            return GjPalette.of(t.mode == ThemeMode.DARK, t.oled, { role -> t.colors[role]?.let(::color) }, ansi)
        }

        /**
         * The tables as the app uses them; null when no mode is complete (a role missing, a colour that is not
         * one). Only the roles a palette has go into the sheet, so a name from outside never becomes a property.
         */
        fun from(m: HostMessage.HostTheme): HostPalettes? {
            val ok = m.modes.mapNotNull { t -> paletteOf(t)?.let { t to it } }
            if (ok.isEmpty()) return null
            fun find(mode: ThemeMode, oled: Boolean) = ok.firstOrNull { (t, _) -> t.mode == mode && t.oled == oled }?.second
            return HostPalettes(
                name = m.name,
                light = find(ThemeMode.LIGHT, false),
                dark = find(ThemeMode.DARK, false),
                darkOled = find(ThemeMode.DARK, true),
                css = ok.joinToString("\n") { (t, _) -> block(t) },
            )
        }

        /** One mode's block. The selector is the one packages/theme `themeSelector` writes for a theme in the repo. */
        internal fun block(t: ThemeTable): String {
            val mode = if (t.mode == ThemeMode.DARK) "dark" else "light"
            val selector = ":root[data-theme='${GjThemes.HOST}'][data-mode='$mode']${if (t.oled) "[data-oled]" else ""}"
            val vars = buildList {
                add("color-scheme" to mode)
                for (role in GjPalette.ROLES) t.colors[role]?.takeIf { HostThemeRules.COLOR.matches(it) }?.let { add("--gj-$role" to it) }
                t.ansi.forEachIndexed { i, c -> if (HostThemeRules.COLOR.matches(c)) add("--gj-ansi-$i" to c) }
                t.elev.forEachIndexed { i, e -> if (HostThemeRules.SHADOW.matches(e)) add("--gj-elev-${i + 1}" to e) }
                t.elev.getOrNull(1)?.takeIf { HostThemeRules.SHADOW.matches(it) }?.let { add("--gj-shadow" to it) }
            }
            return "$selector {\n" + vars.joinToString("") { (k, v) -> "\t$k: $v;\n" } + "}\n"
        }
    }
}
