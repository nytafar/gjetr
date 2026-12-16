// The widget's choices and the sizes they come to (design 10; the gallery's usageLayouts.js and the "Usage layouts"
// block of ui.css). Plain Kotlin, no Android: the fit (UsageFit.kt) and the drawing (UsageWidget.kt) read the same
// sizes and the same rules for what an account says, so what is measured is what is drawn.
package no.nyta.gjetrlive.widget

import no.nyta.gjetrlive.core.AccountView
import no.nyta.gjetrlive.core.AccountViewState
import no.nyta.gjetrlive.core.NoteKind
import no.nyta.gjetrlive.core.UsageNote
import no.nyta.gjetrlive.core.WindowView

/** A layout, and the least widget in launcher cells it can be drawn in (the gallery's `min`). */
enum class WidgetLayout(val id: String, val label: String, val minCols: Int, val minRows: Int) {
    AUTO("auto", "Auto", 0, 0),
    SIDE("side", "Side by side", 4, 2),
    STACKED("stacked", "Stacked", 4, 2),
    TIGHTEST("tightest", "Tightest first", 2, 2),
    COLUMNS("columns", "Columns", 4, 3),
    MINIMAL("minimal", "Minimal", 2, 1);

    fun holds(c: Cells) = c.cols >= minCols && c.rows >= minRows
}

enum class Meter(val id: String, val label: String) { BAR("bar", "Bar"), PIPS("pips", "Segments"), RING("ring", "Ring") }

enum class Density(val id: String, val label: String) { ROOMY("roomy", "Roomy"), TIGHT("tight", "Tight") }

/** Auto shows as much as fits; sparse is the essentials (detail 1); full is everything (3). */
enum class Detail(val id: String, val label: String) { AUTO("auto", "Auto"), SPARSE("sparse", "Sparse"), FULL("full", "Full") }

enum class Which(val id: String, val label: String) { IN_USE("use", "In use"), ALL("all", "All") }

/** One widget's own setup, chosen by a long press on it. */
data class WidgetSetup(
    val layout: WidgetLayout = WidgetLayout.AUTO,
    val meter: Meter = Meter.BAR,
    val density: Density = Density.ROOMY,
    val detail: Detail = Detail.AUTO,
    val which: Which = Which.IN_USE,
)

/** A widget's size in launcher cells, as the layouts think of it: 2 or 4 columns, 1 to 4 rows. */
data class Cells(val cols: Int, val rows: Int) {
    val narrow get() = cols <= 2

    companion object {
        /** From a size in dp. Between the steps a size takes the step under it, as SizeMode.Responsive does. */
        fun of(widthDp: Float, heightDp: Float) = Cells(
            cols = if (widthDp < 240f) 2 else 4,
            rows = when {
                heightDp < 100f -> 1
                heightDp < 200f -> 2
                heightDp < 295f -> 3
                else -> 4
            },
        )
    }
}

/**
 * The steps the widget declares (SizeMode.Responsive), a little under a Galaxy S22+'s cells as measured (One UI,
 * 4 × 6: a widget is cols × 89.6 − 28 dp wide and rows × 95.3 − 33.5 dp high) so another grid's cells land on the
 * right step. The gallery's WIDGET_SIZES.
 */
data class Step(val cells: Cells, val widthDp: Float, val heightDp: Float)

val STEPS = listOf(
    Step(Cells(2, 1), 148f, 60f),
    Step(Cells(4, 1), 325f, 60f),
    Step(Cells(2, 2), 148f, 152f),
    Step(Cells(4, 2), 325f, 152f),
    Step(Cells(4, 3), 325f, 246f),
    Step(Cells(4, 4), 325f, 342f),
)

/** The layout a size gets on auto (the gallery's WIDGET_AUTO). */
fun autoLayout(c: Cells): WidgetLayout = when {
    c.rows == 1 || c.narrow -> WidgetLayout.MINIMAL
    c.rows >= 4 -> WidgetLayout.STACKED
    else -> WidgetLayout.SIDE
}

/** The chosen layout where it can be drawn at this size, else (and on auto) the size's own (`widgetLayout`). */
fun layoutFor(chosen: WidgetLayout, c: Cells): WidgetLayout =
    if (chosen != WidgetLayout.AUTO && chosen.holds(c)) chosen else autoLayout(c)

/**
 * Every size a layout uses, in dp (text in sp), as ui.css's custom properties for the widget: the base, then four
 * rows, tight, four rows tight, two rows, one row, two columns, two by one, in the sheet's order.
 */
