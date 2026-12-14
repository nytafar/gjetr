// The Ghostty adapter of the terminal seam (TerminalSurface.kt): all of libghostty-android
// (io.github.sagernet:libghostty-android and -compose, MIT) in this one file. The host stream is the
// session's Transport: bytes in with feedOutput, keys and the emulator's replies out through
// Transport.sendInput, the phone's grid out through Transport.sendResize.
//
// The Ctrl/Alt latch stays ours (KeyLatches). Ghostty encodes modified keys itself (kitty keyboard
// protocol when the program asks for it) from a GhosttyExtraKeysState, so the adapter mirrors our latch
// into one: ARMED for Once, LOCKED for Locked; when Ghostty spends an ARMED one after a key, ours is spent too.
package no.nyta.gjetrlive.phone

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.inputmethod.InputMethodManager
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import io.github.sagernet.libghostty.GhosttyExtraKeysState
import io.github.sagernet.libghostty.GhosttyTerminalSession
import io.github.sagernet.libghostty.GhosttyTerminalView
import io.github.sagernet.libghostty.compose.GhosttyTerminal as LibGhosttyTerminal
import io.github.sagernet.libghostty.compose.rememberGhosttyTerminalState
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import no.nyta.gjetrlive.core.TermOutput

/** A Ghostty sticky-modifier state at [ctrl]/[alt]; two quick toggles lock (its double-tap rule). */
private fun stickyState(ctrl: Latch, alt: Latch): GhosttyExtraKeysState = GhosttyExtraKeysState().apply {
    repeat(ctrl.ordinal) { toggleCtrl() }
    repeat(alt.ordinal) { toggleAlt() }
}

