// What the main screen's two frames share (Classic, AppScaffold.kt; New, NewScaffold.kt): what is in the
// middle, the middles before it and the panel it was picked from (for Back), and the intents that move it
// (a notification, the call notification, the assistant).
package no.nyta.gjetrlive.phone

import android.widget.Toast
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.CallPhase
import no.nyta.gjetrlive.core.LinkState
import no.nyta.gjetrlive.core.ResumeWhy

/** The middle and how the user got there. Kept across rotation (saveable). */
@Stable
class MainNav internal constructor(
    private val saved: MutableState<String?>,
    private val past: MutableState<List<String>>,
    private val picked: MutableState<DrawerSide?>,
) {
    /** CoS when nothing else was picked; set by [rememberMainNav] each composition. */
    internal var home: Center? = null
    /** Runs after [show] moved the middle (the frames close their panels). */
    internal var onShow: () -> Unit = {}

    val center: Center? get() = Center.decode(saved.value) ?: home
    /** The panel the middle was picked from, if any. */
    val from: DrawerSide? get() = picked.value
    val history: List<Center> get() = past.value.mapNotNull(Center::decode)

    /** Puts [c] in the middle, from the panel [side] when it was picked there. */
    fun show(c: Center?, side: DrawerSide? = null) {
        c ?: return
        val now = center
        if (now != null && now != c) past.value = pushHistory(past.value, now.encode())
        picked.value = side
        saved.value = c.encode()
        onShow()
    }

    /** Back to [c], dropping it from the history when it was the last one there. */
    fun backTo(c: Center) {
        past.value = past.value.dropLast(1).takeIf { past.value.lastOrNull()?.let(Center::decode) == c } ?: past.value
        picked.value = null
        saved.value = c.encode()
    }

    /** The same middle under a new address (its terminal moved): no history entry, the panel kept. */
    fun replace(c: Center) {
        saved.value = c.encode()
    }

    /** The panel is reopened: the middle no longer counts as picked from it. */
    fun forgetPanel() {
        picked.value = null
    }
}

@Composable
fun rememberMainNav(home: Center?, onShow: () -> Unit): MainNav {
    val saved = rememberSaveable { mutableStateOf<String?>(null) }
    val past = rememberSaveable { mutableStateOf(listOf<String>()) }
    val picked = rememberSaveable { mutableStateOf<DrawerSide?>(null) }
    val nav = remember { MainNav(saved, past, picked) }
    nav.home = home
    nav.onShow = onShow
    return nav
}

/**
 * Whether [request] waits for the main screen while the screen on top is [route]: the main screen takes every
 * request but the usage page's, so any other screen makes way for it. No route yet: the main screen is coming.
 */
internal fun opensMainFirst(request: UiRequest, route: String?): Boolean =
    request !is UiRequest.OpenUsage && route != null && route != Screens.MAIN

/** Intents: a notification opens a line or a terminal, the call notification the call, the assistant calls CoS. */
@Composable
fun HandleUiRequests(
    client: CallClient,
    dialer: Dialer,
    requests: StateFlow<UiRequest?>,
    consumed: (UiRequest) -> Unit,
    onOpenCall: () -> Unit,
    show: (Center, UiRequest) -> Unit,
) {
    val context = LocalContext.current
    val graph = context.graph
    val currentDialer by rememberUpdatedState(dialer)
    val currentShow by rememberUpdatedState(show)
    val currentOpenCall by rememberUpdatedState(onOpenCall)
    LaunchedEffect(requests, client) {
        requests.filterNotNull().collect { r ->
            // The usage page is a screen of its own: PhoneNav's Main opens it and consumes the request, so
            // leave it standing here (consuming it first would hide it from Main).
            if (r is UiRequest.OpenUsage) return@collect
            consumed(r)
            when (r) {
                is UiRequest.OpenCall -> client.state.value.call?.let { call ->
                    // The call notification's tap on a parked call brings the voice back (design 06).
                    if (call.phase == CallPhase.PARKED) launch { client.resume(ResumeWhy.TAP) }
                    currentOpenCall()
                }
                is UiRequest.OpenLine -> {
                    // On a cold start the lines arrive with welcome; the kind picks the middle.
                    withTimeoutOrNull(5_000) { client.state.first { s -> s.lines.any { it.id == r.lineId } } }
                    currentShow(Center.ofLine(r.lineId, client.state.value), r)
                }
                is UiRequest.OpenTerm -> currentShow(Center.Terminal(r.addr, r.lineId), r)
                is UiRequest.OpenUsage -> Unit
                is UiRequest.DialLine -> {
                    val line = withTimeoutOrNull(5_000) { client.state.first { s -> s.lines.any { it.id == r.lineId } } }
                        ?.lines?.firstOrNull { it.id == r.lineId }
                    if (line != null) currentDialer.dial(line)
                }
                is UiRequest.Assist -> when {
                    client.state.value.call != null -> currentOpenCall()
                    graph.settings.assist.value == AssistAction.OPEN_APP -> Unit
                    else -> {
                        val ready = withTimeoutOrNull(10_000) {
                            client.state.first { it.link == LinkState.UP && assistTarget(it.lines) != null }
                        }
                        val target = ready?.let { assistTarget(it.lines) }
                        if (target != null) currentDialer.dial(target)
                        else Toast.makeText(context, R.string.assist_no_cos, Toast.LENGTH_LONG).show()
                    }
                }
            }
        }
    }
}
