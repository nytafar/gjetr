// The Ghostty adapter of the terminal seam (TerminalSurface.kt): all of libghostty-android
// (io.github.sagernet:libghostty-android and -compose, MIT) in this one file. The host stream is the
// session's Transport: bytes in with feedOutput, keys and the emulator's replies out through
// Transport.sendInput, the phone's grid out through Transport.sendResize.
//
// The Ctrl/Alt latch stays ours (KeyLatches). Ghostty encodes modified keys itself (kitty keyboard
// protocol when the program asks for it) from a GhosttyExtraKeysState, so the adapter mirrors our latch
// into one: ARMED for Once, LOCKED for Locked; when Ghostty spends an ARMED one after a key, ours is spent too.
package no.nyta.gjetrlive.phone

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.GestureDetector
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
import io.github.sagernet.libghostty.GhosttyTheme
import io.github.sagernet.libghostty.compose.GhosttyTerminal as LibGhosttyTerminal
import io.github.sagernet.libghostty.compose.rememberGhosttyTerminalState
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import no.nyta.gjetrlive.core.TermOutput
import no.nyta.gjetrlive.phone.theme.LocalGjFonts
import no.nyta.gjetrlive.phone.theme.LocalGjTheme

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
    // Settings → Mono font: one Typeface per font (GjTypefaces), so a change is a new instance and the view lays
    // its grid out again and reports the new columns and rows (setTypeface → the session's sendResize).
    val typeface = LocalGjFonts.current.terminal
    // The theme's terminal colours (Settings → Terminal colours); a change is pushed to the live session.
    val colors = TerminalColors.of(LocalGjTheme.current.terminal)
    val theme = remember(colors) {
        GhosttyTheme(
            foreground = colors.foreground,
            background = colors.background,
            cursorColor = colors.cursor,
            selectionBackground = colors.selection,
            selectionForeground = null,
            palette = colors.palette256,
        )
    }
    val currentTheme by rememberUpdatedState(theme)
    val state = rememberGhosttyTerminalState()
    var announced by remember(stream) { mutableStateOf<Pair<Int, Int>?>(null) }

    val own = remember { OwnKey() }
    // Whether the program asked for bracketed paste, from the stream's output (TerminalText.kt).
    val paste = remember { BracketedPaste() }
    val gridCols = remember { intArrayOf(80) }
    // When a hold (a selection's start) last landed on this terminal: only a copy soon after it is the reader's.
    val heldAt = remember { longArrayOf(0L) }
    val session = remember {
        GhosttyTerminalSession(context, GhosttyTerminalSession.Options(columns = 80, rows = 24, reportedVersion = "gjetr")).also { s ->
            val main = Handler(Looper.getMainLooper())
            s.transport = object : GhosttyTerminalSession.Transport {
                // Typed keys and the emulator's query replies both come here; both go as DATA. Input that is
                // not the rail's is the keyboard's: a Shift set for one key is spent by it too (the keyboard
                // has its own Shift, so ours is not added to it).
                override fun sendInput(data: ByteArray) {
                    // Text the keyboard commits at once with a line break in it is a paste (its clipboard): in
                    // brackets when the program takes them, so a line break is not Enter.
                    val out = if (!own.on && paste.on && TerminalText.looksPasted(data)) TerminalText.bracketed(data) else data
                    if (!currentObserve) currentStream?.input(out)
                    if (!own.on) main.post { if (latches.shift == Latch.ONCE) latches.shift = Latch.OFF }
                }

                override fun sendResize(columns: Int, rows: Int, widthPixels: Int, heightPixels: Int) {
                    gridCols[0] = columns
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
        object : TerminalKeys {
            // A key goes in as a key event with this press's modifiers, Shift too (Ghostty's sticky state has
            // only Ctrl and Alt), so Ghostty encodes it as a keyboard's would: Shift+Tab is CSI Z, and the
            // kitty protocol when the program asks for it. The sticky state is off meanwhile, so it adds nothing.
            override fun press(key: BarKey, mods: Mods) {
                val view = state.view ?: return
                lineKeyChar(key)?.let { return type(it.toString(), mods.copy(ctrl = true)) }
                // Ghostty keeps Shift+PgUp/PgDn for its own scrollback; from the rail they go to the program, as
                // every latched key does (xterm's CSI 5;2~ / 6;2~).
                if (mods.shift && (key == BarKey.PGUP || key == BarKey.PGDN)) {
                    if (!currentObserve) currentStream?.input(xtermBytes(key, mods))
                    return
                }
                val code = when (key) {
                    BarKey.ESC -> KeyEvent.KEYCODE_ESCAPE
                    BarKey.TAB -> KeyEvent.KEYCODE_TAB
                    BarKey.ENTER -> KeyEvent.KEYCODE_ENTER
                    BarKey.LEFT -> KeyEvent.KEYCODE_DPAD_LEFT
                    BarKey.UP -> KeyEvent.KEYCODE_DPAD_UP
                    BarKey.DOWN -> KeyEvent.KEYCODE_DPAD_DOWN
                    BarKey.RIGHT -> KeyEvent.KEYCODE_DPAD_RIGHT
                    BarKey.PGUP -> KeyEvent.KEYCODE_PAGE_UP
                    BarKey.PGDN -> KeyEvent.KEYCODE_PAGE_DOWN
                    BarKey.HOME -> KeyEvent.KEYCODE_MOVE_HOME
                    BarKey.END -> KeyEvent.KEYCODE_MOVE_END
                    BarKey.BOL, BarKey.EOL -> return
                }
                val meta = (if (mods.ctrl) KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON else 0) or
                    (if (mods.alt) KeyEvent.META_ALT_ON or KeyEvent.META_ALT_LEFT_ON else 0) or
                    (if (mods.shift) KeyEvent.META_SHIFT_ON or KeyEvent.META_SHIFT_LEFT_ON else 0)
                val kept = view.extraKeysState
                view.extraKeysState = null
                own.on = true
                try {
                    val now = android.os.SystemClock.uptimeMillis()
                    view.dispatchKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_DOWN, code, 0, meta))
                    view.dispatchKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_UP, code, 0, meta))
                } finally {
                    own.on = false
                    view.extraKeysState = kept
                }
            }

            // Characters through sendText, which encodes Ctrl and Alt from the sticky state: give it this press's.
            override fun type(text: String, mods: Mods) {
                val view = state.view ?: return
                val kept = view.extraKeysState
                view.extraKeysState = stickyState(if (mods.ctrl) Latch.ONCE else Latch.OFF, if (mods.alt) Latch.ONCE else Latch.OFF)
                own.on = true
                try {
                    view.sendText(if (mods.shift) withModifiers(text, Mods(shift = true)) else text)
                } finally {
                    own.on = false
                    view.extraKeysState = kept
                }
            }
        }
    }
    LaunchedEffect(keys, props.observe) { props.onKeys(if (props.observe) null else keys) }

    // The stream's output, in order: reset per attachment, the host's grid first, CREDIT after feeding.
    LaunchedEffect(stream, session) {
        val s = stream ?: return@LaunchedEffect
        s.output.collect { out ->
            when (out) {
                is TermOutput.Start -> {
                    paste.reset()
                    session.feedOutput(TERMINAL_RESET)
                    // Should the reset take the colours back to the library's own, the theme's again.
                    session.setTheme(currentTheme)
                }
                is TermOutput.Resize -> announced = out.cols to out.rows
                is TermOutput.Data -> {
                    paste.feed(out.bytes)
                    session.feedOutput(out.bytes)
                    s.written(out)
                }
            }
        }
    }

    // Observing: fit the terminal's own grid to the view (font size), then hold the session at that grid.
    // Ghostty has no fixed-grid mode, so a later layout of the view can undo this until the next fit.
    val observedGrid = if (props.observe) announced ?: props.remoteSize?.let { it.cols to it.rows } else null
    LaunchedEffect(observedGrid, state.view, fontSp, typeface) {
        val view = state.view ?: return@LaunchedEffect
        if (observedGrid == null) {
            view.fontSizeSp = fontSp
            return@LaunchedEffect
        }
        view.typeface = typeface
        fitGrid(view, session, observedGrid.first, observedGrid.second)
    }

    LaunchedEffect(state.view, props.keyboard, props.observe, props.tapShowsKeyboard) {
        val view = state.view ?: return@LaunchedEffect
        // Ghostty's own tap-to-keyboard is off: a tap asks for it only near the cursor (onTap, below).
        view.showImeOnTap = false
        view.isFocusableInTouchMode = !props.observe
    }
    // Once per ask (KeyboardAsk): the keyboard's state coming back is not an ask.
    LaunchedEffect(state.view, props.keyboardAsk) {
        val view = state.view ?: return@LaunchedEffect
        if (props.keyboardAsk.up) {
            if (props.keyboard && !props.observe) view.showIme()
        } else {
            (view.context.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager).hideSoftInputFromWindow(view.windowToken, 0)
        }
    }

    // A copy from this terminal (Ghostty's selection puts an unlabelled clip, soon after a hold): the lines a TUI
    // broke only for the width are joined again (TerminalText.unwrap), so a paragraph pastes as one. A program's
    // own copy (OSC 52, also unlabelled) comes without a hold and stays exactly as it sent it.
    DisposableEffect(state.view) {
        val view = state.view ?: return@DisposableEffect onDispose {}
        val clipboard = view.context.getSystemService(ClipboardManager::class.java)
        val listener = ClipboardManager.OnPrimaryClipChangedListener {
            val clip = clipboard.primaryClip ?: return@OnPrimaryClipChangedListener
            if (!view.hasWindowFocus() || clip.description.label != null || clip.itemCount != 1) return@OnPrimaryClipChangedListener
            if (SystemClock.uptimeMillis() - heldAt[0] > COPY_AFTER_HOLD_MS) return@OnPrimaryClipChangedListener
            val text = clip.getItemAt(0).text?.toString() ?: return@OnPrimaryClipChangedListener
            val joined = TerminalText.unwrap(text, gridCols[0])
            if (joined != text) clipboard.setPrimaryClip(ClipData.newPlainText(COPY_LABEL, joined))
        }
        clipboard.addPrimaryClipChangedListener(listener)
        onDispose { clipboard.removePrimaryClipChangedListener(listener) }
    }

    LibGhosttyTerminal(
        session = session,
        state = state,
        modifier = modifier.fillMaxSize(),
        theme = theme,
        // What the library falls back to where the theme leaves a colour unset: the theme's own mode.
        darkColorScheme = LocalGjTheme.current.terminal.isDark,
        typeface = typeface,
        fontSizeSp = fontSp,
        focusOnAttach = false,
        configure = { view ->
            view.extraKeysState = mirror
            view.fontSizeRangeSp = 4f..48f
            // A tap (not a scroll, a hold or a selection) on the cursor's lines is a tap on where one types:
            // the input box of Claude Code or Codex, a shell's prompt. Only that asks for the keyboard, so
            // touching the rest to scroll or copy leaves it as it is.
            val taps = GestureDetector(view.context, object : GestureDetector.SimpleOnGestureListener() {
                override fun onLongPress(e: MotionEvent) {
                    heldAt[0] = SystemClock.uptimeMillis()
                }

                override fun onSingleTapUp(e: MotionEvent): Boolean {
                    if (nearCursor(view, e.y)) currentOnTap()
                    return false
                }
            })
            view.setOnTouchListener { v, e ->
                taps.onTouchEvent(e)
                if (e.action == MotionEvent.ACTION_UP) v.performClick()
                false
            }
        },
    )
}

