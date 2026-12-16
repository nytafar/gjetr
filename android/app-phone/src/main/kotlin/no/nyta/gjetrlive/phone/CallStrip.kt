// The call strip on top (spec 04, ch. 2), always there. Ported from Happy's call bar (MIT,
// github.com/slopus/happy, packages/happy-android/app/src/main/kotlin/com/slopus/happy/ui/call/CallBar.kt:
// `CallBarSpec.height`, `CallFrame` at :160-173 and :224-266): the strip takes the status bar's place and
// a row past it, grows and shrinks with a 0.3 s ease-in-out, and the content under it is laid out below
// with the status bar's inset consumed, so the top field moves down rather than being covered.
//
// Without a call it is narrow: the line in the middle (or CoS) · Ring (long press picks the line) ·
// "N waiting". In a call: line · time · mute · hold · audio route · hang up, and one line of captions;
// a tap opens the full call screen.
package no.nyta.gjetrlive.phone

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Call
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.max
import androidx.compose.ui.unit.min
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.CallPhase
import no.nyta.gjetrlive.core.ResumeWhy
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.core.LineInfo
import no.nyta.gjetrlive.core.LineOrder
import no.nyta.gjetrlive.core.LineSort
import no.nyta.gjetrlive.core.LinkState

/** Sizes and motion (Happy's `CallBarSpec`). */
object CallStripSpec {
    /** The strip's row under the status bar, without a call and in one. */
    val idleRow = 40.dp
    val callRow = 48.dp
    val captionRow = 20.dp
    val minHeight = 48.dp
    const val MOTION_MS = 300
    val easing = CubicBezierEasing(0.42f, 0f, 0.58f, 1f)

    fun height(statusTop: Dp, inCall: Boolean): Dp =
        max(statusTop + if (inCall) callRow + captionRow else idleRow, minHeight)
}

/**
 * The window under the strip: the strip slides to its height from the top, and [content] goes below it
 * with the status bar's inset consumed (Happy's `CallFrame`).
 */
@Composable
fun CallFrame(inCall: Boolean, strip: @Composable () -> Unit, content: @Composable () -> Unit) {
    val statusTop = with(LocalDensity.current) { WindowInsets.statusBars.getTop(this).toDp() }
    val target = CallStripSpec.height(statusTop, inCall)
    val shown by animateDpAsState(target, tween(CallStripSpec.MOTION_MS, easing = CallStripSpec.easing), label = "call-strip")
    Column(Modifier.fillMaxSize()) {
        Box(Modifier.fillMaxWidth().height(shown)) { strip() }
        Box(Modifier.weight(1f).fillMaxWidth().consumeWindowInsets(PaddingValues(top = min(shown, statusTop)))) { content() }
    }
}

