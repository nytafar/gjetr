// What a widget of a given size shows (design 10; the gallery's fitWidgets). A widget cannot scroll and Glance
// cannot measure, so this works it out beforehand from each layout's rows: their heights in dp, text in sp times
// the font scale. It gives up the least important first:
//   1. the small print (when detail is auto): everything, then with resets;
//   2. room: a roomy widget whose reset times do not fit is drawn tight, and gets its small print back if that fits;
//   3. the reset times: the essentials, roomy if that fits;
//   4. accounts: one at a time, the calm ones first (nothing at 75 % or more, no state to fix), from the end; the
//      head then says "2 of 3", and the steps above are tried again for those that are left.
// Widths are not measured: every text is one line cut at its end, and the meters fill what is left.
package no.nyta.gjetrlive.widget

import kotlin.math.ceil
import no.nyta.gjetrlive.core.AccountView
import no.nyta.gjetrlive.core.UsageView

/** What a widget draws: the layout, its density and detail (1..3), and the accounts it has room for. */
data class Fit(
    val layout: WidgetLayout,
    val cells: Cells,
    val density: Density,
    val detail: Int,
    val meter: Meter,
    /** In the order they are drawn. */
    val accounts: List<AccountView>,
    /** How many there were to show; more than [accounts] when some had no room. */
    val of: Int,
    /** False when even one account does not fit: it is drawn anyway, cut at the bottom. */
    val fits: Boolean,
) {
    val tokens get() = Tokens.of(cells, density)
}

/**
 * A line of text [sp] high takes [LINE] × sp × the font scale, plus [PAD] dp: the phone's font with its padding
 * (measured on a Galaxy S22+, whose font is taller than Roboto).
 */
class Type(val scale: Float) {
    fun line(sp: Float): Float = sp * scale * LINE + PAD
    fun sp(sp: Float): Float = sp * scale

    companion object {
        const val LINE = 1.39f
        const val PAD = 0f
    }
}

/** The head: "Usage", "2 of 3" and when it was read. A widget one row high has none. */
fun headHeight(c: Cells, t: Tokens, type: Type): Float = if (c.rows == 1) 0f else type.line(t.meta) + t.headGap

/** How many accounts a row of the across layouts (minimal wide, columns) holds. */
const val ACROSS = 3

/** The most accounts [layout] draws at all: a Glance Row or Column holds ten children. */
fun most(layout: WidgetLayout, c: Cells): Int = when (layout) {
    WidgetLayout.MINIMAL -> if (c.narrow) 5 else ACROSS * 3
    WidgetLayout.COLUMNS -> ACROSS * 2
    else -> 5
}

/** The largest ring in minimal across: a third of the width leaves the label no room beside a larger one. */
const val MINIMAL_RING = 40f

/** The height [accounts] take in [layout], without the head and the padding. */
fun bodyHeight(layout: WidgetLayout, c: Cells, t: Tokens, detail: Int, meter: Meter, type: Type, accounts: List<AccountView>): Float {
    if (accounts.isEmpty()) return type.line(t.meta)
    val n = accounts.size
    val l = type::line
    val ring = meter == Meter.RING
    // Pips are a row of segments with the pace mark under them.
    val bar = if (meter == Meter.PIPS) t.bar + 3f else t.bar
    fun extraLine(a: AccountView) = if (extras(layout, a, detail).isNotEmpty()) t.lineGap + l(t.meta) else 0f
    return when (layout) {
        WidgetLayout.MINIMAL -> when {
            c.narrow && c.rows == 1 -> n * maxOf(l(t.name), if (ring) t.ringRow else l(t.num)) + (n - 1) * t.accPad
            c.narrow -> n * (if (ring) maxOf(t.ringRow, l(t.name) + l(t.meta)) else maxOf(l(t.name), l(t.num)) + t.lineGap + bar) + (n - 1) * 2 * t.accPad
            else -> {
                val one = if (ring) maxOf(minOf(t.ringRow, MINIMAL_RING), l(t.name) + l(t.meta))
                else l(t.name) + t.lineGap + maxOf(l(t.num), bar)
                val lines = ceil(n / ACROSS.toFloat()).toInt()
                lines * one + (lines - 1) * 2 * t.accPad
            }
        }
        WidgetLayout.SIDE -> {
            val head = l(t.meta) + t.lineGap
            head + accounts.sumOf { a ->
                val who = l(t.name) + if (detail > 1 && subText(a, detail, false).isNotEmpty()) l(t.meta) else 0f
                val cell = when {
                    detail == 1 -> if (ring) t.ringRow else maxOf(l(t.num), bar)
                    ring && c.rows >= 4 -> t.ringRow + t.lineGap + l(t.meta)
                    ring -> maxOf(t.ringRow, l(t.meta))
                    // The reset beside the figure: the phone's font is taller than the gallery's, so the line under is too dear.
                    else -> maxOf(l(t.num), l(t.meta)) + t.lineGap + bar
                }
                (maxOf(who, cell) + extraLine(a) + 2 * t.accPad).toDouble()
            }.toFloat()
        }
        WidgetLayout.STACKED -> accounts.sumOf { a ->
            val line = maxOf(l(t.num), l(t.meta), if (ring) type.sp(t.num) * 1.35f else bar)
            (l(t.name) + stackedWindows(a, detail).size * (t.lineGap + line) + extraLine(a) + 2 * t.accPad).toDouble()
        }.toFloat()
        WidgetLayout.TIGHTEST -> accounts.withIndex().sumOf { (i, a) ->
            val big = if (i == 0) t.big else t.num * 1.35f
            val lead = if (ring) big * 1.9f else l(big)
            (maxOf(l(t.name) + 2f + l(t.meta), lead) + (if (ring) 0f else t.lineGap + bar * 1.5f) + extraLine(a) + 2 * t.accPad).toDouble()
        }.toFloat()
        WidgetLayout.COLUMNS -> {
            val colNum = columnsNum(c, t, n)
            val rows = accounts.chunked(ACROSS)
            rows.sumOf { row ->
                row.maxOf { a ->
                    val who = l(t.name) + if (subText(a, detail, true).isNotEmpty()) l(t.meta) else 0f
                    val win = t.lineGap + l(t.meta) + t.lineGap + if (ring) columnsRing(c, t, n) else l(colNum) + t.lineGap + bar
                    val extra = extras(layout, a, detail).size.coerceAtMost(2) * (t.lineGap + l(t.meta))
                    who + a.windows.count { it.main }.coerceAtMost(2) * win + extra
                }.toDouble()
            }.toFloat() + (rows.size - 1) * 10f
        }
        WidgetLayout.AUTO -> error("auto is not a layout to draw")
    }
}