data class Tokens(
    val padV: Float, val padH: Float, val headGap: Float, val accPad: Float, val lineGap: Float, val colGap: Float,
    val inGap: Float, val bar: Float, val ring: Float, val ringRow: Float, val mark: Float,
    val name: Float, val num: Float, val big: Float, val meta: Float,
    /** The side-by-side table's label column, in sp (it is 6.5em of the widget's text, 5.25em tight). */
    val label: Float,
) {
    companion object {
        fun of(c: Cells, d: Density): Tokens {
            var t = Tokens(
                padV = 12f, padH = 16f, headGap = 6f, accPad = 6f, lineGap = 6f, colGap = 14f, inGap = 6f, bar = 8f,
                ring = 62f, ringRow = 54f, mark = 18f, name = 15f, num = 17f, big = 40f, meta = 12f, label = 97f,
            )
            val tight = d == Density.TIGHT
            if (c.rows >= 4) t = t.copy(lineGap = 8f, bar = 10f, ring = 78f, ringRow = 66f, num = 20f, big = 52f)
            if (tight) t = t.copy(
                padV = 10f, padH = 14f, accPad = 4f, lineGap = 4f, colGap = 12f, inGap = 5f, bar = 6f, ring = 50f,
                ringRow = 44f, mark = 16f, name = 13f, num = 15f, big = 32f, meta = 11f, label = 79f,
            )
            if (c.rows >= 4 && tight) t = t.copy(ring = 60f, ringRow = 56f, big = 40f)
            // Two rows (157 dp on the phone, whose font is taller than the gallery's): less room around the head and between accounts.
            if (c.rows == 2) t = t.copy(ringRow = 30f, headGap = 3f, accPad = 3f)
            if (c.rows == 1) t = t.copy(
                padV = 9f, padH = 14f, accPad = 3f, colGap = 10f, lineGap = 3f, inGap = 4f, ringRow = 34f, mark = 14f,
                bar = 5f, name = 12f, num = 13f, meta = 11f,
            )
            if (c.narrow) t = t.copy(padV = 9f, padH = 12f, colGap = 8f, mark = 14f, name = 13f, num = 13f, big = 24f, bar = 6f, ringRow = 34f)
            if (c.narrow && c.rows == 1) t = t.copy(padV = 6f, padH = 11f, accPad = 1f, mark = 12f, name = 11f, num = 11f, meta = 11f, bar = 4f, ringRow = 22f)
            return t
        }
    }
}

// What an account says, the same for the fit and the drawing -------------------------------------------------------

/** Tightest first: an account at its limit, then by the window closest to it; one with nothing to read last. */
fun rank(a: AccountView): Int =
    (if (a.state == AccountViewState.BLOCKED) 1000 else 0) +
        (if (a.state == AccountViewState.RELOGIN) -1 else (a.tight?.percent ?: -1))

/** The order a layout draws accounts in: tightest first for the layouts that lead with one number, else the host's. */
fun ordered(layout: WidgetLayout, accounts: List<AccountView>): List<AccountView> =
    if (layout == WidgetLayout.MINIMAL || layout == WidgetLayout.TIGHTEST) accounts.sortedByDescending(::rank) else accounts

/** Calm: nothing at 75 % or more and no state to fix; the first to go when a widget has no room. */
fun calm(a: AccountView) = a.state == AccountViewState.OK && !a.level.hot

val WindowView.main get() = !scoped

/** The reset as a clock time, or when a passed one reset; null when there is none or [detail] is too little for it. */
fun resetText(w: WindowView, detail: Int, need: Int = if (w.level.hot) 1 else 2, short: Boolean = false): String? {
    if (detail < need) return null
    w.rolled?.let { return "reset $it" }
    val r = (if (short) w.resetShort else w.reset) ?: return null
    return "↻ $r"
}

/** The account's plan (full detail) and running count, after its name; empty when there is neither. */
fun subText(a: AccountView, detail: Int, word: Boolean): String = listOfNotNull(
    a.plan.takeIf { detail >= 3 && it.isNotEmpty() },
    a.running.takeIf { it > 0 }?.let { if (word) "▸ $it running" else "▸ $it" },
).joinToString("  ")

/** A window or a note said in words, on the line under an account. */
sealed interface Extra {
    data class Chip(val window: WindowView, val withReset: Boolean) : Extra
    data class Note(val note: UsageNote) : Extra
}

private fun chipShown(w: WindowView, detail: Int) = detail >= (if (w.scoped && !w.level.hot) 2 else 1)

private fun noteShown(n: UsageNote, detail: Int) = detail >= n.detail && (n.only != 1 || detail == 1)

/** What the line under an account says in [layout] at [detail], in the gallery's order: windows first, then notes. */
fun extras(layout: WidgetLayout, a: AccountView, detail: Int): List<Extra> {
    val (chips, skip) = when (layout) {
        WidgetLayout.SIDE -> a.windows.filter { it.scoped }.map { Extra.Chip(it, true) } to setOf(NoteKind.RESET_SCOPED)
        WidgetLayout.STACKED -> emptyList<Extra.Chip>() to emptySet()
        WidgetLayout.TIGHTEST -> a.windows.filter { it.id != a.tight?.id }.map { Extra.Chip(it, true) } to setOf(NoteKind.RESET, NoteKind.RESET_SCOPED)
        WidgetLayout.COLUMNS -> a.windows.filter { it.scoped }.map { Extra.Chip(it, it.level.hot) } to setOf(NoteKind.RESET, NoteKind.RESET_SCOPED)
        else -> return emptyList()
    }
    return chips.filter { chipShown(it.window, detail) } + a.notes.filter { it.kind !in skip && noteShown(it, detail) }.map { Extra.Note(it) }
}

/** The windows the stacked layout draws a line for: a model's own one from detail 2, or when it is near its limit. */
fun stackedWindows(a: AccountView, detail: Int): List<WindowView> = a.windows.filter { it.main || it.level.hot || detail >= 2 }

/** The side-by-side table's columns: the first account's 5h and 7d. */
fun sideCodes(accounts: List<AccountView>): List<String> = accounts.firstOrNull()?.windows?.filter { it.main }?.map { it.code }.orEmpty().ifEmpty { listOf("5h", "7d") }
