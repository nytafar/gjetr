// A terminal in the middle (spec 04, ch. 2-3): the live stream through the chosen renderer, «Bare se»
// (observer) or active viewer (the default: the agent reflows to the phone's width), the key rail in
// key mode and the write field (line.send) in write mode on agent lines. `term.looking` while it is in
// the middle with the app in front; the stream is detached while the app is in the background.
// Against a host without `term` (older host) a callable line falls back to `line.read` every 2 s.
package no.nyta.gjetrlive.phone

import android.content.res.Configuration
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.awaitCancellation
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.core.Feature
import no.nyta.gjetrlive.core.LineInfo
import no.nyta.gjetrlive.core.LineKind
import no.nyta.gjetrlive.core.LineState
import no.nyta.gjetrlive.core.LinkState
import no.nyta.gjetrlive.core.TermStreamState
import no.nyta.gjetrlive.core.TermStreams

@Composable
fun TerminalPane(client: CallClient, state: ClientState, addr: String?, lineId: String?) {
    val termEnabled = Feature.TERM.wire in state.hostFeatures
    if (addr == null || !termEnabled) {
        if (lineId != null) {
            ScreenPollPane(client, state, lineId, notice = if (addr != null && state.link == LinkState.UP) stringResource(R.string.term_unsupported) else null)
        } else {
            Box(Modifier.fillMaxSize().padding(16.dp)) { Text(stringResource(R.string.pick_something)) }
        }
        return
    }
    LiveTerminal(client, state, addr, lineId)
}

@Composable
private fun LiveTerminal(client: CallClient, state: ClientState, addr: String, lineId: String?) {
    val graph = LocalContext.current.graph
    val engine by graph.settings.engine.collectAsState()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val term = state.workspace?.term(addr)
    val callable = lineId ?: term?.lineId

    var observe by rememberSaveable(addr) { mutableStateOf(false) }
    // Write mode (line.send) for agents with a line; key mode for shells or after a tap in the terminal.
    var keysMode by rememberSaveable(addr) { mutableStateOf(callable == null) }
    var showKeyboard by remember(addr) { mutableStateOf(false) }
    var grid by remember(addr, engine) { mutableStateOf<Pair<Int, Int>?>(null) }
    var stream by remember(addr, engine) { mutableStateOf<TermStreams.TermStream?>(null) }
    var keys by remember(addr, engine) { mutableStateOf<TerminalKeys?>(null) }
    val latches = remember(addr) { KeyLatches() }

    // In the middle with the app in front (RESUMED needs the screen on): herdr.seen follows (spec 04, 4.3).
    LaunchedEffect(client, addr) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            client.setLooking(addr, true)
            try {
                awaitCancellation()
            } finally {
                client.setLooking(addr, false)
            }
        }
    }

    // Attach once the renderer knows the phone's grid; detach in the background.
    val hasGrid = grid != null
    LaunchedEffect(client, addr, engine, hasGrid) {
        if (!hasGrid) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            val (cols, rows) = grid ?: return@repeatOnLifecycle
            val s = client.terms.open(addr, cols, rows, observe)
            stream = s
            try {
                awaitCancellation()
            } finally {
                s.close()
                stream = null
            }
        }
    }
    LaunchedEffect(stream, observe) { stream?.setObserve(observe) }

    val streamState = stream?.state?.collectAsState()?.value
    val hardwareKeyboard = LocalConfiguration.current.let {
        it.keyboard != Configuration.KEYBOARD_NOKEYS && it.hardKeyboardHidden == Configuration.HARDKEYBOARDHIDDEN_NO
    }

    Column(Modifier.fillMaxSize()) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                streamNotice(streamState) ?: "",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                modifier = Modifier.weight(1f),
            )
            FilterChip(selected = observe, onClick = { observe = !observe }, label = { Text(stringResource(R.string.observe_only)) })
            if (callable != null && !observe) {
                FilterChip(
                    selected = keysMode,
                    onClick = { keysMode = !keysMode; showKeyboard = keysMode },
                    label = { Text(stringResource(if (keysMode) R.string.keys_mode else R.string.write_mode)) },
                )
            }
        }
        // Clipped: the Ghostty view clips to its grid, not to its own bounds, and sizes the grid for the
        // height it predicts during a keyboard transition, so without this it can paint over the rows
        // below (which still take the touches). Compose does not clip an AndroidView by itself.
        Box(Modifier.weight(1f).fillMaxWidth().clipToBounds().background(Color(0xFF101010))) {
            TerminalSurface(
                engine,
                TerminalProps(
                    stream = stream,
                    observe = observe,
                    remoteSize = term?.size,
                    keyboard = keysMode,
                    showKeyboard = keysMode && showKeyboard,
                    latches = latches,
                    onGrid = { cols, rows ->
                        grid = cols to rows
                        stream?.resize(cols, rows)
                    },
                    onKeys = { keys = it },
                    onTap = {
                        if (!observe) {
                            keysMode = true
                            showKeyboard = true
                        }
                    },
                ),
                Modifier.fillMaxSize(),
            )
        }
        when {
            observe -> Unit
            keysMode && !hardwareKeyboard -> KeyBar(
                latches = latches,
                keys = keys,
                claude = term?.agent == "claude-code",
                keyboardShown = showKeyboard,
                onToggleKeyboard = { showKeyboard = !showKeyboard },
            )
            !keysMode && callable != null -> {
                val line = state.lines.firstOrNull { it.id == callable }
                    ?: LineInfo(callable, LineKind.SESSION, term?.let(no.nyta.gjetrlive.core.AgentList::displayName) ?: addr, state = LineState.IDLE, unheard = 0)
                SendField(client, line, enabled = state.link == LinkState.UP)
            }
        }
    }
}

@Composable
private fun streamNotice(s: TermStreamState?): String? = when (s) {
    null, TermStreamState.Attaching -> stringResource(R.string.term_attaching)
    TermStreamState.Waiting -> stringResource(R.string.term_waiting)
    is TermStreamState.Closed -> stringResource(R.string.term_closed, s.reason)
    is TermStreamState.Failed -> stringResource(R.string.term_failed, s.code)
    is TermStreamState.Live, TermStreamState.Detached -> null
}
