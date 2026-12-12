package no.nyta.gjetrlive.phone

import no.nyta.gjetrlive.core.HistoryItem
import no.nyta.gjetrlive.core.HistoryKind
import no.nyta.gjetrlive.core.LineInfo
import no.nyta.gjetrlive.core.LineKind
import no.nyta.gjetrlive.core.LineSort
import no.nyta.gjetrlive.core.LineState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.LocalDate
import java.time.ZoneId

class PhoneLogicTest {
    private fun line(id: String, kind: LineKind = LineKind.SESSION, pinned: Boolean? = null) =
        LineInfo(id, kind, id, state = LineState.IDLE, unheard = 0, pinned = pinned)

    @Test
    fun `assist calls the pinned cos, then any cos`() {
        assertEquals("cos", assistTarget(listOf(line("s", pinned = true), line("cos", LineKind.COS)))?.id)
        assertEquals("s", assistTarget(listOf(line("s", pinned = true), line("t")))?.id)
        assertNull(assistTarget(listOf(line("t"))))
    }

    @Test
    fun `unheard ids are the unheard results`() {
        val items = listOf(
            HistoryItem("t", HistoryKind.DELEGATION, "x", "d1"),
            HistoryItem("t", HistoryKind.RESULT, "x", "d1", unheard = true),
            HistoryItem("t", HistoryKind.RESULT, "x", "d2", unheard = false),
            HistoryItem("t", HistoryKind.RESULT, "x", "d3", unheard = true),
            HistoryItem("t", HistoryKind.RESULT, "x", null, unheard = true),
        )
        assertEquals(listOf("d1", "d3"), unheardIds(items))
    }

    @Test
    fun `only rows mostly on screen count as read`() {
        // Viewport 0..1000. Row 0 is above it, row 1 is cut in half, row 2 shows a quarter, row 3 is a tall
        // row filling the viewport, row 4 is just below.
        val rows = listOf(
            RowSpan(0, -300, 200),
            RowSpan(1, -100, 200),
            RowSpan(2, 950, 200),
            RowSpan(3, 100, 3000),
            RowSpan(4, 1000, 100),
        )
        assertEquals(setOf(1, 3), readIndices(rows, 0, 1000))
        assertEquals(emptySet<Int>(), readIndices(emptyList(), 0, 1000))
    }

    @Test
    fun `elapsed and times`() {
        assertEquals("0:00", formatElapsed(-5))
        assertEquals("1:05", formatElapsed(65_000))
        assertEquals("1:00:01", formatElapsed(3_601_000))
        val oslo = ZoneId.of("Europe/Oslo")
        assertEquals("14:05", formatAt("2026-12-12T13:05:46.000Z", oslo, LocalDate.of(2026, 12, 12)))
        assertEquals("11.12. 14:05", formatAt("2026-12-11T13:05:46Z", oslo, LocalDate.of(2026, 12, 12)))
        assertEquals("nå", formatAt("nå", oslo))
    }

    @Test
    fun `session detail and enum fallback`() {
        val l = line("a").copy(where = "hvelv / hvelv", machine = "x1", agent = "claude-code")
        assertEquals("hvelv / hvelv · x1 · claude-code", sessionDetail(l))
        assertEquals("", sessionDetail(line("b")))
        assertEquals(LineSort.NAME, enumOr("NAME", LineSort.STATE))
        assertEquals(LineSort.STATE, enumOr("nope", LineSort.STATE))
        assertEquals(LineSort.STATE, enumOr(null, LineSort.STATE))
    }
}
