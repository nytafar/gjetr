package no.nyta.gjetrlive.core

import org.junit.Assert.assertEquals
import org.junit.Test

class LineOrderTest {
    private fun line(
        id: String,
        activity: LineActivity? = null,
        state: LineState = LineState.IDLE,
        changedAt: String? = null,
        machine: String? = null,
        kind: LineKind = LineKind.SESSION,
        pinned: Boolean? = null,
        title: String = id,
    ) = LineInfo(id, kind, title, state = state, unheard = 0, activity = activity, changedAt = changedAt, machine = machine, pinned = pinned)

    private val cos = line("cos", kind = LineKind.COS, pinned = true, title = "Chief of Staff")

    @Test
    fun `state sort - pinned apart, then waiting working done idle offline, newest first within a group`() {
        val lines = listOf(
            line("off", LineActivity.WAITING, state = LineState.OFFLINE),
            line("idle", LineActivity.IDLE),
            cos,
            line("done", LineActivity.DONE),
            line("work-old", LineActivity.WORKING, changedAt = "2026-12-12T10:00:00Z"),
            line("work-new", LineActivity.WORKING, changedAt = "2026-12-12T12:00:00+01:00"), // 11:00Z
            line("wait", LineActivity.WAITING),
            line("work-none", LineActivity.WORKING),
        )
        val a = LineOrder.arrange(lines, null, LineSort.STATE)
        assertEquals(listOf("cos"), a.pinned.map { it.id })
        assertEquals(listOf("wait", "work-new", "work-old", "work-none", "done", "idle", "off"), a.rest.map { it.id })
    }

    @Test
    fun `without activity, state decides`() {
        val a = LineOrder.arrange(listOf(line("i"), line("w", state = LineState.WORKING)), null, LineSort.STATE)
        assertEquals(listOf("w", "i"), a.rest.map { it.id })
    }

    @Test
    fun `cos is pinned on an old host without the field, and pinned false wins`() {
        val old = line("cos", kind = LineKind.COS)
        assertEquals(listOf("cos"), LineOrder.arrange(listOf(old), null, LineSort.NAME).pinned.map { it.id })
        val unpinned = line("cos", kind = LineKind.COS, pinned = false)
        assertEquals(emptyList<String>(), LineOrder.arrange(listOf(unpinned), null, LineSort.NAME).pinned.map { it.id })
    }

    @Test
    fun `name and recent sorts`() {
        val lines = listOf(line("b", title = "beta", changedAt = "2026-12-12T09:00:00Z"), line("a", title = "Alfa"), line("c", title = "gamma", changedAt = "2026-12-12T10:00:00Z"))
        assertEquals(listOf("a", "b", "c"), LineOrder.arrange(lines, null, LineSort.NAME).rest.map { it.id })
        assertEquals(listOf("c", "b", "a"), LineOrder.arrange(lines, null, LineSort.RECENT).rest.map { it.id })
    }

    @Test
    fun `machine filter keeps pinned lines and lists machines`() {
        val lines = listOf(cos.copy(machine = "host"), line("x", machine = "x1"), line("m", machine = "mac"), line("n"), line("y", machine = "x1"))
        assertEquals(listOf("mac", "x1"), LineOrder.machines(lines))
        val a = LineOrder.arrange(lines, "x1", LineSort.NAME)
        assertEquals(listOf("cos"), a.pinned.map { it.id })
        assertEquals(listOf("x", "y"), a.rest.map { it.id })
    }
}
