// The terminal renderer's seam: one set of inputs ([TerminalProps]) and two adapters, each with its
// library in its own file. Ghostty (GhosttyTerminal.kt, libghostty-android, MIT) is the default: Claude
// Code redraws inside synchronized output (DEC mode 2026), which Ghostty's VT core honours and libvterm
// doesn't. termlib (TermlibTerminal.kt, Apache-2.0) stays selectable under Innstillinger →
// Terminalmotor until the two are compared on the phone; then the loser goes.
//
// Both adapters: a reset per attachment (TermOutput.Start), the host's grid before the bytes it applies
// to, CREDIT (TermStream.written) only after the bytes are in the emulator, keys out as DATA, the
// phone's grid out through onGrid while active, and the same Ctrl/Alt latch (KeyLatches).
package no.nyta.gjetrlive.phone

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import no.nyta.gjetrlive.core.TermStreams

/** [wire]: the settings page's name for it (bridge.ts `terminalEngine`). */
enum class TerminalEngine(val label: String, val wire: String) { GHOSTTY("Ghostty", "ghostty"), TERMLIB("termlib", "termlib") }

/** A terminal's own grid. */
data class TermSize(val cols: Int, val rows: Int) {
    init { require(cols >= 0 && rows >= 0) { "cols and rows must be >= 0" } }
}

/**
 * What a renderer gets. [stream] is null until the caller attaches (it attaches with the grid from
 * [onGrid]). While [observe] the renderer fits the terminal's own grid (the host's RESIZE, else
 * [remoteSize]) to the screen and sends nothing. [keyboard]: the terminal takes keys; [keyboardAsk]
 * raises or lowers the IME, once per ask; [tapShowsKeyboard]: a touch on the terminal may raise it (off while the rail's keyboard
 * key keeps it down). [onKeys] gets the way to type rail keys.
 */
class TerminalProps(
    val stream: TermStreams.TermStream?,
    val observe: Boolean,
    val remoteSize: TermSize?,
    val keyboard: Boolean,
    val keyboardAsk: KeyboardAsk,
    val tapShowsKeyboard: Boolean = true,
    val latches: KeyLatches,
    val onGrid: (cols: Int, rows: Int) -> Unit,
    val onKeys: (TerminalKeys?) -> Unit,
    val onTap: () -> Unit,
)

/**
 * A request to raise ([up]) or lower the keyboard. Only a new ask moves it (a new [n] asks the same way
 * again), never the keyboard's own state: that lags the requests, and a renderer that followed it kept
 * asking against itself (show, hide, show, ~30 times a second, the keyboard stuck mid-slide and unseen).
 */
data class KeyboardAsk(val up: Boolean, val n: Int = 0)

@Composable
fun TerminalSurface(engine: TerminalEngine, props: TerminalProps, modifier: Modifier = Modifier) = when (engine) {
    TerminalEngine.GHOSTTY -> GhosttyTerminal(props, modifier)
    TerminalEngine.TERMLIB -> TermlibTerminal(props, modifier)
}

/** RIS: each new attachment starts clean, and hc's first paint draws the screen. */
internal val TERMINAL_RESET: ByteArray = "\u001bc".toByteArray()
