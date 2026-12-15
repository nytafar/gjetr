// The frame's layout policy (#10), ported from apps/ui/src/frame/layout.ts, which says why each rule is
// there: given the window and the reader's picks, where each side panel goes (docked beside the middle or
// sliding over it), how wide, what the middle keeps, and how settings is laid out. Pure, so it is tested
// against fixtures/frame/layout.json, the same cases the TypeScript reads. The Compose frame asks this and
// keeps no thresholds of its own; a change here is a change there first.
package no.nyta.gjetrlive.phone.frame

import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.roundToInt
import no.nyta.gjetrlive.phone.DrawerSide

/** The reader's picks: each panel's pin, the width each had when last docked (dp), and the panel docked last. */
data class FramePrefs(
    val dockWorkspace: Boolean = true,
    val dockAgents: Boolean = true,
    val widthWorkspace: Int = 320,
    val widthAgents: Int = 340,
    /** The panel docked most recently: it wins when there is room for only one. */
    val last: DrawerSide = DrawerSide.WORKSPACE,
) {
    fun dock(side: DrawerSide): Boolean = if (side == DrawerSide.WORKSPACE) dockWorkspace else dockAgents
    fun width(side: DrawerSide): Int = if (side == DrawerSide.WORKSPACE) widthWorkspace else widthAgents

    fun withDock(side: DrawerSide, on: Boolean): FramePrefs = if (side == DrawerSide.WORKSPACE) copy(dockWorkspace = on) else copy(dockAgents = on)
    fun withWidth(side: DrawerSide, dp: Int): FramePrefs = if (side == DrawerSide.WORKSPACE) copy(widthWorkspace = dp) else copy(widthAgents = dp)

    companion object {
        private val SIDE_WIRE = mapOf(DrawerSide.WORKSPACE to "workspace", DrawerSide.AGENTS to "agents")
        fun sideWire(side: DrawerSide): String = SIDE_WIRE.getValue(side)
        fun sideOf(wire: String): DrawerSide? = SIDE_WIRE.entries.firstOrNull { it.value == wire }?.key
    }

    /** Each value by name, as [with] reads it back (how PhoneSettings keeps them). */
    fun wires(): Map<String, String> = mapOf(
        "dockWorkspace" to dockWorkspace.toString(),
        "dockAgents" to dockAgents.toString(),
        "widthWorkspace" to widthWorkspace.toString(),
        "widthAgents" to widthAgents.toString(),
        "last" to sideWire(last),
    )

    /** These picks with [name] set to [value], or null for a name or value that is not one. */
    fun with(name: String, value: String): FramePrefs? = when (name) {
        "dockWorkspace" -> value.toBooleanStrictOrNull()?.let { copy(dockWorkspace = it) }
        "dockAgents" -> value.toBooleanStrictOrNull()?.let { copy(dockAgents = it) }
        "widthWorkspace" -> value.toIntOrNull()?.takeIf { it in FrameLimits.MIN_PANEL..FrameLimits.MAX_PANEL }?.let { copy(widthWorkspace = it) }
        "widthAgents" -> value.toIntOrNull()?.takeIf { it in FrameLimits.MIN_PANEL..FrameLimits.MAX_PANEL }?.let { copy(widthAgents = it) }
        "last" -> sideOf(value)?.let { copy(last = it) }
        else -> null
    }
}

/** layout.ts `LIMITS`, in dp. */
object FrameLimits {
    const val DOCK_FROM = 600
    const val MIN_MIDDLE = 320
    const val MIN_PANEL = 240
    const val MAX_PANEL = 480
    /** An overlaid panel: at most this wide, and always leaving a touch-wide sliver of the middle. */
    const val OVERLAY_MAX = 400
    const val OVERLAY_GUTTER = 48
    /** Where a dragged width settles when it comes near. */
    val SNAPS = listOf(280, 340, 420)
    const val SNAP_REACH = 16
}

/** Why a panel slides over the middle: its pin is off, the window is too narrow to dock, or the other panel won the room. */
enum class OverlayWhy(val wire: String) { OFF("off"), NARROW("narrow"), NO_ROOM("no-room") }

sealed interface PanelPlace {
    val width: Int

    data class Docked(override val width: Int) : PanelPlace
    data class Overlay(override val width: Int, val why: OverlayWhy) : PanelPlace
}

enum class SettingsTiers(val wire: String) { TWO_PANE("two-pane"), STACKED("stacked") }

data class FrameLayout(
    val workspace: PanelPlace,
    val agents: PanelPlace,
    /** What the middle keeps, in dp. */
    val middle: Int,
    /** Whether this window can dock at all (the pins do nothing when it cannot). */
    val canDock: Boolean,
    val settings: SettingsTiers,
) {
    fun place(side: DrawerSide): PanelPlace = if (side == DrawerSide.WORKSPACE) workspace else agents
    fun docked(side: DrawerSide): Boolean = place(side) is PanelPlace.Docked
}

/** A dragged width: clamped, and pulled onto a snap point when within reach. */
data class DragWidth(val width: Int, val snapped: Boolean)

