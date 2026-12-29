// The new interface's theme (design 07, F3a; ADR-0016): the palette and the scales that apply (ThemeResolver, from
// the settings, the phone's dark mode, whether it is a tablet, and the host's theme), and the text size on top of
// the system's. The chrome reads LocalGj and LocalGjScale; the terminals LocalGjTheme's `terminal`; the screens the
// new frame still borrows from Classic (terminal, CoS, dialogs) get a Material scheme made from the same palette,
// so nothing in the new frame keeps Material's own colours. A change of any setting recomposes with the new values.
package no.nyta.gjetrlive.phone.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.Density
import no.nyta.gjetrlive.phone.graph

/** The palette that applies; the default theme's night outside a GjTheme. */
val LocalGj = staticCompositionLocalOf { GjTokens.Night }

/** The density, shape and reading size that apply; standard and soft outside a GjTheme. */
val LocalGjScale = staticCompositionLocalOf { GjScale.Standard }

/** Everything resolved: the theme's id and mode for the pages, the terminal's palette. */
val LocalGjTheme = staticCompositionLocalOf { ResolvedTheme.Default }

/** What applies now, from the app's settings, the phone's dark mode, its size and the host's theme. */
@Composable
fun rememberResolvedTheme(): ResolvedTheme {
    val context = LocalContext.current
    val settings = context.graph.settings
    val ui by settings.ui.collectAsState()
    val host by settings.hostTheme.collectAsState()
    val systemDark = isSystemInDarkTheme()
    val tablet = LocalConfiguration.current.smallestScreenWidthDp >= ThemeResolver.TABLET_DP
    return remember(ui, host, systemDark, tablet) { ThemeResolver.resolve(ui, systemDark, tablet, host, EinkProbe.verdict(context).eink) }
}

@Composable
fun GjTheme(theme: ResolvedTheme, textScale: Int, content: @Composable () -> Unit) {
    val density = LocalDensity.current
    val assets = LocalContext.current.assets
    // The font settings (GjTypefaces): the UI font for every Text through Material's type scale, the mono font
    // for the chrome's code and the terminals.
    val fonts = remember(theme.fonts) { GjTypefaces.set(assets, theme.fonts) }
    val typography = remember(fonts.ui) { typographyIn(fonts.ui) }
    CompositionLocalProvider(
        LocalGj provides theme.palette,
        LocalGjScale provides theme.scale,
        LocalGjTheme provides theme,
        LocalGjFonts provides fonts,
        // Text size: every sp in the app scales with it, on top of the system's font size.
        LocalDensity provides Density(density.density, density.fontScale * textScale / 100f),
    ) {
        val s = theme.scale.shape
        val shapes = Shapes(
            extraSmall = RoundedCornerShape(s.radiusXs),
            small = RoundedCornerShape(s.radiusS),
            medium = RoundedCornerShape(s.radiusM),
            large = RoundedCornerShape(s.radiusL),
            extraLarge = RoundedCornerShape(s.radiusXl),
        )
        MaterialTheme(colorScheme = theme.palette.materialScheme(), shapes = shapes, typography = typography) { content() }
    }
}

/**
 * Material's type scale in [family]. Figures are tabular (`tnum`), as the system font's were: Geist, Work Sans and
 * Space Grotesk have proportional figures by default, and a clock or a count would shift as it changes.
 */
fun typographyIn(family: FontFamily): Typography {
    val t = Typography()
    fun TextStyle.inFamily() = copy(fontFamily = family, fontFeatureSettings = "tnum")
    return t.copy(
        displayLarge = t.displayLarge.inFamily(), displayMedium = t.displayMedium.inFamily(), displaySmall = t.displaySmall.inFamily(),
        headlineLarge = t.headlineLarge.inFamily(), headlineMedium = t.headlineMedium.inFamily(), headlineSmall = t.headlineSmall.inFamily(),
        titleLarge = t.titleLarge.inFamily(), titleMedium = t.titleMedium.inFamily(), titleSmall = t.titleSmall.inFamily(),
        bodyLarge = t.bodyLarge.inFamily(), bodyMedium = t.bodyMedium.inFamily(), bodySmall = t.bodySmall.inFamily(),
        labelLarge = t.labelLarge.inFamily(), labelMedium = t.labelMedium.inFamily(), labelSmall = t.labelSmall.inFamily(),
    )
}

/** Material's roles from the palette: the accent is the action colour, surfaces go back to front. */
fun GjPalette.materialScheme(): ColorScheme {
    val base = if (isDark) darkColorScheme() else lightColorScheme()
    return base.copy(
        primary = accent,
        onPrimary = onAccent,
        primaryContainer = surfaceHigh,
        onPrimaryContainer = text,
        secondary = textMuted,
        onSecondary = surface,
        secondaryContainer = surfaceHigh,
        onSecondaryContainer = text,
        tertiary = done,
        onTertiary = onSignal,
        tertiaryContainer = doneSoft,
        onTertiaryContainer = text,
        background = canvas,
        onBackground = text,
        surface = surface,
        onSurface = text,
        surfaceVariant = surfaceRaised,
        onSurfaceVariant = textMuted,
        surfaceContainerLowest = canvas,
        surfaceContainerLow = surface,
        surfaceContainer = surfaceRaised,
        surfaceContainerHigh = surfaceRaised,
        surfaceContainerHighest = surfaceHigh,
        inverseSurface = text,
        inverseOnSurface = surface,
        outline = borderStrong,
        outlineVariant = border,
        error = error,
        onError = onSignal,
        errorContainer = errorSoft,
        onErrorContainer = text,
        scrim = scrim,
    )
}
