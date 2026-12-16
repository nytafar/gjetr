// The widget's picture (design 10): the five layouts of the gallery's usageLayouts.js in Glance, drawn from a
// UsageView and a Fit (UsageFit.kt says which layout, density, detail and accounts). Text is one line cut at its
// end; a Row or Column holds at most ten children, so each account is its own Column.
package no.nyta.gjetrlive.widget

import android.content.Context
import android.os.Build
import androidx.annotation.ColorRes
import androidx.annotation.DrawableRes
import androidx.annotation.RequiresApi
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.ColorFilter
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.ColumnScope
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxHeight
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextAlign
import androidx.glance.text.TextStyle
import no.nyta.gjetrlive.core.AccountView
import no.nyta.gjetrlive.core.UsageAge
import no.nyta.gjetrlive.core.UsageView
import no.nyta.gjetrlive.core.WindowView

/** What every piece of the picture needs: the fit, its sizes, the font scale and whether the picture is old. */
@RequiresApi(Build.VERSION_CODES.S)
class Draw(val context: Context, val fit: Fit, val scale: Float, val old: Boolean) {
    val t = fit.tokens
    val c = fit.cells
    val detail = fit.detail
    val meter = fit.meter

    fun faint(w: WindowView) = old || w.stale
}

// Small pieces -----------------------------------------------------------------------------------------------------

@Composable
private fun T(
    text: String, size: Float, @ColorRes color: Int = R.color.usage_ink, weight: FontWeight? = null,
    modifier: GlanceModifier = GlanceModifier, align: TextAlign? = null,
) {
    Text(
        text, modifier,
        style = TextStyle(color = ink(color), fontSize = size.sp, fontWeight = weight, textAlign = align),
        maxLines = 1,
    )
}

@Composable
private fun Icon(@DrawableRes res: Int, size: Float, @ColorRes color: Int) {
    Image(ImageProvider(res), contentDescription = null, modifier = GlanceModifier.size(size.dp), colorFilter = ColorFilter.tint(ink(color)))
}

@RequiresApi(Build.VERSION_CODES.S)
@Composable
private fun Mark(d: Draw, a: AccountView, size: Float = d.t.mark) {
    Icon(if (a.provider == "codex") R.drawable.usage_mark_codex else R.drawable.usage_mark_claude, size, if (d.old) R.color.usage_muted else R.color.usage_ink)
}

@Composable
private fun Gap(w: Float) = Spacer(GlanceModifier.width(w.dp))

@Composable
private fun VGap(h: Float) = Spacer(GlanceModifier.height(h.dp))

/** A figure with its smaller %, the two lined up at the bottom. */
@RequiresApi(Build.VERSION_CODES.S)
@Composable
private fun Num(d: Draw, w: WindowView, size: Float, modifier: GlanceModifier = GlanceModifier, weight: FontWeight = FontWeight.Bold) {
    val color = figureColor(w, d.faint(w))
    Row(modifier, verticalAlignment = Alignment.Bottom) {
        T(w.percent?.toString() ?: "–", size, color, weight)
        if (w.percent != null) T("%", size * 0.7f, color, FontWeight.Medium, GlanceModifier.padding(start = 1.dp, bottom = (size * 0.08f).dp))
    }
}

/** The window's meter as the widget's meter says; [thick] for a bar or segments. A ring here is [ring] dp. */
@RequiresApi(Build.VERSION_CODES.S)
@Composable
private fun Meter(d: Draw, w: WindowView, thick: Float = d.t.bar, ring: Float = d.t.ringRow, modifier: GlanceModifier = GlanceModifier.fillMaxWidth(), numInRing: Boolean = true) {
    when (d.meter) {
        Meter.BAR -> Bar(d.context, w, thick, d.faint(w), modifier)
        Meter.PIPS -> Pips(w, thick, d.faint(w), modifier)
        Meter.RING -> Ring(d.context, w, d.faint(w), if (numInRing) maxOf(ring * 0.3f, 9f) / d.scale else null, GlanceModifier.size(ring.dp))
    }
}

private fun noteColor(level: no.nyta.gjetrlive.core.UsageLevel, old: Boolean) = when {
    old -> R.color.usage_faint
    level == no.nyta.gjetrlive.core.UsageLevel.WARN -> R.color.usage_warn
    level >= no.nyta.gjetrlive.core.UsageLevel.CRITICAL -> R.color.usage_error
    else -> R.color.usage_muted
}