/** Ghostty keeps the cursor's row to itself; read it (the library is pinned), or null when that fails. */
private val cursorRowField = runCatching {
    GhosttyTerminalView::class.java.getDeclaredField("cursorY").apply { isAccessible = true }
}.getOrNull()

/** Rows above and below the cursor's that still count as where one types (a box's border, a wrapped line). */
private const val CURSOR_ROWS_ABOVE = 2
private const val CURSOR_ROWS_BELOW = 3

/** Whether [y] (in [view]) is on the cursor's lines; true when the cursor is not known, as taps were before. */
private fun nearCursor(view: GhosttyTerminalView, y: Float): Boolean {
    val row = cursorRowField?.let { f -> runCatching { f.getInt(view) }.getOrNull() }?.takeIf { it >= 0 } ?: return true
    val cell = view.cellSize.heightPx.takeIf { it > 0 } ?: return true
    val tapped = (y / cell).toInt()
    return tapped in (row - CURSOR_ROWS_ABOVE)..(row + CURSOR_ROWS_BELOW)
}

/** The label of a copy this app rewrote, so the rewrite is not taken for another copy. */
private const val COPY_LABEL = "gjetr terminal"

/** How long after a hold on the terminal a copy counts as the reader's selection. */
private const val COPY_AFTER_HOLD_MS = 120_000L

/** Whether the input going out now is the rail's own (main thread). */
private class OwnKey {
    var on = false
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
