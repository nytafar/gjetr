// The termlib adapter of the terminal seam (TerminalSurface.kt): all of termlib (org.connectbot:termlib,
// Apache-2.0) in this one file. Bytes in with writeInput, keys out with onKeyboardInput, the grid out
// with onResize, and forcedSize to fit an observed terminal's grid to the screen. libvterm has no
// synchronized output (DEC 2026), which is why Ghostty is the default; this stays for comparison.
package no.nyta.gjetrlive.phone

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.ui.platform.LocalContext
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.sp
import no.nyta.gjetrlive.core.TermOutput
import no.nyta.gjetrlive.phone.theme.LocalGjFonts
import no.nyta.gjetrlive.phone.theme.LocalGjTheme
import org.connectbot.terminal.ModifierManager
import org.connectbot.terminal.Terminal
import org.connectbot.terminal.TerminalEmulator
import org.connectbot.terminal.TerminalEmulatorFactory
import org.connectbot.terminal.VTermKey

/** libvterm's modifier bits (VTERM_MOD_*), as termlib passes them through. */
private const val MOD_SHIFT = 1
private const val MOD_ALT = 2
private const val MOD_CTRL = 4

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TermlibTerminal(props: TerminalProps, modifier: Modifier = Modifier) {
    val stream = props.stream
    val latches = props.latches
    val currentStream by rememberUpdatedState(stream)
    val currentObserve by rememberUpdatedState(props.observe)
    val currentOnGrid by rememberUpdatedState(props.onGrid)
    // The grid the host announced for this observer (RESIZE), which wins over the workspace's size.
    var announced by remember(stream) { mutableStateOf<Pair<Int, Int>?>(null) }
    // The theme's terminal colours (Settings → Terminal colours): the emulator starts with them, and takes a
    // change while it runs (applyColorScheme, below).
    val palette = LocalGjTheme.current.terminal
    val colors = TerminalColors.of(palette)
    val currentColors by rememberUpdatedState(colors)

    val emulator: TerminalEmulator = remember {
        TerminalEmulatorFactory.create(
            initialRows = 24,
            initialCols = 80,
            defaultForeground = Color(colors.foreground),
            defaultBackground = Color(colors.background),
            // Keys and the emulator's own replies both come out here; termlib doesn't tell them apart,
            // so all of it is DATA (spec 04, 4.4 allows that when AUTOMATIC_INPUT isn't sent).
            onKeyboardInput = { bytes -> if (!currentObserve) currentStream?.input(bytes) },
            onResize = { dims -> if (!currentObserve) currentOnGrid(dims.columns, dims.rows) },
        )
    }
    DisposableEffect(emulator) { onDispose { emulator.close() } }
    LaunchedEffect(emulator, colors) { emulator.applyColorScheme(colors.ansi.toIntArray(), colors.foreground, colors.background) }

    // The latch applies to the keyboard's keys as well; termlib spends a Once latch after a key.
    val modifiers = remember(latches) {
        object : ModifierManager {
            override fun isCtrlActive() = latches.ctrl.active
            override fun isAltActive() = latches.alt.active
            override fun isShiftActive() = latches.shift.active
            override fun clearTransients() = latches.spend()
        }
    }

    val keys = remember(emulator) {
        fun mask(mods: Mods) = (if (mods.shift) MOD_SHIFT else 0) or (if (mods.alt) MOD_ALT else 0) or (if (mods.ctrl) MOD_CTRL else 0)
        object : TerminalKeys {
            override fun press(key: BarKey, mods: Mods) {
                val mask = mask(mods)
                when (key) {
                    BarKey.ESC -> emulator.dispatchKey(mask, VTermKey.ESCAPE)
                    BarKey.TAB -> emulator.dispatchKey(mask, VTermKey.TAB)
                    BarKey.ENTER -> emulator.dispatchKey(mask, VTermKey.ENTER)
                    BarKey.LEFT -> emulator.dispatchKey(mask, VTermKey.LEFT)
                    BarKey.UP -> emulator.dispatchKey(mask, VTermKey.UP)
                    BarKey.DOWN -> emulator.dispatchKey(mask, VTermKey.DOWN)
                    BarKey.RIGHT -> emulator.dispatchKey(mask, VTermKey.RIGHT)
                    BarKey.PGUP -> emulator.dispatchKey(mask, VTermKey.PAGEUP)
                    BarKey.PGDN -> emulator.dispatchKey(mask, VTermKey.PAGEDOWN)
                    BarKey.HOME -> emulator.dispatchKey(mask, VTermKey.HOME)
                    BarKey.END -> emulator.dispatchKey(mask, VTermKey.END)
                    BarKey.BOL, BarKey.EOL -> emulator.dispatchCharacter(mask or MOD_CTRL, lineKeyChar(key)!!)
                }
            }

            override fun type(text: String, mods: Mods) {
                text.forEachIndexed { i, c ->
                    val first = if (i == 0 && mods.shift) c.uppercaseChar() else c
                    emulator.dispatchCharacter(if (i == 0) mask(mods.copy(shift = false)) else 0, first)
                }
            }
        }
    }
    LaunchedEffect(keys, props.observe) { props.onKeys(if (props.observe) null else keys) }

    // The stream's output, in order, on the main thread: a reset per attachment, the host's grid before
    // the bytes it applies to, and CREDIT once the bytes are in the emulator.
    LaunchedEffect(stream) {
        val s = stream ?: return@LaunchedEffect
        s.output.collect { out ->
            when (out) {
                is TermOutput.Start -> {
                    emulator.writeInput(TERMINAL_RESET)
                    // A reset may take the palette back to libvterm's own: the theme's again.
                    currentColors.let { c -> emulator.applyColorScheme(c.ansi.toIntArray(), c.foreground, c.background) }
                }
                is TermOutput.Resize -> {
                    emulator.resize(out.rows, out.cols)
                    announced = out.rows to out.cols
                }
                is TermOutput.Data -> {
                    emulator.writeInput(out.bytes)
                    s.written(out)
                }
            }
        }
    }

    // Termlib shows the keyboard when its flag turns true: each ask sets it, and the keyboard going down (Back)
    // clears it, so the next ask turns it true again.
    var keyboardShown by remember { mutableStateOf(props.keyboardAsk.up) }
    LaunchedEffect(props.keyboardAsk) { keyboardShown = props.keyboardAsk.up }
    val imeUp = WindowInsets.isImeVisible
    LaunchedEffect(imeUp) { if (!imeUp) keyboardShown = false }

    val forced = if (props.observe) announced ?: props.remoteSize?.let { it.rows to it.cols } else null
    Box(modifier) {
        Terminal(
            terminalEmulator = emulator,
            modifier = Modifier.fillMaxSize(),
            // Settings → Mono font (GjTypefaces, one instance per font): termlib measures its cells with it, and a
            // change of cell size resizes the emulator, which reports the new grid (onResize).
            typeface = LocalGjFonts.current.terminal,
            initialFontSize = LocalContext.current.graph.settings.ui.collectAsState().value.termFont.sp,
            backgroundColor = palette.termBg,
            foregroundColor = palette.termFg,
            selectionBackgroundColor = palette.termSelection,
            keyboardEnabled = props.keyboard && !props.observe,
            showSoftKeyboard = keyboardShown,
            onTerminalTap = props.onTap,
            forcedSize = forced,
            modifierManager = modifiers,
        )
    }
}