/** The line under an account: a model's own windows and the notes, cut where the line ends. */
@RequiresApi(Build.VERSION_CODES.S)
@Composable
private fun ExtraLine(d: Draw, items: List<Extra>, modifier: GlanceModifier = GlanceModifier) {
    if (items.isEmpty()) return
    VGap(d.t.lineGap)
    Row(modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        items.take(5).forEachIndexed { i, e ->
            if (i > 0) Gap(d.t.colGap)
            when (e) {
                is Extra.Chip -> Row(verticalAlignment = Alignment.CenterVertically) {
                    val w = e.window
                    T(w.code, d.t.meta, R.color.usage_muted)
                    Gap(4f)
                    T(w.percent?.let { "$it%" } ?: "–", d.t.meta, figureColor(w, d.faint(w)), FontWeight.Medium)
                    val r = if (e.withReset) resetText(w, d.detail, short = true) else null
                    if (r != null) {
                        Gap(4f)
                        T(r, d.t.meta, R.color.usage_muted)
                    }
                }
                is Extra.Note -> T(e.note.text, d.t.meta, noteColor(e.note.level, d.old))
            }
        }
    }
}

/** An account in the extra lines of columns: one item per line. */
@RequiresApi(Build.VERSION_CODES.S)
@Composable
private fun ExtraLines(d: Draw, items: List<Extra>) {
    for (e in items.take(2)) ExtraLine(d, listOf(e))
}

// The frame --------------------------------------------------------------------------------------------------------

/** The whole widget: the head (not one row high), then the layout. */
@RequiresApi(Build.VERSION_CODES.S)
@Composable
fun ColumnScope.UsageBody(d: Draw, view: UsageView) {
    val t = d.t
    if (d.c.rows > 1) {
        Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Icon(R.drawable.usage_gauge, t.meta * d.scale, R.color.usage_muted)
            Gap(5f)
            T("Usage", t.meta, R.color.usage_muted, FontWeight.Medium)
            val cut = d.fit.accounts.size < d.fit.of
            if (cut) {
                Gap(5f)
                T(if (d.c.narrow) "${d.fit.accounts.size}/${d.fit.of}" else "${d.fit.accounts.size} of ${d.fit.of}", t.meta, R.color.usage_muted)
            }
            Spacer(GlanceModifier.defaultWeight())
            val read = view.readAt
            if (d.old) {
                Icon(R.drawable.usage_wifi_off, t.meta * d.scale, R.color.usage_warn)
                Gap(4f)
                T(if (d.c.narrow) read ?: "no link" else listOfNotNull(read?.let { "read $it" }, "no link" + (view.host?.let { " to $it" } ?: "")).joinToString(" · "), t.meta, R.color.usage_warn)
            } else if (read != null) {
                // Narrow, with "2/3" beside the name, the time alone.
                T(if (d.c.narrow && cut) read else "read $read", t.meta, R.color.usage_muted)
            }
        }
        VGap(t.headGap)
    }
    if (d.fit.accounts.isEmpty()) {
        Column(GlanceModifier.fillMaxWidth().defaultWeight(), verticalAlignment = Alignment.CenterVertically) {
            T(if (view.age == UsageAge.NONE) "No usage read yet" else "No account to show", t.name, R.color.usage_muted)
        }
        return
    }
    Column(GlanceModifier.fillMaxWidth().defaultWeight(), verticalAlignment = Alignment.CenterVertically) {
        when (d.fit.layout) {
            WidgetLayout.MINIMAL -> Minimal(d)
            WidgetLayout.SIDE -> Shared(d) { Side(d, it, first = it === d.fit.accounts.first()) }
            WidgetLayout.STACKED -> Shared(d) { Stacked(d, it) }
            WidgetLayout.TIGHTEST -> Shared(d) { Tightest(d, it, first = it === d.fit.accounts.first()) }
            WidgetLayout.COLUMNS -> Columns(d)
            WidgetLayout.AUTO -> {}
        }
    }
}

/** Accounts under each other, sharing the height: what is left goes between them, around a line. */
@RequiresApi(Build.VERSION_CODES.S)
@Composable
private fun ColumnScope.Shared(d: Draw, one: @Composable (AccountView) -> Unit) {
    d.fit.accounts.take(5).forEachIndexed { i, a ->
        if (i > 0) {
            Column(GlanceModifier.fillMaxWidth().defaultWeight(), verticalAlignment = Alignment.CenterVertically) {
                Box(GlanceModifier.fillMaxWidth().height(1.dp).background(ink(R.color.usage_rule))) {}
            }
        }
        Column(GlanceModifier.fillMaxWidth().padding(vertical = d.t.accPad.dp)) { one(a) }
    }
}