@Composable
fun GhosttyTerminal(props: TerminalProps, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val stream = props.stream
    val currentStream by rememberUpdatedState(stream)
    val currentObserve by rememberUpdatedState(props.observe)
    val currentOnGrid by rememberUpdatedState(props.onGrid)
    val currentOnTap by rememberUpdatedState(props.onTap)
    val latches = props.latches
    // Settings → Terminal font size (F3a; 11 sp, as before, until changed).
    val fontSp = context.graph.settings.ui.collectAsState().value.termFont.toFloat()
    val state = rememberGhosttyTerminalState()
    var announced by remember(stream) { mutableStateOf<Pair<Int, Int>?>(null) }

    val session = remember {
        GhosttyTerminalSession(context, GhosttyTerminalSession.Options(columns = 80, rows = 24, reportedVersion = "gjetr")).also { s ->
            val main = Handler(Looper.getMainLooper())
            s.transport = object : GhosttyTerminalSession.Transport {
                // Typed keys and the emulator's query replies both come here; both go as DATA.
                override fun sendInput(data: ByteArray) {
                    if (!currentObserve) currentStream?.input(data)
                }

                override fun sendResize(columns: Int, rows: Int, widthPixels: Int, heightPixels: Int) {
                    main.post { if (!currentObserve) currentOnGrid(columns, rows) }
                }

                override fun close() = Unit
            }
        }
    }
    DisposableEffect(session) { onDispose { session.close() } }

    // Our latch → Ghostty's sticky state on the view (set in `configure`, which runs after the library's
    // own update that would put its state back); Ghostty spending ARMED → ours spent.
    var mirror by remember { mutableStateOf(stickyState(Latch.OFF, Latch.OFF)) }
    LaunchedEffect(latches) {
        snapshotFlow { latches.ctrl to latches.alt }.collectLatest { (ctrl, alt) ->
            val sticky = stickyState(ctrl, alt)
            mirror = sticky
            state.view?.extraKeysState = sticky
            combine(sticky.ctrl, sticky.alt) { c, a -> c to a }.collect { (c, a) ->
                if (c == GhosttyExtraKeysState.StickyState.INACTIVE && latches.ctrl == Latch.ONCE) latches.ctrl = Latch.OFF
                if (a == GhosttyExtraKeysState.StickyState.INACTIVE && latches.alt == Latch.ONCE) latches.alt = Latch.OFF
            }
        }
    }

    val keys = remember(state) {
        TerminalKeys { key, mods ->
            val view = state.view ?: return@TerminalKeys
            val kept = view.extraKeysState
            // Ghostty's encoder takes the modifiers from the view's sticky state; give it this press's.
            view.extraKeysState = stickyState(if (mods.ctrl) Latch.ONCE else Latch.OFF, if (mods.alt) Latch.ONCE else Latch.OFF)
            when (key) {
                BarKey.ESC -> view.sendKey(KeyEvent.KEYCODE_ESCAPE)
                BarKey.TAB -> view.sendKey(KeyEvent.KEYCODE_TAB)
                BarKey.ENTER -> view.sendKey(KeyEvent.KEYCODE_ENTER)
                BarKey.LEFT -> view.sendKey(KeyEvent.KEYCODE_DPAD_LEFT)
                BarKey.UP -> view.sendKey(KeyEvent.KEYCODE_DPAD_UP)
                BarKey.DOWN -> view.sendKey(KeyEvent.KEYCODE_DPAD_DOWN)
                BarKey.RIGHT -> view.sendKey(KeyEvent.KEYCODE_DPAD_RIGHT)
                BarKey.PGUP -> view.sendKey(KeyEvent.KEYCODE_PAGE_UP)
                BarKey.PGDN -> view.sendKey(KeyEvent.KEYCODE_PAGE_DOWN)
                BarKey.SLASH -> view.sendText("/")
                BarKey.MINUS -> view.sendText("-")
                BarKey.PIPE -> view.sendText("|")
                BarKey.TILDE -> view.sendText("~")
                BarKey.SHIFT_TAB, BarKey.ESC_ESC -> xtermBytes(key, Mods())?.let { if (!currentObserve) currentStream?.input(it) }
                BarKey.CTRL, BarKey.ALT, BarKey.KEYBOARD -> Unit
            }
            view.extraKeysState = kept
        }
    }
    LaunchedEffect(keys, props.observe) { props.onKeys(if (props.observe) null else keys) }

    // The stream's output, in order: reset per attachment, the host's grid first, CREDIT after feeding.
    LaunchedEffect(stream, session) {
        val s = stream ?: return@LaunchedEffect
        s.output.collect { out ->
            when (out) {
                is TermOutput.Start -> session.feedOutput(TERMINAL_RESET)
                is TermOutput.Resize -> announced = out.cols to out.rows
                is TermOutput.Data -> {
                    session.feedOutput(out.bytes)
                    s.written(out)
                }
            }
        }
    }

    // Observing: fit the terminal's own grid to the view (font size), then hold the session at that grid.
    // Ghostty has no fixed-grid mode, so a later layout of the view can undo this until the next fit.
    val observedGrid = if (props.observe) announced ?: props.remoteSize?.let { it.cols to it.rows } else null
    LaunchedEffect(observedGrid, state.view, fontSp) {
        val view = state.view ?: return@LaunchedEffect
        if (observedGrid == null) {
            view.fontSizeSp = fontSp
            return@LaunchedEffect
        }
        fitGrid(view, session, observedGrid.first, observedGrid.second)
    }

    LaunchedEffect(state.view, props.showKeyboard, props.keyboard, props.observe) {
        val view = state.view ?: return@LaunchedEffect
        view.showImeOnTap = props.keyboard && !props.observe
        view.isFocusableInTouchMode = !props.observe
        if (props.showKeyboard && props.keyboard && !props.observe) view.showIme()
        else (view.context.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager).hideSoftInputFromWindow(view.windowToken, 0)
    }

    LibGhosttyTerminal(
        session = session,
        state = state,
        modifier = modifier.fillMaxSize(),
        darkColorScheme = true,
        fontSizeSp = fontSp,
        focusOnAttach = false,
        configure = { view ->
            view.extraKeysState = mirror
            view.fontSizeRangeSp = 4f..48f
            view.setOnTouchListener { v, e ->
                if (e.action == MotionEvent.ACTION_UP) {
                    currentOnTap()
                    v.performClick()
                }
                false
            }
        },
    )
}

private fun fitGrid(view: GhosttyTerminalView, session: GhosttyTerminalSession, cols: Int, rows: Int) {
    val w = view.width
    val h = view.height
    if (w <= 0 || h <= 0) return
    val metrics = view.resources.displayMetrics
    var lo = 4f
    var hi = 24f
    repeat(12) {
        val mid = (lo + hi) / 2
        val cell = GhosttyTerminalView.measureCellSize(view.typeface, mid, metrics)
        if (cell.widthPx * cols <= w && cell.heightPx * rows <= h) lo = mid else hi = mid
    }
    view.fontSizeSp = lo
    val cell = GhosttyTerminalView.measureCellSize(view.typeface, lo, metrics)
    view.post { session.resize(cols, rows, cell.widthPx.toInt().coerceAtLeast(1), cell.heightPx.coerceAtLeast(1)) }
}
