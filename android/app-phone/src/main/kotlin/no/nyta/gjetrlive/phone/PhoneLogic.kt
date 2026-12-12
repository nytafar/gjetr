// Small pure pieces of the phone UI, kept out of Compose so they have unit tests.
package no.nyta.gjetrlive.phone

import no.nyta.gjetrlive.core.HistoryItem
import no.nyta.gjetrlive.core.HistoryKind
import no.nyta.gjetrlive.core.LineInfo
import no.nyta.gjetrlive.core.LineKind
import no.nyta.gjetrlive.core.LineOrder
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** The line the assistant gesture calls: the first pinned CoS line, else any CoS, else the first pinned. */
fun assistTarget(lines: List<LineInfo>): LineInfo? =
    lines.firstOrNull { it.kind == LineKind.COS && LineOrder.isPinned(it) }
        ?: lines.firstOrNull { it.kind == LineKind.COS }
        ?: lines.firstOrNull(LineOrder::isPinned)

/** Whether the line opens the message log (CoS) rather than a terminal. */
fun opensHistory(line: LineInfo): Boolean = line.kind == LineKind.COS

/** The results on screen that the host still counts as unheard: what `line.heard` reports. */
fun unheardIds(items: List<HistoryItem>): List<String> =
    items.filter { it.kind == HistoryKind.RESULT && it.unheard == true }.mapNotNull { it.delegationId }.distinct()

/** One row of a lazy list on screen: its index and where it sits, in the viewport's pixels. */
data class RowSpan(val index: Int, val offset: Int, val size: Int)

/** Rows that count as read: at least half the row is on screen, or the visible part fills half the viewport. */
fun readIndices(rows: List<RowSpan>, viewportStart: Int, viewportEnd: Int): Set<Int> {
    val viewport = viewportEnd - viewportStart
    return rows.filter { r ->
        val shown = minOf(r.offset + r.size, viewportEnd) - maxOf(r.offset, viewportStart)
        shown > 0 && (shown * 2 >= r.size || shown * 2 >= viewport)
    }.map { it.index }.toSet()
}

/** Call time as m:ss, or h:mm:ss past an hour. */
fun formatElapsed(ms: Long): String {
    val s = (ms.coerceAtLeast(0) / 1000)
    val h = s / 3600
    val m = (s % 3600) / 60
    val sec = s % 60
    return if (h > 0) String.format(Locale.ROOT, "%d:%02d:%02d", h, m, sec) else String.format(Locale.ROOT, "%d:%02d", m, sec)
}

private val clockFormat = DateTimeFormatter.ofPattern("HH:mm")
private val dayClockFormat = DateTimeFormatter.ofPattern("d.M. HH:mm")

/** An ISO time as HH:mm in [zone] (with the date when it isn't [today]); the raw text if it doesn't parse. */
fun formatAt(iso: String, zone: ZoneId = ZoneId.systemDefault(), today: java.time.LocalDate = java.time.LocalDate.now(zone)): String =
    runCatching {
        val t = OffsetDateTime.parse(iso).atZoneSameInstant(zone)
        if (t.toLocalDate() == today) clockFormat.format(t) else dayClockFormat.format(t)
    }.getOrDefault(iso)

/** The second line of a session row: where · machine · agent, the parts that exist. */
fun sessionDetail(line: LineInfo): String =
    listOfNotNull(line.where ?: line.subtitle, line.machine, line.agent).filter { it.isNotBlank() }.joinToString(" · ")
