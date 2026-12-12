// How a client lists lines (spec 03, "Standard sortering i klienten"): pinned lines first, then by
// activity (waiting, working, done, idle, offline), newest changedAt first within a group. Also the
// machine filter. Pure, so the phone and the watch list lines the same way.
package no.nyta.gjetrlive.core

import java.time.OffsetDateTime

enum class LineSort { STATE, NAME, RECENT }

/** The lines as a list shows them: [pinned] on top (never filtered), then [rest]. */
data class ArrangedLines(val pinned: List<LineInfo>, val rest: List<LineInfo>)

object LineOrder {
    /** Pinned by the host; a host from before `pinned` existed still gets CoS on top. */
    fun isPinned(line: LineInfo): Boolean = line.pinned ?: (line.kind == LineKind.COS)

    /** What the line is doing, with `offline` above any activity and `state` when there is no activity. */
    fun effectiveActivity(line: LineInfo): LineActivity? = when {
        line.state == LineState.OFFLINE -> null
        line.activity != null -> line.activity
        line.state == LineState.WORKING -> LineActivity.WORKING
        else -> LineActivity.IDLE
    }

    /** 0 waiting, 1 working, 2 done, 3 idle, 4 offline. */
    fun rank(line: LineInfo): Int = when (effectiveActivity(line)) {
        LineActivity.WAITING -> 0
        LineActivity.WORKING -> 1
        LineActivity.DONE -> 2
        LineActivity.IDLE -> 3
        null -> 4
    }

    /** Epoch ms of [LineInfo.changedAt], or null when missing or unparsable. */
    fun changedAtMs(line: LineInfo): Long? =
        line.changedAt?.let { runCatching { OffsetDateTime.parse(it).toInstant().toEpochMilli() }.getOrNull() }

    private val newestFirst: Comparator<LineInfo> = compareByDescending<LineInfo, Long?>(nullsFirst()) { changedAtMs(it) }
    private val byTitle: Comparator<LineInfo> = compareBy<LineInfo> { it.title.lowercase() }.thenBy { it.id }

    fun comparator(sort: LineSort): Comparator<LineInfo> = when (sort) {
        LineSort.STATE -> compareBy<LineInfo> { rank(it) }.then(newestFirst).then(byTitle)
        LineSort.NAME -> byTitle
        LineSort.RECENT -> newestFirst.then(byTitle)
    }

    /** The machines among the unpinned lines, sorted; the filter chips after «Alle». */
    fun machines(lines: List<LineInfo>): List<String> =
        lines.filterNot(::isPinned).mapNotNull { it.machine?.takeIf(String::isNotBlank) }.distinct().sortedBy { it.lowercase() }

    /** Pinned lines on top in host order; the rest filtered to [machine] (null = all) and sorted. */
    fun arrange(lines: List<LineInfo>, machine: String?, sort: LineSort): ArrangedLines {
        val (pinned, rest) = lines.partition(::isPinned)
        val shown = if (machine == null) rest else rest.filter { it.machine == machine }
        return ArrangedLines(pinned, shown.sortedWith(comparator(sort)))
    }
}
