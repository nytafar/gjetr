// The new interface's theme (design 07, F3a): the palette from tokens.css (GjTokens, generated at build), the
// theme setting (night, day, system) and the text size on top of the system's. The chrome reads LocalGj;
// the screens the new frame still borrows from Classic (terminal, CoS, dialogs) get a Material scheme made
// from the same palette, so nothing in the new frame keeps Material's own colours.
package no.nyta.gjetrlive.phone.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import no.nyta.gjetrlive.phone.UiPrefs

/** The palette that applies; night outside a GjTheme. */
val LocalGj = staticCompositionLocalOf { GjTokens.Night }

@Composable
fun GjTheme(prefs: UiPrefs, content: @Composable () -> Unit) {
    val palette = if (prefs.dark(isSystemInDarkTheme())) GjTokens.Night else GjTokens.Day
    val density = LocalDensity.current
    CompositionLocalProvider(
        LocalGj provides palette,
        // Text size: every sp in the app scales with it, on top of the system's font size.
        LocalDensity provides Density(density.density, density.fontScale * prefs.textScale / 100f),
    ) {
        MaterialTheme(colorScheme = palette.materialScheme()) { content() }
    }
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
