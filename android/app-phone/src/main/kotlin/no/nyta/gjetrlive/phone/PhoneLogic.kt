// Small pure pieces of the phone UI, kept out of Compose so they have unit tests.
package no.nyta.gjetrlive.phone

import no.nyta.gjetrlive.core.ClientState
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

/** What is in the middle: a CoS line, or another session (by address, by line, or both). */
sealed interface Center {
    data class Cos(val lineId: String) : Center
    data class Terminal(val addr: String?, val lineId: String?) : Center {
        init { require(addr != null || lineId != null) { "a terminal needs an address or a line" } }
    }

    /** One string, for rememberSaveable. */
    fun encode(): String = when (this) {
        is Cos -> "cos\u0000$lineId"
        is Terminal -> "term\u0000${addr.orEmpty()}\u0000${lineId.orEmpty()}"
    }

    companion object {
        fun decode(s: String?): Center? {
            val p = s?.split('\u0000') ?: return null
            return when {
                p.size == 2 && p[0] == "cos" && p[1].isNotEmpty() -> Cos(p[1])
                p.size == 3 && p[0] == "term" && (p[1].isNotEmpty() || p[2].isNotEmpty()) -> Terminal(p[1].ifEmpty { null }, p[2].ifEmpty { null })
                else -> null
            }
        }

        /** Where a line leads: CoS stays on its line, while other sessions open by address when known. */
        fun ofLine(lineId: String, state: ClientState): Center {
            val line = state.lines.firstOrNull { it.id == lineId }
            if (line?.kind == LineKind.COS) return Cos(lineId)
            return Terminal(addrOfLine(lineId), lineId)
        }
    }
}

/** [center] with the line term.info names, when it has none of its own and [info] is its terminal's. */
fun withInfoLine(center: Center?, info: no.nyta.gjetrlive.core.TermInfo3?): Center? =
    if (center is Center.Terminal && center.lineId == null && info != null && info.addr == center.addr && info.lineId != null) center.copy(lineId = info.lineId)
    else center

/** The line the middle can be called on, if any (the call strip's Ring; else it rings CoS). */
fun focusedLine(center: Center?, state: ClientState): LineInfo? {
    val id = when (center) {
        is Center.Cos -> center.lineId
        is Center.Terminal -> center.lineId ?: center.addr?.let { a -> "hc:$a" }
        null -> null
    } ?: return null
    return state.lines.firstOrNull { it.id == id }
}

/** A workspace row or terminal notification for CoS should follow its line after the address changes. */
internal fun Center.Terminal.cosLine(state: ClientState, workspaceLines: Map<String, String>): Center.Cos? {
    val line = focusedLine(this, state)
        ?: state.lines.firstOrNull { it.id == workspaceLines[addr] }
    return line?.takeIf { it.kind == LineKind.COS }?.let { Center.Cos(it.id) }
}

/**
 * The Codex TUI on a CoS line, by its address now: the host puts the fused CoS's TUI on the CoS line in the
 * workspace (apps/host cosSession.ts). Null while there is none, and the pane keeps Native View and Messages.
 */
internal fun cosTerminalAddr(lineId: String, state: ClientState, workspaceLines: Map<String, String>): String? {
    val line = state.lines.firstOrNull { it.id == lineId }?.takeIf { it.kind == LineKind.COS } ?: return null
    return workspaceLines.entries.firstOrNull { it.value == line.id }?.key
}

/** The terminal of an hc line (`hc:<terminal>`, apps/host real.ts); null for another kind of line. */
fun addrOfLine(lineId: String): String? = lineId.removePrefix("hc:").takeIf { lineId.startsWith("hc:") && it.isNotEmpty() }

/**
 * Where the middle goes when its terminal ended but its line lives on in another terminal (`term.info`'s
 * movedTo): a Codex Gjetr started opens on its app-server terminal, and once its first turn starts the host
 * shows the agent's TUI on the same line and hides the server. Null: stay.
 */
fun movedTerminal(center: Center?, info: no.nyta.gjetrlive.core.TermInfo3?): Center.Terminal? {
    val c = center as? Center.Terminal ?: return null
    val i = info ?: return null
    if (c.addr != i.addr || i.live) return null
    val next = i.movedTo ?: return null
    return Center.Terminal(next, c.lineId ?: i.lineId)
}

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

enum class PaneView { MESSAGES, SESSION, TERMINAL }

/** Keep Messages available for the call transcript and unread results, even on a fused line. */
internal data class CosViews(val shown: PaneView, val switchTo: PaneView?, val offerMessages: Boolean)