/** Items spread over the height with as much room above, between and under them (space-evenly). */
@Composable
private fun ColumnScope.Evenly(n: Int, item: @Composable (Int) -> Unit) {
    val spread = 2 * n + 1 <= 10
    if (spread) Spacer(GlanceModifier.defaultWeight())
    for (i in 0 until n) {
        item(i)
        if (spread) Spacer(GlanceModifier.defaultWeight())
    }
}

// Minimal: each account's tightest window and nothing else ----------------------------------------------------------

@RequiresApi(Build.VERSION_CODES.S)
@Composable
private fun ColumnScope.Minimal(d: Draw) {
    val t = d.t
    val accounts = d.fit.accounts
    val ring = d.meter == Meter.RING
    if (d.c.narrow) {
        Evenly(accounts.size.coerceAtMost(5)) { i ->
            val a = accounts[i]
            val w = a.tight ?: return@Evenly
            if (d.c.rows == 1) {
                // Two by one: an account per line, the meter between the name and the figure.
                Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Mark(d, a)
                    Gap(t.inGap)
                    T(a.label, t.name, weight = FontWeight.Medium, modifier = if (ring) GlanceModifier.defaultWeight() else GlanceModifier)
                    if (!ring) {
                        Gap(t.inGap)
                        Meter(d, w, modifier = GlanceModifier.defaultWeight())
                    }
                    Gap(t.inGap)
                    T(w.code, t.meta, R.color.usage_muted)
                    Gap(t.inGap)
                    if (ring) Meter(d, w) else Num(d, w, t.num, GlanceModifier.width((t.num * 3f * d.scale).dp))
                }
            } else if (ring) {
                Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Meter(d, w)
                    Gap(t.inGap + 2f)
                    Column(GlanceModifier.defaultWeight()) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Mark(d, a)
                            Gap(t.inGap)
                            T(a.label, t.name, weight = FontWeight.Medium)
                        }
                        T(w.code, t.meta, R.color.usage_muted)
                    }
                }
            } else {
                Column(GlanceModifier.fillMaxWidth()) {
                    Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.Bottom) {
                        Mark(d, a)
                        Gap(t.inGap)
                        T(a.label, t.name, weight = FontWeight.Medium, modifier = GlanceModifier.defaultWeight())
                        T(w.code, t.meta, R.color.usage_muted, modifier = GlanceModifier.padding(bottom = 1.dp))
                        Gap(t.inGap)
                        Num(d, w, t.num)
                    }
                    VGap(t.lineGap)
                    Meter(d, w)
                }
            }
        }
        return
    }
    val lines = accounts.chunked(ACROSS)
    Evenly(lines.size.coerceAtMost(3)) { li ->
        Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            lines[li].forEachIndexed { i, a ->
                if (i > 0) Gap(t.colGap)
                val w = a.tight
                Column(GlanceModifier.defaultWeight()) {
                    if (w == null) {
                        T(a.label, t.name)
                    } else if (ring) {
                        // A third of the width: the mark goes before the window, so the label has the line.
                        Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            Meter(d, w, ring = minOf(t.ringRow, MINIMAL_RING))
                            Gap(t.inGap + 1f)
                            Column(GlanceModifier.defaultWeight()) {
                                T(a.label, t.name, weight = FontWeight.Medium)
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Mark(d, a, t.meta)
                                    Gap(t.inGap)
                                    T(w.code, t.meta, R.color.usage_muted)
                                }
                            }
                        }
                    } else {
                        // Accounts across: the name and its window, then the bar with the figure at its end.
                        Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            Mark(d, a)
                            Gap(t.inGap)
                            T(a.label, t.name, weight = FontWeight.Medium, modifier = GlanceModifier.defaultWeight())
                            T(w.code, t.meta, R.color.usage_muted)
                        }
                        VGap(t.lineGap)
                        Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            Meter(d, w, modifier = GlanceModifier.defaultWeight())
                            Gap(t.inGap)
                            Num(d, w, t.num)
                        }
                    }
                }
            }
            // Fewer accounts than a full line: they keep a third each, as the gallery's grid.
            repeat(if (lines.size > 1) ACROSS - lines[li].size else 0) {
                Gap(t.colGap)
                Spacer(GlanceModifier.defaultWeight())
            }
        }
    }
}

