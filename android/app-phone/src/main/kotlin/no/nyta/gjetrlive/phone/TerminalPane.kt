// A terminal in the middle (spec 04, ch. 2-3; design 07 F4): the live stream through the chosen renderer as
// the active viewer (the agent reflows to the phone's width), and the key rail under it (TermRail.kt). It is
// a terminal you type into: the watch-only and write-field modes of before are gone. `term.looking` while
// it is in the middle with the app in front; the stream is detached while the app is in the background.
// Against a host without `term` (older host) a callable line falls back to `line.read` every 2 s.
package no.nyta.gjetrlive.phone

import android.content.res.Configuration
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import no.nyta.gjetrlive.phone.theme.GjScaled
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.awaitCancellation
import no.nyta.gjetrlive.phone.theme.LocalGjTheme
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.core.Feature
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

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun LiveTerminal(client: CallClient, state: ClientState, addr: String, lineId: String?) {
    val graph = LocalContext.current.graph
    val engine by graph.settings.engine.collectAsState()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val term = rememberTermInfo(addr)

    // The terminal is a terminal you type into (F4): no watch-only, no write field. The rail's key reads
    // the IME as it is, so it and a Back that put the keyboard away agree. The rail's key is a switch:
    // up, it puts the keyboard away and keeps it down, so touching the terminal to scroll or copy does not
    // bring it back; down, it brings it back and touches raise it again. Back puts it away for now only.
    val imeUp = WindowInsets.isImeVisible
    val keptDown by graph.settings.keyboardKeptDown.collectAsState()
    // The keyboard moves only when asked (KeyboardAsk): by the rail's key, a touch, or opening the terminal,
    // which keeps it as it was (up from a prompt box stays up, unless the rail's key keeps it down).
    var ask by remember(addr) { mutableStateOf(KeyboardAsk(up = imeUp && !keptDown)) }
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
            val s = client.terms.open(addr, cols, rows, false)
            stream = s
            try {
                awaitCancellation()
            } finally {
                s.close()
                stream = null
            }
        }
    }

    val streamState = stream?.state?.collectAsState()?.value
    val hardwareKeyboard = LocalConfiguration.current.let {
        it.keyboard != Configuration.KEYBOARD_NOKEYS && it.hardKeyboardHidden == Configuration.HARDKEYBOARDHIDDEN_NO
    }

    Column(Modifier.fillMaxSize()) {
        streamNotice(streamState)?.let {
            Text(
                it,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 2.dp),
            )
        }
        // Clipped: the Ghostty view clips to its grid, not to its own bounds, and sizes the grid for the
        // height it predicts during a keyboard transition, so without this it can paint over the rail below
        // (which still takes the touches). Compose does not clip an AndroidView by itself.
        // A margin of the terminal's own ground around the grid, wider where there is room (a tablet, a reader),
        // so the text does not run into the pane's edges. The grid is sized from what is left.
        BoxWithConstraints(Modifier.weight(1f).fillMaxWidth().clipToBounds().background(LocalGjTheme.current.terminal.termBg)) {
            val wide = maxWidth >= 600.dp
            TerminalSurface(
                engine,
                TerminalProps(
                    stream = stream,
                    observe = false,
                    remoteSize = term?.let { i -> if (i.cols != null && i.rows != null) no.nyta.gjetrlive.core.TermSize(i.cols!!, i.rows!!) else null },
                    keyboard = true,
                    keyboardAsk = ask,
                    tapShowsKeyboard = !keptDown,
                    latches = latches,
                    onGrid = { cols, rows ->
                        grid = cols to rows
                        stream?.resize(cols, rows)
                    },
                    onKeys = { keys = it },
                    onTap = { if (!keptDown && !imeUp) ask = KeyboardAsk(true, ask.n + 1) },
                ),
                Modifier.fillMaxSize().padding(
                    horizontal = if (wide) GjScaled.space5 else GjScaled.space2,
                    vertical = if (wide) GjScaled.space4 else GjScaled.space2,
                ),
            )
        }
        if (!hardwareKeyboard) {
            TermRail(latches = latches, keys = keys, keyboardUp = imeUp, keptDown = keptDown, onKeyboard = {
                graph.settings.keepKeyboardDown(imeUp)
                ask = KeyboardAsk(!imeUp, ask.n + 1)
            })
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
