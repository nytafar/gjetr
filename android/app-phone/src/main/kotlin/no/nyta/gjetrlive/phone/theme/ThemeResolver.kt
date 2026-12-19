// What applies now (ADR-0016): the settings' choices (appearance, a light and a dark theme, OLED black, density,
// shape, reading size, the terminal's colours, and the fonts, which are not part of a theme) resolved against what only the phone knows (its dark mode, whether
// it is a tablet) and what the host sent (its theme). The one place `auto` is decided, so Compose, the pages and
// the terminals cannot disagree; the pages get the result (ShellCodec.prefs, HybridPages.session).
package no.nyta.gjetrlive.phone.theme

import android.content.Context
import android.content.res.Configuration
import androidx.compose.runtime.Immutable
import no.nyta.gjetrlive.phone.Appearance
import no.nyta.gjetrlive.phone.DensityPick
import no.nyta.gjetrlive.phone.DisplayPick
import no.nyta.gjetrlive.phone.ReadingPick
import no.nyta.gjetrlive.phone.ShapePick
import no.nyta.gjetrlive.phone.TermColors
import no.nyta.gjetrlive.phone.UiPrefs
import no.nyta.gjetrlive.phone.graph

/** The scales that apply: a density's table, a shape's radii, and the native view's own reading size (null: it follows the density). */
@Immutable
data class GjScale(val density: GjDensity, val shape: GjShape, val reading: GjReading?) {
    companion object {
        val Standard = GjScale(GjScales.density("standard")!!, GjScales.shape("soft")!!, null)
    }
}

/** The choices, resolved. [theme] is the id that applies (the default theme when the chosen one has no such mode). */
@Immutable
data class ResolvedTheme(
    val theme: String,
    val dark: Boolean,
    /** OLED black applies (a dark mode with the switch on). */
    val oled: Boolean,
    /** `compact`, `standard` or `airy`. */
    val density: String,
    /** `square`, `soft` or `round`. */
    val shape: String,
    /** `follow`, `s`, `m` or `l`. */
    val reading: String,
    /** `screen` or `ink` (ADR-0020): an ink display has no washes, shadows or motion. */
    val display: String = "screen",
    val palette: GjPalette,
    /** The terminal's colours: [palette], or the fixed one the setting picks. */
    val terminal: GjPalette,
    val scale: GjScale,
    /** The fonts that apply: ids of [GjFonts], each the settings' choice or its default (not part of the theme). */
    val fonts: GjFontPick = GjFontPick(),
) {
    /** The old theme attribute's value (`natt`, `dag`), for pages that read only that. */
    val legacy: String get() = if (dark) "natt" else "dag"
    val mode: String get() = if (dark) "dark" else "light"

    /** An ink display: nothing moves and nothing casts a shadow (ADR-0020). */
    val still: Boolean get() = display == "ink"

    companion object {
        val Default: ResolvedTheme = ThemeResolver.resolve(UiPrefs(), systemDark = true, tablet = false, host = null)
    }
}

/** The three font settings' ids, as the pages' attributes name them (`data-font-ui` …). */
@Immutable
data class GjFontPick(val ui: String = GjFonts.DEFAULT_UI, val read: String = GjFonts.DEFAULT_READ, val mono: String = GjFonts.DEFAULT_MONO) {
    companion object {
        /** The settings' choices, each one of its role's or else the default. */
        fun of(ui: UiPrefs): GjFontPick = GjFontPick(
            ui = ui.fontUi.takeIf { it in GjFonts.UI } ?: GjFonts.DEFAULT_UI,
            read = ui.fontRead.takeIf { it in GjFonts.READ } ?: GjFonts.DEFAULT_READ,
            mono = ui.fontMono.takeIf { it in GjFonts.MONO } ?: GjFonts.DEFAULT_MONO,
        )
    }
}

object ThemeResolver {
    /** Smallest width at which a device counts as a tablet (AXIS_DEFAULTS' `tablet`). */
    const val TABLET_DP = 600

    fun density(pick: DensityPick, tablet: Boolean, ink: Boolean = false): String = when (pick) {
        DensityPick.AUTO -> if (ink) GjScales.INK_DENSITY else if (tablet) GjScales.TABLET_DENSITY else GjScales.PHONE_DENSITY
        else -> pick.wire
    }

    /** The display `auto` resolves to: ink on a known e-ink device, else screen (packages/theme resolveDisplay). */
    fun display(pick: DisplayPick, einkDevice: Boolean): String = when (pick) {
        DisplayPick.AUTO -> if (einkDevice) "ink" else "screen"
        else -> pick.wire
    }

