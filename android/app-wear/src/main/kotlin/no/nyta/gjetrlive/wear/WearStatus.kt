package no.nyta.gjetrlive.wear

import no.nyta.gjetrlive.core.CallPhase
import no.nyta.gjetrlive.core.Caption
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.core.LinkState

/** What the watch's single screen shows. */
enum class Screen { UNPAIRED, OFFLINE, LINES, CALLING, CONNECTING, IN_CALL }

fun screenFor(paired: Boolean, state: ClientState?): Screen {
    if (!paired || state == null) return Screen.UNPAIRED
    val call = state.call
    return when {
        call != null -> when (call.phase) {
            CallPhase.STARTING -> Screen.CALLING
            CallPhase.CONNECTING -> Screen.CONNECTING
            // The watch never asks to be parked (design 06); a parked call is still a call.
            CallPhase.ACTIVE, CallPhase.PARKED, CallPhase.RESUMING -> Screen.IN_CALL
        }
        state.link != LinkState.UP -> Screen.OFFLINE
        else -> Screen.LINES
    }
}

/** The newest caption of the call's line: the watch has room for one. */
fun lastCaption(state: ClientState): Caption? {
    val lineId = state.call?.lineId ?: return null
    return state.captions.lastOrNull { it.lineId == lineId }
}
