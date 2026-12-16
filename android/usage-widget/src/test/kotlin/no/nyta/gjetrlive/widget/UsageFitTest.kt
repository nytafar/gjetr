package no.nyta.gjetrlive.widget

import no.nyta.gjetrlive.core.UsageView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class UsageFitTest {
    /** The S22+'s widget sizes as measured, by cells. */
    private val measured = mapOf(
        Cells(2, 1) to (151f to 62f), Cells(4, 1) to (331f to 62f), Cells(2, 2) to (151f to 157f),
        Cells(4, 2) to (331f to 157f), Cells(4, 3) to (331f to 252f), Cells(4, 4) to (331f to 348f),
    )

    private fun step(c: Cells) = STEPS.first { it.cells == c }

    private fun fitAt(c: Cells, setup: WidgetSetup = WidgetSetup(), view: UsageView = UsageSamples.LIVE, scale: Float = 1f) =
        step(c).let { fit(setup, it.widthDp, it.heightDp, scale, view) }

    @Test
    fun `the declared steps and the measured sizes are the same cells, and every measured size is at or over its step`() {
        for ((c, size) in measured) {
            assertEquals(c, Cells.of(size.first, size.second))
            assertEquals(c, Cells.of(step(c).widthDp, step(c).heightDp))
            assertTrue(size.first >= step(c).widthDp && size.second >= step(c).heightDp)
        }
    }

    @Test
    fun `on auto the size picks the layout, as WIDGET_AUTO`() {
        val want = mapOf(
            Cells(2, 1) to WidgetLayout.MINIMAL, Cells(4, 1) to WidgetLayout.MINIMAL, Cells(2, 2) to WidgetLayout.MINIMAL,
            Cells(4, 2) to WidgetLayout.SIDE, Cells(4, 3) to WidgetLayout.SIDE, Cells(4, 4) to WidgetLayout.STACKED,
        )
        for ((c, l) in want) assertEquals("$c", l, layoutFor(WidgetLayout.AUTO, c))
    }

    @Test
    fun `a chosen layout is drawn at every size it can be, else the size's own`() {
        assertEquals(WidgetLayout.SIDE, layoutFor(WidgetLayout.COLUMNS, Cells(4, 2)))
        assertEquals(WidgetLayout.COLUMNS, layoutFor(WidgetLayout.COLUMNS, Cells(4, 3)))
        assertEquals(WidgetLayout.MINIMAL, layoutFor(WidgetLayout.TIGHTEST, Cells(2, 1)))
        assertEquals(WidgetLayout.TIGHTEST, layoutFor(WidgetLayout.TIGHTEST, Cells(2, 2)))
        assertEquals(WidgetLayout.STACKED, layoutFor(WidgetLayout.STACKED, Cells(4, 2)))
        assertEquals(WidgetLayout.MINIMAL, layoutFor(WidgetLayout.SIDE, Cells(2, 2)))
    }

    @Test
    fun `detail goes first, then room, then the reset times, as fitWidgets tries them`() {
        assertEquals(
            listOf(Density.ROOMY to 3, Density.ROOMY to 2, Density.TIGHT to 3, Density.TIGHT to 2, Density.ROOMY to 1, Density.TIGHT to 1),
            tries(WidgetSetup()),
        )
        assertEquals(listOf(Density.TIGHT to 3, Density.TIGHT to 2, Density.TIGHT to 1), tries(WidgetSetup(density = Density.TIGHT)))
        assertEquals(listOf(Density.ROOMY to 3, Density.TIGHT to 3), tries(WidgetSetup(detail = Detail.FULL)))
        assertEquals(listOf(Density.TIGHT to 1), tries(WidgetSetup(density = Density.TIGHT, detail = Detail.SPARSE)))
    }

    @Test
    fun `the accounts in use are shown, and the head counts them`() {
        val f = fitAt(Cells(4, 4))
        assertEquals(3, f.of)
        assertTrue(f.accounts.all { it.inUse })
        assertEquals(5, fitAt(Cells(4, 4), WidgetSetup(which = Which.ALL)).of)
    }

    @Test
    fun `the small sizes hold the three accounts in use, tightest first`() {
        for (c in listOf(Cells(2, 1), Cells(4, 1), Cells(2, 2))) {
            val f = fitAt(c)
            assertEquals("$c", 3, f.accounts.size)
            assertTrue("$c", f.fits)
            assertEquals("$c", listOf("a1", "a2", "b1"), f.accounts.map { it.id })
        }
    }

    @Test
    fun `calm accounts go first, from the end, and what is near its limit stays`() {
        // Only the height for one account: work at 91 % stays, the calm ones went.
        val one = fit(WidgetSetup(layout = WidgetLayout.TIGHTEST), 148f, 152f, 1.6f, UsageSamples.LIVE)
        assertEquals(WidgetLayout.TIGHTEST, one.layout)
        assertTrue(one.accounts.size < 3)
        assertEquals("a1", one.accounts.first().id)
        // In side by side (the host's order) the last calm account is the first to go.
        val side = fit(WidgetSetup(detail = Detail.FULL, density = Density.TIGHT), 325f, 152f, 1f, UsageSamples.LIVE)
        if (side.accounts.size == 2) assertEquals(listOf("a1", "a2"), side.accounts.map { it.id })
    }

    @Test
    fun `in trouble nothing is calm, so the last goes`() {
        val f = fit(WidgetSetup(layout = WidgetLayout.SIDE, detail = Detail.FULL, density = Density.TIGHT), 325f, 152f, 1.3f, UsageSamples.TROUBLE)
        assertTrue(f.accounts.size < 3)
        assertEquals(listOf("a1", "a2", "b1").take(f.accounts.size), f.accounts.map { it.id })
    }

    @Test
    fun `a chosen detail is kept, and a tight widget is never drawn roomy`() {
        for (s in STEPS) {
            assertEquals(3, fit(WidgetSetup(detail = Detail.FULL), s.widthDp, s.heightDp, 1f, UsageSamples.LIVE).detail)
            assertEquals(1, fit(WidgetSetup(detail = Detail.SPARSE), s.widthDp, s.heightDp, 1f, UsageSamples.LIVE).detail)
            assertEquals(Density.TIGHT, fit(WidgetSetup(density = Density.TIGHT), s.widthDp, s.heightDp, 1f, UsageSamples.LIVE).density)
        }
    }

    @Test
    fun `larger text never shows more, a taller widget never shows fewer accounts`() {
        for (layout in WidgetLayout.entries) for (meter in Meter.entries) for (view in UsageSamples.ALL.values) {
            val setup = WidgetSetup(layout = layout, meter = meter, which = Which.ALL)
            for (s in STEPS) {
                val normal = fit(setup, s.widthDp, s.heightDp, 1f, view)
                val large = fit(setup, s.widthDp, s.heightDp, 1.3f, view)
                assertTrue("$layout $meter ${s.cells}", large.accounts.size <= normal.accounts.size)
            }
            for (cols in listOf(148f, 325f)) {
                var last = 0
                for (h in listOf(152f, 246f, 342f)) {
                    val f = fit(setup, cols, h, 1f, view)
                    if (f.layout == fit(setup, cols, 152f, 1f, view).layout) {
                        assertTrue("$layout $meter $cols×$h", f.accounts.size >= last)
                        last = f.accounts.size
                    }
                }
            }
        }
    }

    @Test
    fun `every step holds at least one account in every layout and meter`() {
        for (layout in WidgetLayout.entries) for (meter in Meter.entries) for (view in UsageSamples.ALL.values) for (s in STEPS) {
            val f = fit(WidgetSetup(layout = layout, meter = meter), s.widthDp, s.heightDp, 1f, view)
            assertTrue("$layout ${f.layout} $meter ${s.cells}", f.fits)
            assertTrue(f.accounts.isNotEmpty())
        }
    }

    @Test
    fun `accounts side by side are not dropped when that gains no height`() {
        // One row high at a large font: three across do not fit, but neither would two; all three stay.
        val f = fitAt(Cells(4, 1), scale = 1.3f)
        assertEquals(3, f.accounts.size)
        assertEquals(false, f.fits)
        // Five in two lines: the second line goes as a whole, so three across are left.
        val all = fitAt(Cells(4, 1), WidgetSetup(which = Which.ALL))
        assertEquals(3, all.accounts.size)
        assertTrue(all.fits)
    }

    @Test
    fun `no layout is given more accounts than it can draw`() {
        val many = UsageSamples.LIVE.copy(accounts = (UsageSamples.LIVE.accounts + UsageSamples.TROUBLE.accounts).mapIndexed { i, a -> a.copy(id = "x$i") })
        for (layout in WidgetLayout.entries) for (s in STEPS) {
            val f = fit(WidgetSetup(layout = layout, which = Which.ALL, detail = Detail.SPARSE, density = Density.TIGHT), s.widthDp, s.heightDp * 3, 0.5f, many)
            assertTrue("$layout ${s.cells}: ${f.accounts.size}", f.accounts.size <= most(f.layout, f.cells))
            assertEquals(10, f.of)
        }
    }

    @Test
    fun `nothing to show is drawn as a line and fits`() {
        val f = fitAt(Cells(4, 2), view = UsageView.EMPTY)
        assertTrue(f.fits)
        assertEquals(0, f.of)
    }

    @Test
    fun `the four-by-three side table keeps all three accounts in use with their resets`() {
        val f = fitAt(Cells(4, 3))
        assertEquals(WidgetLayout.SIDE, f.layout)
        assertEquals(3, f.accounts.size)
        assertTrue(f.detail >= 2)
    }
}