    /** Whether a device's maker is one whose screens are e-ink (Onyx Boox today). Pure, so it can be tested. */
    fun einkMaker(manufacturer: String?): Boolean = manufacturer.equals("onyx", ignoreCase = true)

    fun einkDevice(): Boolean = einkMaker(android.os.Build.MANUFACTURER)

    /**
     * The ink display's one-time defaults (ADR-0020): the first time the display resolves to ink, the app shows
     * light, Ink · Bare and Newsreader. After that they are the user's settings ([done]: they were written once
     * already); null when there is nothing to do.
     */
    fun inkPreset(ui: UiPrefs, einkDevice: Boolean, done: Boolean): Map<String, String>? =
        if (done || display(ui.displayAxis, einkDevice) != "ink") {
            null
        } else {
            linkedMapOf("appearance" to "light", "lightTheme" to "ink-bare", "fontRead" to "newsreader")
        }

    fun shape(pick: ShapePick, tablet: Boolean, ink: Boolean = false): String = when (pick) {
        ShapePick.AUTO -> if (ink) GjScales.INK_SHAPE else if (tablet) GjScales.TABLET_SHAPE else GjScales.PHONE_SHAPE
        else -> pick.wire
    }

    /** A theme's palette in a mode: one in the repo, or the host's when [id] is its and it has that mode. */
    fun palette(id: String, dark: Boolean, oled: Boolean, host: HostPalettes?): GjPalette? =
        if (id == GjThemes.HOST) host?.palette(dark, oled) else GjThemes.palette(id, dark, oled)

    /**
     * The terminal's palette: what the app shows ([shown]), or always the dark theme or always the light theme
     * the user picked, whatever the app shows. OLED black holds for the dark one, also while the app is light.
     */
    fun terminal(ui: UiPrefs, shown: GjPalette, host: HostPalettes?): GjPalette = when (ui.termColors) {
        TermColors.THEME -> shown
        TermColors.DARK -> palette(ui.darkTheme, dark = true, oled = ui.oledBlack, host = host)
            ?: GjThemes.palette(GjThemes.DEFAULT, dark = true, oled = ui.oledBlack)!!
        TermColors.LIGHT -> palette(ui.lightTheme, dark = false, oled = false, host = host)
            ?: GjThemes.palette(GjThemes.DEFAULT, dark = false)!!
    }

    fun resolve(ui: UiPrefs, systemDark: Boolean, tablet: Boolean, host: HostPalettes?, einkDevice: Boolean = false): ResolvedTheme {
        val dark = ui.dark(systemDark)
        val oled = dark && ui.oledBlack
        val chosen = if (dark) ui.darkTheme else ui.lightTheme
        val found = palette(chosen, dark, oled, host)
        val theme = if (found != null) chosen else GjThemes.DEFAULT
        val display = display(ui.displayAxis, einkDevice)
        val ink = display == "ink"
        val shown = found ?: GjThemes.palette(GjThemes.DEFAULT, dark, oled)!!
        val palette = if (ink) shown.forInk() else shown
        val density = density(ui.densityAxis, tablet, ink)
        val shape = shape(ui.shapeAxis, tablet, ink)
        val reading = ui.readingSize.wire
        return ResolvedTheme(
            theme = theme,
            dark = dark,
            oled = oled,
            density = density,
            shape = shape,
            reading = reading,
            display = display,
            palette = palette,
            terminal = terminal(ui, palette, host),
            scale = GjScale(
                GjScales.density(density) ?: GjScale.Standard.density,
                GjScales.shape(shape) ?: GjScale.Standard.shape,
                if (ui.readingSize == ReadingPick.FOLLOW) null else GjScales.reading(reading),
            ),
            fonts = GjFontPick.of(ui),
        )
    }

    fun systemDark(context: Context): Boolean =
        (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES

    fun tablet(context: Context): Boolean = context.resources.configuration.smallestScreenWidthDp >= TABLET_DP

    /** What applies now, outside Compose (a service, a notification): the app's settings and the device's state. */
    fun now(context: Context): ResolvedTheme {
        val settings = context.graph.settings
        return resolve(settings.ui.value, systemDark(context), tablet(context), settings.hostTheme.value, einkDevice())
    }

    /**
     * The palette for something Android draws on its own surfaces (a notification): those follow the phone's dark
     * mode, not the app's appearance, so it is the theme the reader picked for the phone's mode.
     */
    fun forSystem(context: Context): GjPalette {
        val settings = context.graph.settings
        val ui = settings.ui.value
        val dark = systemDark(context)
        return resolve(ui.copy(appearance = if (dark) Appearance.DARK else Appearance.LIGHT), dark, tablet(context), settings.hostTheme.value, einkDevice()).palette
    }
}