internal fun cosViews(native: Boolean, terminal: Boolean, picked: PaneView?): CosViews {
    val shown = when {
        picked == PaneView.MESSAGES -> PaneView.MESSAGES
        picked == PaneView.TERMINAL -> if (terminal) PaneView.TERMINAL else PaneView.MESSAGES
        native -> PaneView.SESSION
        else -> PaneView.MESSAGES
    }
    val switchTo = when (shown) {
        PaneView.SESSION -> if (terminal) PaneView.TERMINAL else PaneView.MESSAGES
        PaneView.TERMINAL, PaneView.MESSAGES -> when {
            native -> PaneView.SESSION
            shown == PaneView.TERMINAL -> PaneView.MESSAGES
            terminal -> PaneView.TERMINAL
            else -> null
        }
    }
    return CosViews(shown, switchTo, offerMessages = shown != PaneView.MESSAGES && switchTo != PaneView.MESSAGES)
}

/** The two side panels: the workspace on the left, the agents on the right. */
enum class DrawerSide { WORKSPACE, AGENTS }

/** What Back does on the main screen with both drawers closed; null leaves it to the system. */
sealed interface BackStep {
    /** From an agent's Terminal tab to its native view. */
    data class ToSession(val addr: String) : BackStep
    /** Reopen the drawer the middle was picked from. */
    data class Reopen(val side: DrawerSide) : BackStep
    /** The middle before this one (or home, CoS, from a terminal with no history). */
    data class To(val center: Center) : BackStep
}

/**
 * Back from where the user is to where they came from: an agent's Terminal tab goes to its native view (when the
 * agent has one), then the drawer the middle was picked from, then the previous middle, and a
 * terminal with nothing before it goes home. On home with no history the system has it (leave the app).
 */
fun backStep(
    center: Center?,
    terminalTab: AgentTab?,
    sessionOffered: Boolean,
    from: DrawerSide?,
    history: List<Center>,
    home: Center?,
    /** The view the agent opens in (Settings → Views): Back goes to the native view only when the native view is where it starts. */
    defaultTab: AgentTab = AgentTab.SESSION,
): BackStep? = when {
    center is Center.Terminal && center.addr != null && terminalTab == AgentTab.TERMINAL && sessionOffered && defaultTab == AgentTab.SESSION -> BackStep.ToSession(center.addr)
    from != null -> BackStep.Reopen(from)
    history.isNotEmpty() -> BackStep.To(history.last())
    center is Center.Terminal && home != null && home != center -> BackStep.To(home)
    else -> null
}

/** The middles before this one, oldest first: [previous] added (not twice in a row), at most [max]. */
fun pushHistory(history: List<String>, previous: String, max: Int = 20): List<String> =
    (if (history.lastOrNull() == previous) history else history + previous).takeLast(max)

/** Which edge zone a touch at [x] starts in, on a screen [width] wide with zones [zone] wide; null for the middle. */
fun edgeSideAt(x: Float, width: Float, zone: Float): DrawerSide? = when {
    x <= zone -> DrawerSide.WORKSPACE
    x >= width - zone -> DrawerSide.AGENTS
    else -> null
}

/** The panel a sideways drag from the middle opens: rightward the workspace, leftward the agents. */
fun swipeSide(dx: Float): DrawerSide = if (dx > 0) DrawerSide.WORKSPACE else DrawerSide.AGENTS

/** A tab gets its own heading only when it holds more than one terminal; a lone one sits under the space. */
fun tabHeading(terms: Int): Boolean = terms > 1

/**
 * How long a finger may rest before it moves for its drag still to open or close a side panel. A swipe moves
 * at once; a press that rests first is a long press, and in a page it selects text, whose drag must stay the
 * page's. Under Android's long press (400 ms by default), well over the start of a swipe.
 */
const val SWIPE_REST_MS = 250L

/** Whether a drag that first moved [restedMs] after its press came too late to be a panel's swipe. */
fun restedTooLongToSwipe(restedMs: Long): Boolean = restedMs > SWIPE_REST_MS

/** Whether a drag of [dx] from the [side] edge has gone far enough inward to open that drawer. */
fun edgeSwipeOpens(dx: Float, side: DrawerSide, threshold: Float): Boolean =
    if (side == DrawerSide.WORKSPACE) dx >= threshold else -dx >= threshold

/** The line "Call" calls from a terminal in the middle: its line, when there is one and no call yet. */
fun terminalCallTarget(center: Center?, state: ClientState): LineInfo? =
    if (center is Center.Terminal && state.call == null) focusedLine(center, state) else null
