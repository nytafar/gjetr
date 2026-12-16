// The three meters (design 10; the gallery's usageKit `meter`). A bar and a ring are classic ProgressBars with our
// own drawables, through AndroidRemoteViews: they fill what they are given, the level's colour is set from code and
// the pace tick is the bar's secondary progress or an image turned by its level. Segments are ten Glance boxes.
// Colours are resources (day and night), so the launcher's own theme picks them.
package no.nyta.gjetrlive.widget

import android.content.Context
import android.os.Build
import android.util.TypedValue
import android.view.View
import android.widget.RemoteViews
import androidx.annotation.ColorRes
import androidx.annotation.RequiresApi
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import androidx.glance.GlanceModifier
import androidx.glance.appwidget.AndroidRemoteViews
import androidx.glance.appwidget.cornerRadius
import androidx.glance.background
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxHeight
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.compose.ui.graphics.Color
import androidx.glance.unit.ColorProvider
import no.nyta.gjetrlive.core.UsageLevel
import no.nyta.gjetrlive.core.WindowView

/**
 * A colour resource as Glance takes it: its day and night values (values/colors.xml and values-night), which the
 * launcher picks between. Glance's own ColorProvider(resId) is internal to it.
 */
fun ink(@ColorRes res: Int): ColorProvider {
    val (day, night) = when (res) {
        R.color.usage_surface -> 0xFFFFFFFF to 0xFF202125
        R.color.usage_ink -> 0xFF1C1C1F to 0xFFE7E7EA
        R.color.usage_muted -> 0xFF595B63 to 0xFFA2A4AD
        R.color.usage_faint -> 0xFF8D8F98 to 0xFF6C6F79
        R.color.usage_track -> 0xFFEAE8E1 to 0xFF2A2C31
        R.color.usage_rule -> 0xFFDDDBD2 to 0xFF2E3036
        R.color.usage_warn -> 0xFFB76A00 to 0xFFF5A623
        R.color.usage_error -> 0xFFC42F28 to 0xFFFF6B63
        else -> error("not a usage colour")
    }
    return androidx.glance.color.ColorProvider(day = Color(day), night = Color(night))
}

/** The colour a meter's spent part has: neutral under 75 %, amber from 75, red from 90; faint for an old figure. */
@ColorRes
fun fillColor(w: WindowView, faint: Boolean): Int = when {
    faint -> R.color.usage_faint
    w.level == UsageLevel.WARN -> R.color.usage_warn
    w.level >= UsageLevel.CRITICAL -> R.color.usage_error
    else -> R.color.usage_muted
}

/** The colour a figure has: the text's own under 75 %, the level's from 75; faint without a figure or when old. */
@ColorRes
fun figureColor(w: WindowView, faint: Boolean): Int = when {
    faint || w.percent == null -> R.color.usage_faint
    w.level == UsageLevel.WARN -> R.color.usage_warn
    w.level >= UsageLevel.CRITICAL -> R.color.usage_error
    else -> R.color.usage_ink
}

@RequiresApi(Build.VERSION_CODES.S)
private fun barViews(context: Context, w: WindowView, faint: Boolean) = RemoteViews(context.packageName, R.layout.usage_bar).apply {
    setProgressBar(R.id.bar, 100, w.percent ?: 0, false)
    setInt(R.id.bar, "setSecondaryProgress", w.pace?.let { (it.at * 100).toInt().coerceIn(1, 100) } ?: 0)
    setColorStateList(R.id.bar, "setProgressTintList", fillColor(w, faint))
    if (faint) setColorStateList(R.id.bar, "setSecondaryProgressTintList", R.color.usage_faint)
}

@RequiresApi(Build.VERSION_CODES.S)
private fun ringViews(context: Context, w: WindowView, faint: Boolean, numSp: Float?) = RemoteViews(context.packageName, R.layout.usage_ring).apply {
    setProgressBar(R.id.ring, 100, w.percent ?: 0, false)
    setColorStateList(R.id.ring, "setProgressTintList", fillColor(w, faint))
    val pace = w.pace
    if (pace == null) setViewVisibility(R.id.tick, View.GONE) else setInt(R.id.tick, "setImageLevel", (pace.at * 10_000).toInt())
    if (faint) setColorStateList(R.id.tick, "setImageTintList", R.color.usage_faint)
    if (numSp == null) {
        setViewVisibility(R.id.num, View.GONE)
    } else {
        setTextViewText(R.id.num, w.percent?.toString() ?: "–")
        setTextViewTextSize(R.id.num, TypedValue.COMPLEX_UNIT_SP, numSp)
        setColorStateList(R.id.num, "setTextColor", figureColor(w, faint))
    }
}

@RequiresApi(Build.VERSION_CODES.S)
private fun dialViews(context: Context, w: WindowView, faint: Boolean) = RemoteViews(context.packageName, R.layout.usage_ring_dial).apply {
    setProgressBar(R.id.ring, 100, w.percent ?: 0, false)
    setColorStateList(R.id.ring, "setProgressTintList", fillColor(w, faint))
}

/** A bar [thick] dp high, as wide as [modifier] makes it. */
@RequiresApi(Build.VERSION_CODES.S)
@Composable
fun Bar(context: Context, w: WindowView, thick: Float, faint: Boolean, modifier: GlanceModifier = GlanceModifier.fillMaxWidth()) {
    AndroidRemoteViews(barViews(context, w, faint), modifier.height(thick.dp))
}

/** A ring [modifier] sizes, its figure inside at [numSp] (none when null). */
@RequiresApi(Build.VERSION_CODES.S)
@Composable
fun Ring(context: Context, w: WindowView, faint: Boolean, numSp: Float?, modifier: GlanceModifier) {
    AndroidRemoteViews(ringViews(context, w, faint, numSp), modifier)
}

/** A small ring before a figure. */
@RequiresApi(Build.VERSION_CODES.S)
@Composable
fun Dial(context: Context, w: WindowView, faint: Boolean, modifier: GlanceModifier) {
    AndroidRemoteViews(dialViews(context, w, faint), modifier)
}

/**
 * Ten segments [thick] dp high, lit up to the percent (floored: only a full window lights all ten), and a mark
 * under the segment even use has reached.
 */
@Composable
fun Pips(w: WindowView, thick: Float, faint: Boolean, modifier: GlanceModifier = GlanceModifier.fillMaxWidth()) {
    val on = w.percent?.let { if (it == 0) 0 else maxOf(1, it / 10) } ?: 0
    val at = w.pace?.let { minOf(9, (it.at * 10).toInt()) } ?: -1
    val lit = ink(fillColor(w, faint))
    val off = ink(R.color.usage_track)
    val mark = ink(if (faint) R.color.usage_faint else R.color.usage_ink)
    Column(modifier) {
        Row(GlanceModifier.fillMaxWidth().height(thick.dp)) {
            for (i in 0 until 10) {
                Box(GlanceModifier.defaultWeight().fillMaxHeight().padding(end = if (i < 9) 2.dp else 0.dp)) {
                    Box(GlanceModifier.fillMaxSize().cornerRadius(1.5.dp).background(if (i < on) lit else off)) {}
                }
            }
        }
        Spacer(GlanceModifier.height(1.dp))
        Row(GlanceModifier.fillMaxWidth().height(2.dp)) {
            if (at >= 0) {
                for (i in 0 until 10) {
                    Box(GlanceModifier.defaultWeight().fillMaxHeight().padding(end = if (i < 9) 2.dp else 0.dp)) {
                        if (i == at) Box(GlanceModifier.fillMaxSize().background(mark)) {}
                    }
                }
            }
        }
    }
}