fun dragWidth(width: Float): DragWidth {
    // Math.round in JavaScript rounds halves up; roundToInt does the same for positive widths.
    val w = width.roundToInt().coerceIn(FrameLimits.MIN_PANEL, FrameLimits.MAX_PANEL)
    val snap = FrameLimits.SNAPS.firstOrNull { abs(it - w) <= FrameLimits.SNAP_REACH }
    return if (snap == null) DragWidth(w, false) else DragWidth(snap, true)
}

/** The widest a docked panel can be dragged to now, with the other side as it is. */
fun maxDockWidth(windowWidth: Int, layout: FrameLayout, side: DrawerSide): Int {
    val other = layout.place(if (side == DrawerSide.WORKSPACE) DrawerSide.AGENTS else DrawerSide.WORKSPACE)
    val taken = if (other is PanelPlace.Docked) other.width else 0
    return (windowWidth - FrameLimits.MIN_MIDDLE - taken).coerceIn(FrameLimits.MIN_PANEL, FrameLimits.MAX_PANEL)
}

fun frameLayout(windowWidth: Int, prefs: FramePrefs): FrameLayout {
    val canDock = windowWidth >= FrameLimits.DOCK_FROM
    fun overlay(why: OverlayWhy) = PanelPlace.Overlay(minOf(FrameLimits.OVERLAY_MAX, windowWidth - FrameLimits.OVERLAY_GUTTER), why)
    if (!canDock) return FrameLayout(overlay(OverlayWhy.NARROW), overlay(OverlayWhy.NARROW), windowWidth, false, SettingsTiers.STACKED)

    val room = windowWidth - FrameLimits.MIN_MIDDLE
    fun want(side: DrawerSide): Int? = if (prefs.dock(side)) prefs.width(side).coerceIn(FrameLimits.MIN_PANEL, FrameLimits.MAX_PANEL) else null
    var ws = want(DrawerSide.WORKSPACE)
    var ag = want(DrawerSide.AGENTS)
    if (ws != null && ag != null && ws + ag > room) {
        // Both shrink by the same share of what each has above the minimum; if even that is too much, the
        // panel docked last is fitted alone and the other overlays.
        val over = ws + ag - room
        val give = ws + ag - 2 * FrameLimits.MIN_PANEL
        if (give >= over) {
            val keep = 1.0 - over.toDouble() / give
            ws = floor(FrameLimits.MIN_PANEL + (ws - FrameLimits.MIN_PANEL) * keep).toInt()
            ag = floor(FrameLimits.MIN_PANEL + (ag - FrameLimits.MIN_PANEL) * keep).toInt()
        } else if (prefs.last == DrawerSide.AGENTS) {
            ws = null
        } else {
            ag = null
        }
    }
    if (ws != null) ws = minOf(ws, room - (ag ?: 0))
    if (ag != null) ag = minOf(ag, room - (ws ?: 0))
    if (ws != null && ws < FrameLimits.MIN_PANEL) ws = null
    if (ag != null && ag < FrameLimits.MIN_PANEL) ag = null

    fun place(side: DrawerSide, w: Int?): PanelPlace = w?.let { PanelPlace.Docked(it) } ?: overlay(if (prefs.dock(side)) OverlayWhy.NO_ROOM else OverlayWhy.OFF)
    return FrameLayout(
        workspace = place(DrawerSide.WORKSPACE, ws),
        agents = place(DrawerSide.AGENTS, ag),
        middle = windowWidth - (ws ?: 0) - (ag ?: 0),
        canDock = true,
        settings = SettingsTiers.TWO_PANE,
    )
}

/** Which line a call is on, as far as where it sits goes: a Chief of Staff's, or an agent's own. */
enum class CallLine { CHIEF, AGENT }

/** Where a call's controls sit: in the pane (the voice strip over the bar), or on the line's row in the docked agents panel. */
enum class CallPlace(val wire: String) { PANE("pane"), AGENTS_PANEL("agents-panel") }

fun callPlace(layout: FrameLayout, line: CallLine): CallPlace =
    if (line == CallLine.CHIEF && layout.agents is PanelPlace.Docked) CallPlace.AGENTS_PANEL else CallPlace.PANE

/** What the pin in a panel's header offers. */
enum class PinOffer(val wire: String) { DOCK("dock"), UNDOCK("undock") }

/** What [side]'s pin offers now; null where the window cannot dock (no pin). */
fun pinOffer(layout: FrameLayout, side: DrawerSide): PinOffer? = when {
    !layout.canDock -> null
    layout.docked(side) -> PinOffer.UNDOCK
    else -> PinOffer.DOCK
}

/** The picks after a tap on [side]'s pin: undocked if shown docked; else docked and made the panel docked last. */
fun pin(prefs: FramePrefs, layout: FrameLayout, side: DrawerSide): FramePrefs = when (pinOffer(layout, side)) {
    null -> prefs
    PinOffer.UNDOCK -> prefs.withDock(side, false)
    PinOffer.DOCK -> prefs.withDock(side, true).copy(last = side)
}
