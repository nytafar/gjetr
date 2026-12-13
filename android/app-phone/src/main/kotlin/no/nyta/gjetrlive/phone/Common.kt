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
import androidx.compose.material3.Surface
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
import no.nyta.gjetrlive.core.LineActivity
import no.nyta.gjetrlive.core.LineInfo
import no.nyta.gjetrlive.core.LineOrder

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
        Button(onClick = { bad = !onPair(text); if (!bad) text = "" }, enabled = text.isNotBlank()) { Text(stringResource(R.string.pair_action)) }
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

/** The state tag of a line. «Venter» stands out: it needs Lasse. */
@Composable
fun ActivityBadge(line: LineInfo) {
    val activity = LineOrder.effectiveActivity(line)
    val colors = MaterialTheme.colorScheme
    val (label, bg, fg) = when (activity) {
        LineActivity.WAITING -> Triple(R.string.activity_waiting, colors.error, colors.onError)
        LineActivity.WORKING -> Triple(R.string.activity_working, colors.primaryContainer, colors.onPrimaryContainer)
        LineActivity.DONE -> Triple(R.string.activity_done, colors.tertiaryContainer, colors.onTertiaryContainer)
        LineActivity.IDLE -> Triple(R.string.activity_idle, colors.surfaceVariant, colors.onSurfaceVariant)
        null -> Triple(R.string.activity_offline, colors.surfaceVariant, colors.outline)
    }
    Surface(color = bg, contentColor = fg, shape = MaterialTheme.shapes.small) {
        Text(stringResource(label), style = MaterialTheme.typography.labelMedium, modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp))
    }
}

// ---------- edge swipes ----------

/** How far in from each edge a swipe that opens a side panel may start. */
val EDGE_ZONE = 40.dp
/** How far it has to go inward before the panel opens. */
val EDGE_OPEN_AFTER = 48.dp

/**
 * Edge swipes that open the side panels from any screen, also over a terminal, whose own drags would
 * otherwise win. The touch is watched in the Initial pass, before the content sees it: one that starts
 * in an edge zone and moves inward horizontally past the touch slop is taken (consumed, so the terminal
 * or a list lets go) and opens that side's panel once it has gone [EDGE_OPEN_AFTER]. Taps, vertical
 * drags and touches starting in the middle are left alone. Under gesture navigation the outermost
 * ~24 dp of each edge are the system's back gesture; the zone reaches past that.
 */
@Composable
fun Modifier.edgeSwipes(enabled: Boolean = true, onOpen: (DrawerSide) -> Unit): Modifier {
    val open by rememberUpdatedState(onOpen)
    if (!enabled) return this
    return pointerInput(Unit) {
        val zone = EDGE_ZONE.toPx()
        val threshold = EDGE_OPEN_AFTER.toPx()
        val slop = viewConfiguration.touchSlop
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            val side = edgeSideAt(down.position.x, size.width.toFloat(), zone) ?: return@awaitEachGesture
            var dx = 0f
            var dy = 0f
            var taken = false
            while (true) {
                val change = awaitPointerEvent(PointerEventPass.Initial).changes.firstOrNull { it.id == down.id } ?: break
                if (!change.pressed) break
                val d = change.positionChange()
                dx += d.x
                dy += d.y
                if (!taken) {
                    val inward = if (side == DrawerSide.WORKSPACE) dx > 0 else dx < 0
                    if (abs(dy) > slop && abs(dy) > abs(dx)) break // a vertical drag: the content's
                    if (abs(dx) > slop && !inward) break // outward: not ours
                    if (abs(dx) > slop) taken = true
                }
                if (taken) {
                    change.consume()
                    if (edgeSwipeOpens(dx, side, threshold)) {
                        open(side)
                        // Swallow the rest of this touch.
                        do {
                            val rest = awaitPointerEvent(PointerEventPass.Initial)
                            rest.changes.forEach { it.consume() }
                        } while (rest.changes.any { it.pressed })
                        break
                    }
                }
            }
        }
    }
}
