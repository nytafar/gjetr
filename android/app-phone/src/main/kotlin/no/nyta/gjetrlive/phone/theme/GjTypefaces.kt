// The font settings' families for Compose and the terminals (packages/theme/src/fonts.ts, GjFonts): the same ttf
// files the pages load, from the app's assets (ui/typefaces/). One FontFamily and one Typeface per family, made
// once: the terminals compare a typeface by instance, and a new one lays their grid out again.
package no.nyta.gjetrlive.phone.theme

import android.annotation.SuppressLint
import android.content.res.AssetManager
import android.graphics.Typeface
import android.os.Build
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import android.graphics.fonts.Font as AndroidFont
import android.graphics.fonts.FontFamily as AndroidFontFamily
import android.graphics.fonts.FontStyle as AndroidFontStyle

/** The fonts that apply, made: the UI font and the mono font for Compose, and the mono font for the terminals. */
@Immutable
data class GjFontSet(val ui: FontFamily, val mono: FontFamily, val terminal: Typeface) {
    companion object {
        /** Outside a GjTheme (a preview, a test): the system's. */
        val System = GjFontSet(FontFamily.Default, FontFamily.Monospace, Typeface.MONOSPACE)
    }
}

val LocalGjFonts = staticCompositionLocalOf { GjFontSet.System }

/** Which weights a face gives: each of [GjFonts.COMPOSE_WEIGHTS] inside a variable face's range, or a static face's one. */
internal fun faceWeights(face: GjFontFace): List<Int> =
    if (face.variable) GjFonts.COMPOSE_WEIGHTS.filter { it in face.weightMin..face.weightMax } else listOf(face.weightMin)

/** The `wght` setting a weight gets on a face: a variable face needs it, or every weight draws as the face's default. */
internal fun wghtFor(face: GjFontFace, weight: Int): Float? = if (face.variable) weight.coerceIn(face.weightMin, face.weightMax).toFloat() else null

object GjTypefaces {
    private val families = HashMap<String, FontFamily>()
    private val typefaces = HashMap<String, Typeface>()

    /** The settings' fonts as [GjFontSet], made from [assets] once per family. */
    @Synchronized
    fun set(assets: AssetManager, pick: GjFontPick): GjFontSet {
        val ui = GjFonts.font("ui", pick.ui) ?: GjFonts.font("ui", GjFonts.DEFAULT_UI)
        val mono = GjFonts.font("mono", pick.mono) ?: GjFonts.font("mono", GjFonts.DEFAULT_MONO)
        return GjFontSet(
            ui = ui?.let { compose(assets, it) } ?: FontFamily.Default,
            mono = mono?.let { compose(assets, it) } ?: FontFamily.Monospace,
            terminal = mono?.let { terminal(assets, it) } ?: Typeface.MONOSPACE,
        )
    }

    /**
     * A family for Compose: a Font per weight the chrome asks for, each a variable face with its own `wght` (Compose
     * reads the variation per Font, so one Font for every weight would draw them all alike), or a static face at its
     * weight. Italic faces at regular and bold only: the chrome sets no italic today.
     */
    private fun compose(assets: AssetManager, info: GjFontInfo): FontFamily = families.getOrPut(info.id) {
        FontFamily(
            info.faces.flatMap { face ->
                val style = if (face.italic) FontStyle.Italic else FontStyle.Normal
                val weights = if (face.italic) faceWeights(face).filter { it == 400 || it == 700 } else faceWeights(face)
                weights.map { w ->
                    val wght = wghtFor(face, w)
                    if (wght == null) Font(face.asset, assets, FontWeight(w), style)
                    else Font(face.asset, assets, FontWeight(w), style, FontVariation.Settings(FontVariation.weight(w)))
                }
            },
        )
    }

    /**
     * A Typeface for the terminals: the family's upright faces at regular and bold, so the engines' bold
     * (`Typeface.create(typeface, BOLD)`) finds the real Bold, with Nerd Fonts' symbols and then the system's monospace
     * behind it for a glyph the font lacks. Falls back to the system's monospace if the assets cannot be read.
     */
    // The gate is obsolete at the default minSdk 30 but not in the Android 9 build (-Pgjetr.minSdk=28).
    @SuppressLint("ObsoleteSdkInt")
    private fun terminal(assets: AssetManager, info: GjFontInfo): Typeface = typefaces.getOrPut(info.id) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return@getOrPut terminalBeforeQ(assets, info)
        runCatching {
            val fonts = info.faces.filter { !it.italic }.flatMap { face ->
                faceWeights(face).filter { it == 400 || it == 700 || !face.variable }.map { w ->
                    AndroidFont.Builder(assets, face.asset)
                        .setWeight(w)
                        .setSlant(AndroidFontStyle.FONT_SLANT_UPRIGHT)
                        .apply { wghtFor(face, w)?.let { setFontVariationSettings("'wght' $it") } }
                        .build()
                }
            }
            val family = AndroidFontFamily.Builder(fonts.first()).apply { fonts.drop(1).forEach { addFont(it) } }.build()
            // The icons terminal programs draw (Nerd Fonts' symbols), behind the font and before the system's.
            val symbols = GjFonts.font("symbols", "nerd-symbols")?.faces?.firstOrNull()?.let { face ->
                runCatching { AndroidFontFamily.Builder(AndroidFont.Builder(assets, face.asset).build()).build() }.getOrNull()
            }
            Typeface.CustomFallbackBuilder(family)
                .apply { symbols?.let { addCustomFallback(it) } }
                .setStyle(AndroidFontStyle(AndroidFontStyle.FONT_WEIGHT_NORMAL, AndroidFontStyle.FONT_SLANT_UPRIGHT))
                .setSystemFallback("monospace")
                .build()
        }.getOrElse { Typeface.MONOSPACE }
    }

    /**
     * Before Android 10 there are no font families to build: the regular upright face alone (its weight set when it is
     * variable), with the system's monospace behind it. The engines' bold is then synthetic, and Nerd Fonts' symbols
     * are left out.
     */
    private fun terminalBeforeQ(assets: AssetManager, info: GjFontInfo): Typeface = runCatching {
        val face = info.faces.first { !it.italic }
        Typeface.Builder(assets, face.asset)
            .setWeight(400)
            .setItalic(false)
            .apply { wghtFor(face, 400)?.let { setFontVariationSettings("'wght' $it") } }
            .setFallback("monospace")
            .build() ?: Typeface.MONOSPACE
    }.getOrElse { Typeface.MONOSPACE }
}