/** The columns layout's figure: larger at four rows with one row of accounts. */
fun columnsNum(c: Cells, t: Tokens, n: Int): Float = when {
    c.rows >= 4 && n <= ACROSS -> if (t.name < 15f) 36f else 40f
    else -> t.num * 1.35f
}

fun columnsRing(c: Cells, t: Tokens, n: Int): Float = when {
    c.rows >= 4 && n <= ACROSS -> if (t.name < 15f) 76f else 84f
    else -> t.ring
}

/** Whether [accounts] fit a widget of [heightDp] in [layout] at this density and detail. */
fun fits(layout: WidgetLayout, c: Cells, heightDp: Float, density: Density, detail: Int, meter: Meter, type: Type, accounts: List<AccountView>): Boolean {
    val t = Tokens.of(c, density)
    val room = heightDp - 2 * t.padV - headHeight(c, t, type)
    return bodyHeight(layout, c, t, detail, meter, type, accounts) <= room + 0.5f
}

/**
 * The density and detail to try, in order. A widget keeps its room as long as the reset times fit; when they do not
 * it is drawn tight before it loses them, and the essentials are the last resort. A chosen detail is kept, and a
 * tight widget is never drawn roomy.
 */
internal fun tries(setup: WidgetSetup): List<Pair<Density, Int>> {
    val roomy = setup.density == Density.ROOMY
    return when (setup.detail) {
        Detail.AUTO -> listOf(Density.ROOMY to 3, Density.ROOMY to 2, Density.TIGHT to 3, Density.TIGHT to 2, Density.ROOMY to 1, Density.TIGHT to 1)
            .filter { (d, _) -> roomy || d == Density.TIGHT }
        else -> {
            val d = if (setup.detail == Detail.FULL) 3 else 1
            listOfNotNull(setup.density to d, (Density.TIGHT to d).takeIf { roomy })
        }
    }
}

/**
 * What a widget of [widthDp] × [heightDp] (the step it is drawn at) shows of [view] with [setup], at [fontScale].
 * Accounts are those in use (all when none is), or all, as [setup] says.
 */
fun fit(setup: WidgetSetup, widthDp: Float, heightDp: Float, fontScale: Float, view: UsageView): Fit {
    val c = Cells.of(widthDp, heightDp)
    val layout = layoutFor(setup.layout, c)
    val type = Type(fontScale)
    val all = when (setup.which) {
        Which.ALL -> view.accounts
        Which.IN_USE -> view.accounts.filter { it.inUse }.ifEmpty { view.accounts }
    }
    var left = ordered(layout, all)
    val tries = tries(setup)
    fun settle(accounts: List<AccountView>) = tries.firstOrNull { (d, detail) -> fits(layout, c, heightDp, d, detail, setup.meter, type, accounts) }
    fun dropOne(accounts: List<AccountView>): List<AccountView> {
        val drop = accounts.lastOrNull(::calm) ?: accounts.last()
        return accounts.filter { it !== drop }
    }
    // More than the layout can draw at all go first, the same way.
    while (left.size > most(layout, c)) left = dropOne(left)
    var got = settle(left)
    val (lastDensity, lastDetail) = tries.last()
    fun least(accounts: List<AccountView>) = bodyHeight(layout, c, Tokens.of(c, lastDensity), lastDetail, setup.meter, type, accounts)
    while (got == null && left.size > 1) {
        // Accounts side by side only take less height when a whole line goes: drop as many as that takes, and
        // none when even one left would gain nothing.
        var fewer = dropOne(left)
        while (fewer.size > 1 && least(fewer) >= least(left)) fewer = dropOne(fewer)
        if (least(fewer) >= least(left)) break
        left = fewer
        got = settle(left)
    }
    val (density, detail) = got ?: tries.last()
    return Fit(layout, c, density, detail, setup.meter, left, all.size, got != null)
}