// Side by side: accounts down, windows across ----------------------------------------------------------------------

@RequiresApi(Build.VERSION_CODES.S)
@Composable
private fun Side(d: Draw, a: AccountView, first: Boolean) {
    val t = d.t
    val codes = sideCodes(d.fit.accounts)
    val label = t.label * d.scale
    val ring = d.meter == Meter.RING
    if (first) {
        Row(GlanceModifier.fillMaxWidth()) {
            Spacer(GlanceModifier.width(label.dp))
            codes.forEach { code ->
                Gap(t.colGap)
                T(code, t.meta, R.color.usage_muted, modifier = GlanceModifier.defaultWeight())
            }
        }
        VGap(t.lineGap)
    }
    val sub = subText(a, d.detail, word = false)
    Row(GlanceModifier.fillMaxWidth(), verticalAlignment = if (d.detail == 1) Alignment.CenterVertically else Alignment.Top) {
        Column(GlanceModifier.width(label.dp)) {
            Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Mark(d, a)
                Gap(t.inGap)
                T(a.label, t.name, weight = FontWeight.Medium, modifier = GlanceModifier.defaultWeight())
                if (d.detail == 1 && a.running > 0) T("▸${a.running}", t.meta, R.color.usage_muted)
            }
            if (d.detail > 1 && sub.isNotEmpty()) T(sub, t.meta, R.color.usage_muted, modifier = GlanceModifier.padding(start = (t.mark + t.inGap).dp))
        }
        codes.forEach { code ->
            Gap(t.colGap)
            val w = a.windows.firstOrNull { it.code == code }
            Column(GlanceModifier.defaultWeight()) {
                when {
                    w == null -> T("–", t.num, R.color.usage_faint)
                    d.detail == 1 && !ring -> Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Meter(d, w, modifier = GlanceModifier.defaultWeight())
                        Gap(t.inGap)
                        Num(d, w, t.num, GlanceModifier.width((t.num * 2.6f * d.scale).dp))
                    }
                    ring && d.c.rows < 4 -> Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Meter(d, w)
                        resetText(w, d.detail, 2, short = true)?.let {
                            Gap(t.inGap)
                            T(it, t.meta, R.color.usage_muted)
                        }
                    }
                    ring -> {
                        Meter(d, w)
                        resetText(w, d.detail, 2, short = true)?.let { T(it, t.meta, R.color.usage_muted) }
                    }
                    else -> {
                        // The figure and its reset on one line (the gallery puts the reset under the meter at this
                        // width; the phone's taller font has no room for that line).
                        Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.Bottom) {
                            Num(d, w, t.num)
                            Spacer(GlanceModifier.defaultWeight())
                            resetText(w, d.detail, 2, short = true)?.let { T(it, t.meta, R.color.usage_muted, modifier = GlanceModifier.padding(bottom = 2.dp)) }
                        }
                        VGap(t.lineGap)
                        Meter(d, w)
                    }
                }
            }
        }
    }
    ExtraLine(d, extras(WidgetLayout.SIDE, a, d.detail), GlanceModifier.padding(start = (label + t.colGap).dp))
}

// Stacked: one band per account, its windows the full width ----------------------------------------------------------

@RequiresApi(Build.VERSION_CODES.S)
@Composable
private fun Stacked(d: Draw, a: AccountView) {
    val t = d.t
    Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Mark(d, a)
        Gap(t.inGap)
        T(a.label, t.name, weight = FontWeight.Medium, modifier = GlanceModifier.defaultWeight())
        subText(a, d.detail, word = true).takeIf { it.isNotEmpty() }?.let { T(it, t.meta, R.color.usage_muted) }
    }
    Column(GlanceModifier.fillMaxWidth()) {
        for (w in stackedWindows(a, d.detail).take(4)) {
            VGap(t.lineGap)
            Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                T(w.code, t.meta, R.color.usage_muted, modifier = GlanceModifier.width((t.meta * 3.6f * d.scale).dp))
                if (d.meter == Meter.RING) {
                    val dial = t.num * 1.35f * d.scale
                    Dial(d.context, w, d.faint(w), GlanceModifier.size(dial.dp))
                    Gap(t.inGap)
                    Num(d, w, t.num, GlanceModifier.defaultWeight())
                } else {
                    Meter(d, w, modifier = GlanceModifier.defaultWeight())
                    Gap(t.colGap)
                    Box(GlanceModifier.width((t.num * 2.7f * d.scale).dp), contentAlignment = Alignment.CenterEnd) { Num(d, w, t.num) }
                }
                if (d.detail >= 2) {
                    Gap(t.colGap)
                    T(resetText(w, d.detail, 2) ?: "", t.meta, R.color.usage_muted, modifier = GlanceModifier.width((t.meta * 7.2f * d.scale).dp), align = TextAlign.End)
                }
            }
        }
    }
    ExtraLine(d, extras(WidgetLayout.STACKED, a, d.detail))
}

