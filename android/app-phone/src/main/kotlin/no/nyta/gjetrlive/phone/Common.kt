// Pieces several screens share.
package no.nyta.gjetrlive.phone

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Call
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlin.math.abs
import no.nyta.gjetrlive.core.CallPhase
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.core.LinkState
import no.nyta.gjetrlive.core.CallView
import no.nyta.gjetrlive.phone.theme.GjScaled

@Composable
fun linkLabel(state: ClientState, address: String): String {
    val host = state.host?.name ?: address
    return when (state.link) {
        LinkState.UP -> stringResource(R.string.link_up, host)
        LinkState.CONNECTING -> stringResource(R.string.link_connecting, host)
        LinkState.DOWN -> stringResource(R.string.link_down, host)
    }
}

/** The endpoint field and its button; used when unpaired and in settings. */
@Composable
fun PairForm(onPair: (String) -> Boolean, title: Boolean = true) {
    var text by remember { mutableStateOf("") }
    var bad by remember { mutableStateOf(false) }
    Column {
        if (title) {
            Text(stringResource(R.string.pair_title), style = MaterialTheme.typography.headlineSmall)
            Spacer(Modifier.height(8.dp))
        }
        Text(stringResource(R.string.pair_help), style = MaterialTheme.typography.bodyMedium)
        Spacer(Modifier.height(12.dp))
        OutlinedTextField(
            value = text, onValueChange = { text = it; bad = false }, modifier = Modifier.fillMaxWidth(),
            label = { Text(stringResource(R.string.pair_endpoint)) }, isError = bad, singleLine = true,
            supportingText = if (bad) ({ Text(stringResource(R.string.pair_bad)) }) else null,
        )
        Spacer(Modifier.height(8.dp))
        Button(shape = GjScaled.pill, onClick = { bad = !onPair(text); if (!bad) text = "" }, enabled = text.isNotBlank()) { Text(stringResource(R.string.pair_action)) }
    }
}

/** A top bar with a back arrow; the outer Scaffold already pads for the status bar. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BackBar(title: String, subtitle: String? = null, onBack: () -> Unit, actions: @Composable RowScope.() -> Unit = {}) {
    TopAppBar(
        title = {
            Column {
                Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis)
                subtitle?.takeIf { it.isNotBlank() }?.let {
                    Text(it, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        },
        navigationIcon = {
            IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back)) }
        },
        actions = actions,
        windowInsets = WindowInsets(0),
    )
}

@Composable
fun CallIconButton(enabled: Boolean, onClick: () -> Unit) {
    IconButton(onClick = onClick, enabled = enabled) {
        Icon(Icons.Filled.Call, contentDescription = stringResource(R.string.call), tint = if (enabled) MaterialTheme.colorScheme.primary else Color.Unspecified)
    }
}

/** m:ss since [since] (wall clock), ticking each second; null when there is no start. */
@Composable
fun rememberElapsed(since: Long?): String? {
    if (since == null) return null
    val now by produceState(System.currentTimeMillis(), since) {
        while (true) {
            value = System.currentTimeMillis()
            delay(1_000)
        }
    }
    return formatElapsed(now - since)
}

/** [title] names what a parked call waits for (design 06). */
@Composable
fun callStatus(call: CallView, title: String = call.lineId): String = when {
    call.phase == CallPhase.STARTING -> stringResource(R.string.call_starting)
    call.phase == CallPhase.CONNECTING -> stringResource(R.string.call_connecting)
    call.held -> stringResource(R.string.call_held)
    call.phase == CallPhase.PARKED -> stringResource(R.string.call_parked, title)
    call.phase == CallPhase.RESUMING -> stringResource(R.string.call_resuming)
    call.muted -> stringResource(R.string.call_muted)
    else -> stringResource(R.string.call_active)
}

/** Parked or on the way back: the time since connecting says nothing then. */
val CallView.parked: Boolean get() = phase == CallPhase.PARKED || phase == CallPhase.RESUMING

// ---------- edge swipes ----------

/**
 * How far in from each edge a swipe that opens a side panel may start. Under gesture navigation the outermost
 * ~24 dp are the system's back gesture, so what is left to hit is 40 dp.
 */
val EDGE_ZONE = 64.dp
/** How far it has to go inward before the panel opens. */
val EDGE_OPEN_AFTER = 48.dp

/**
 * Swipes that open the side panels: a sideways drag inward from an edge zone ([EDGE_ZONE]), the workspace from
 * the left and the agents from the right. A drag that starts between the zones is the content's, so code and
 * tables scroll sideways and text is selected there; the frame cannot see what in a web page scrolls. With
 * [anywhere] a drag from anywhere opens one, as on the call screen and in settings.
 *
 * It is watched in the Main pass, after content that has claimed the drag. Over a terminal ([overTerminal]),
 * whose own drags would otherwise win, it is watched in the Initial pass, before the content sees it. Either way
 * it is consumed once taken, and the panel opens once the drag has gone [EDGE_OPEN_AFTER] inward; taps, vertical
 * drags and drags after a long press (text selection, [SWIPE_REST_MS]) are left alone, in the zones too. Only
 * the panels in [sides] open (a docked panel does not, #10); a drag toward another is left to the content.
 */
@Composable
fun Modifier.edgeSwipes(
    enabled: Boolean = true,
    anywhere: Boolean = false,
    overTerminal: Boolean = false,
    sides: Set<DrawerSide> = DrawerSide.entries.toSet(),
    onOpen: (DrawerSide) -> Unit,
): Modifier {
    val open by rememberUpdatedState(onOpen)
    if (!enabled || sides.isEmpty()) return this
    return pointerInput(anywhere, overTerminal, sides) {
        val zone = EDGE_ZONE.toPx()
        val threshold = EDGE_OPEN_AFTER.toPx()
        val slop = viewConfiguration.touchSlop
        val pass = if (overTerminal) PointerEventPass.Initial else PointerEventPass.Main
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false, pass = pass)
            val edge = edgeSideAt(down.position.x, size.width.toFloat(), zone)?.takeIf { it in sides }
            if (edge == null && !anywhere) return@awaitEachGesture
            var side: DrawerSide? = edge
            var dx = 0f
            var dy = 0f
            var taken = false
            while (true) {
                val change = awaitPointerEvent(pass).changes.firstOrNull { it.id == down.id } ?: break
                if (!change.pressed) break
                // A drag the content claimed (a row scrolling sideways) is the content's.
                if (!overTerminal && !taken && change.isConsumed) break
                val d = change.positionChange()
                dx += d.x
                dy += d.y
                if (!taken) {
                    if (abs(dy) > slop && abs(dy) > abs(dx)) break // a vertical drag: the content's
                    if (abs(dx) > slop) {
                        // A press that rested first is a long press: selecting text in the page, not a swipe.
                        if (restedTooLongToSwipe(change.uptimeMillis - down.uptimeMillis)) break
                        val s = side ?: swipeSide(dx)
                        val inward = if (s == DrawerSide.WORKSPACE) dx > 0 else dx < 0
                        if (!inward || s !in sides) break // outward from an edge, or toward a docked panel: not ours
                        side = s
                        taken = true
                    }
                }
                val s = side
                if (taken && s != null) {
                    change.consume()
                    if (edgeSwipeOpens(dx, s, threshold)) {
                        open(s)
                        // Swallow the rest of this touch.
                        do {
                            val rest = awaitPointerEvent(pass)
                            rest.changes.forEach { it.consume() }
                        } while (rest.changes.any { it.pressed })
                        break
                    }
                }
            }
        }
    }
}