/** The strip's content. [focused] is the line in the middle, or null (then Ring calls CoS). */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun CallStrip(
    client: CallClient,
    state: ClientState,
    focused: LineInfo?,
    waiting: Int,
    onDial: (LineInfo) -> Unit,
    onOpenCall: () -> Unit,
    onOpenAgents: () -> Unit,
) {
    val graph = LocalContext.current.graph
    val scope = rememberCoroutineScope()
    val call = state.call
    val colors = MaterialTheme.colorScheme
    val bg by animateColorAsState(
        when {
            call == null -> colors.surfaceContainerHigh
            call.held -> colors.secondaryContainer
            call.muted -> colors.tertiaryContainer
            else -> colors.primaryContainer
        },
        tween(CallStripSpec.MOTION_MS),
        label = "call-strip-bg",
    )
    val statusTop = with(LocalDensity.current) { WindowInsets.statusBars.getTop(this).toDp() }
    Surface(color = bg, modifier = Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize().padding(top = statusTop, start = 12.dp, end = 4.dp), verticalArrangement = androidx.compose.foundation.layout.Arrangement.Center) {
            if (call == null) {
                val target = focused ?: assistTarget(state.lines)
                var picking by remember { mutableStateOf(false) }
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        target?.title ?: "",
                        style = MaterialTheme.typography.titleSmall,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    if (waiting > 0) {
                        TextButton(onClick = onOpenAgents) {
                            Text(pluralStringResource(R.plurals.waiting_count, waiting, waiting), color = colors.error, fontWeight = FontWeight.SemiBold)
                        }
                    }
                    Box {
                        Row(
                            Modifier
                                .background(colors.primary, RoundedCornerShape(50))
                                .combinedClickable(
                                    enabled = state.link == LinkState.UP && target != null,
                                    onClickLabel = stringResource(R.string.call),
                                    onLongClickLabel = stringResource(R.string.pick_line),
                                    onClick = { target?.let(onDial) },
                                    onLongClick = { picking = true },
                                )
                                .padding(horizontal = 14.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(Icons.Filled.Call, contentDescription = null, tint = colors.onPrimary)
                            Text(" " + stringResource(R.string.call), color = colors.onPrimary, style = MaterialTheme.typography.labelLarge)
                        }
                        DropdownMenu(expanded = picking, onDismissRequest = { picking = false }) {
                            val arranged = LineOrder.arrange(state.lines, null, LineSort.STATE)
                            for (line in arranged.pinned + arranged.rest) {
                                DropdownMenuItem(text = { Text(line.title) }, onClick = { picking = false; onDial(line) })
                            }
                        }
                    }
                }
            } else {
                val connectedAt by graph.connectedAt.collectAsState()
                val surface by graph.surface.collectAsState()
                val title = state.lines.firstOrNull { it.id == call.lineId }?.title ?: call.lineId
                val elapsed = rememberElapsed(connectedAt)
                val status = if (call.parked) callStatus(call, title) else elapsed ?: callStatus(call, title)
                Row(
                    Modifier.fillMaxWidth().height(CallStripSpec.callRow).clickable(
                        onClickLabel = stringResource(if (call.phase == CallPhase.PARKED) R.string.resume_call else R.string.open_call),
                    ) {
                        // A tap on a parked call brings the voice back (design 06) as well as opening it.
                        if (call.phase == CallPhase.PARKED) scope.launch { client.resume(ResumeWhy.TAP) }
                        onOpenCall()
                    },
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f)) {
                        Text(title, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(if (call.held) stringResource(R.string.call_held) + " · " + status else status, style = MaterialTheme.typography.bodySmall)
                    }
                    TextButton(onClick = { client.setMuted(!call.muted) }) { Text(stringResource(if (call.muted) R.string.unmute else R.string.mute)) }
                    TextButton(onClick = { client.setHeld(!call.held) }) { Text(stringResource(if (call.held) R.string.resume else R.string.hold)) }
                    surface?.let { s ->
                        val routes by s.routes.collectAsState()
                        if (routes.available.size > 1) {
                            TextButton(onClick = {
                                val i = routes.available.indexOfFirst { it.identifier == routes.current?.identifier }
                                s.requestRoute(routes.available[(i + 1) % routes.available.size])
                            }) { Text(routes.current?.name?.toString() ?: stringResource(R.string.route), maxLines = 1) }
                        }
                    }
                    IconButton(onClick = { scope.launch { client.hangUp("user") } }) {
                        Icon(Icons.Filled.Call, contentDescription = stringResource(R.string.hang_up), tint = colors.error)
                    }
                }
                val caption = state.captions.lastOrNull { it.lineId == call.lineId }
                Text(
                    caption?.let { (if (it.role == no.nyta.gjetrlive.core.Role.USER) stringResource(R.string.caption_you) + ": " else "") + it.text } ?: "",
                    style = MaterialTheme.typography.bodySmall,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.fillMaxWidth().height(CallStripSpec.captionRow).wrapContentHeight(),
                )
            }
        }
    }
}