// Tightest first: each account's one number large -------------------------------------------------------------------

@RequiresApi(Build.VERSION_CODES.S)
@Composable
private fun Tightest(d: Draw, a: AccountView, first: Boolean) {
    val t = d.t
    val w = a.tight
    val big = if (first) t.big else t.num * 1.35f
    Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Column(GlanceModifier.defaultWeight()) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Mark(d, a)
                Gap(t.inGap)
                T(a.label, t.name, weight = FontWeight.Medium)
                subText(a, d.detail, word = true).takeIf { it.isNotEmpty() }?.let {
                    Gap(t.inGap)
                    T(it, t.meta, R.color.usage_muted)
                }
            }
            if (w != null) {
                VGap(2f)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    T(w.code, t.meta, R.color.usage_muted)
                    resetText(w, d.detail)?.let {
                        Gap(t.inGap)
                        T(it, t.meta, R.color.usage_muted)
                    }
                }
            }
        }
        if (w != null) {
            if (d.meter == Meter.RING) {
                Gap(t.inGap)
                Meter(d, w, ring = big * 1.9f)
            } else {
                Num(d, w, big)
            }
        }
    }
    if (w != null && d.meter != Meter.RING) {
        VGap(t.lineGap)
        Meter(d, w, thick = t.bar * 1.5f)
    }
    ExtraLine(d, extras(WidgetLayout.TIGHTEST, a, d.detail))
}

// Columns: accounts across, windows down ----------------------------------------------------------------------------

@RequiresApi(Build.VERSION_CODES.S)
@Composable
private fun Columns(d: Draw) {
    val t = d.t
    val n = d.fit.accounts.size
    val lines = d.fit.accounts.chunked(ACROSS)
    lines.take(2).forEachIndexed { li, line ->
        if (li > 0) VGap(10f)
        Row(GlanceModifier.fillMaxWidth()) {
            line.forEachIndexed { i, a ->
                if (i > 0) {
                    Gap(t.colGap / 2)
                    Box(GlanceModifier.width(1.dp).fillMaxHeight().background(ink(R.color.usage_rule))) {}
                    Gap(t.colGap / 2)
                }
                Column(GlanceModifier.defaultWeight()) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Mark(d, a)
                        Gap(t.inGap)
                        T(a.label, t.name, weight = FontWeight.Medium)
                    }
                    subText(a, d.detail, word = true).takeIf { it.isNotEmpty() }?.let { T(it, t.meta, R.color.usage_muted) }
                    for (w in a.windows.filter { it.main }.take(2)) {
                        Column(GlanceModifier.fillMaxWidth()) {
                            VGap(t.lineGap)
                            Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                                T(w.code, t.meta, R.color.usage_muted)
                                Gap(t.inGap)
                                T(resetText(w, d.detail, short = true) ?: "", t.meta, R.color.usage_muted, modifier = GlanceModifier.defaultWeight(), align = TextAlign.End)
                            }
                            VGap(t.lineGap)
                            if (d.meter == Meter.RING) {
                                Box(GlanceModifier.fillMaxWidth(), contentAlignment = Alignment.Center) { Meter(d, w, ring = columnsRing(d.c, t, n)) }
                            } else {
                                Num(d, w, columnsNum(d.c, t, n))
                                VGap(t.lineGap)
                                Meter(d, w)
                            }
                        }
                    }
                    ExtraLines(d, extras(WidgetLayout.COLUMNS, a, d.detail))
                }
            }
            repeat(if (lines.size > 1) ACROSS - line.size else 0) {
                Gap(t.colGap)
                Spacer(GlanceModifier.defaultWeight())
            }
        }
    }
}
