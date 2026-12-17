// The new frame's rules without Compose in them (design 07, F3a), so they have unit tests: what the voice
// strip says, whether it leads elsewhere, the counts in the bar's pill, and who takes a drag that starts on
// a panel. Where the panels go and how wide is the layout policy's (FrameLayout.kt).
package no.nyta.gjetrlive.phone.frame

import no.nyta.gjetrlive.core.AgentRow
import no.nyta.gjetrlive.core.CallPhase
import no.nyta.gjetrlive.core.CallView
import no.nyta.gjetrlive.core.Caption
import no.nyta.gjetrlive.core.LineActivity
import no.nyta.gjetrlive.core.LineInfo
import no.nyta.gjetrlive.core.LineOrder
import no.nyta.gjetrlive.core.Role
import no.nyta.gjetrlive.core.Term
import no.nyta.gjetrlive.core.TermAttention
import no.nyta.gjetrlive.phone.hybrid.DragOwner
import no.nyta.gjetrlive.phone.hybrid.dragOwner
import no.nyta.gjetrlive.phone.shell.ZoneRect

/**
 * A voice session's state as the strip says it (design 07 §3c: "{ mode, state, line, time, caption }").
 * Today the mode is always the live call; reading aloud and dictation will add their own states.
 */
enum class VoiceState { RINGING, LISTENING, SPEAKING, MUTED, HOLD, PARKED }

/** The call's state for the strip: ringing until it is up, then hold, parked, muted, and who is talking. */
fun voiceState(call: CallView, captions: List<Caption>): VoiceState = when {
    call.phase == CallPhase.STARTING || call.phase == CallPhase.CONNECTING -> VoiceState.RINGING
    call.held -> VoiceState.HOLD
    call.phase == CallPhase.PARKED || call.phase == CallPhase.RESUMING -> VoiceState.PARKED
    call.muted -> VoiceState.MUTED
    captions.lastOrNull { it.lineId == call.lineId }?.let { it.role == Role.ASSISTANT && !it.final } == true -> VoiceState.SPEAKING
    else -> VoiceState.LISTENING
}

/** The caption to show under the strip: the newest one on the call's line, while it is still being said. */
fun liveCaption(call: CallView, captions: List<Caption>): Caption? = captions.lastOrNull { it.lineId == call.lineId }

/** The strip leads to the call's line when the middle shows something else (an arrow, and a tap goes there). */
fun voiceElsewhere(call: CallView, focused: LineInfo?): Boolean = focused?.id != call.lineId

/** The bar's pill: how many need the user (blocked, errors among them) and how many finished unseen. */
data class WaitCounts(val blocked: Int, val done: Int) {
    val any: Boolean get() = blocked > 0 || done > 0
}

fun waitCounts(rows: List<AgentRow>): WaitCounts {
    val agents = rows.filter { !it.isCos && it.attention != null }
    return WaitCounts(agents.count { it.attention == TermAttention.BLOCKED }, agents.count { it.attention == TermAttention.DONE })
}

/** A row's state as the chrome draws it (the pages' `state`): error when the agent reported one. */
enum class RowLook { BLOCKED, ERROR, DONE, WORKING, IDLE }

fun rowLook(t: Term): RowLook = when {
    t.status?.state == "error" -> RowLook.ERROR
    else -> when (t.attention) {
        TermAttention.BLOCKED -> RowLook.BLOCKED
        TermAttention.DONE -> RowLook.DONE
        TermAttention.WORKING -> RowLook.WORKING
        TermAttention.IDLE -> RowLook.IDLE
    }
}

fun rowLook(i: no.nyta.gjetrlive.core.TermInfo3): RowLook = when {
    i.error -> RowLook.ERROR
    else -> when (i.attention) {
        TermAttention.BLOCKED -> RowLook.BLOCKED
        TermAttention.DONE -> RowLook.DONE
        TermAttention.WORKING -> RowLook.WORKING
        TermAttention.IDLE -> RowLook.IDLE
    }
}

fun rowLook(line: LineInfo): RowLook = when (LineOrder.effectiveActivity(line)) {
    LineActivity.WAITING -> RowLook.BLOCKED
    LineActivity.WORKING -> RowLook.WORKING
    LineActivity.DONE -> RowLook.DONE
    LineActivity.IDLE, null -> RowLook.IDLE
}

/**
 * Who takes a drag that started at ([x], [y]) on an open panel: the page's own [zones] (a chip row that
 * scrolls, in its CSS pixels, at [scale] device pixels each from the page's origin ([originX], [originY]))
 * keep every drag; elsewhere [dragOwner] decides, the panel closing [toward] its edge.
 */
fun panelDragOwner(
    x: Float,
    y: Float,
    dx: Float,
    dy: Float,
    slop: Float,
    toward: Float,
    zones: List<ZoneRect>,
    originX: Float,
    originY: Float,
    scale: Float,
): DragOwner {
    if (inZones(x, y, zones, originX, originY, scale)) return DragOwner.CONTENT
    return dragOwner(dx, dy, slop, toward)
}

fun inZones(x: Float, y: Float, zones: List<ZoneRect>, originX: Float, originY: Float, scale: Float): Boolean {
    if (scale <= 0f) return false
    val px = (x - originX) / scale
    val py = (y - originY) / scale
    return zones.any { it.contains(px, py) }
}
