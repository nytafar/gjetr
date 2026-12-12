// The key rail under the terminal (spec 04, 3: "Tastaturskinne"). The layout and the Ctrl/Alt latch are
// learned from the Gjetr plugin (G/src/mobile/terminalInput.ts:21-33 rows, :192-214 latch; ours, MIT):
// two rows that act on press rather than one scrolling row, because "a press that starts a sideways
// scroll would type"; Ctrl and Alt go Off → Once → Locked → Off, and a Once latch is spent by the next
// key, from the rail or the keyboard. Plus one agent row for Claude Code (⇧Tab for its mode, Esc Esc),
// from herdr-web via the research note (not verified here). The rail types through the emulator
// ([TerminalKeys], filled by TermlibTerminal.kt), so cursor-key mode and the like are the emulator's.
package no.nyta.gjetrlive.phone

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** A latched modifier: off, armed for one key, or locked until tapped again. */
enum class Latch {
    OFF, ONCE, LOCKED;

    /** A tap on the modifier key. */
    fun tap(): Latch = when (this) {
        OFF -> ONCE
        ONCE -> LOCKED
        LOCKED -> OFF
    }

    /** A key went out with it: a one-key latch is spent. */
    fun spend(): Latch = if (this == ONCE) OFF else this

    val active: Boolean get() = this != OFF
}

/** Ctrl and Alt as Compose state, shared by the rail and the emulator's keyboard path. */
@Stable
class KeyLatches {
    var ctrl by mutableStateOf(Latch.OFF)
    var alt by mutableStateOf(Latch.OFF)

    fun spend() {
        ctrl = ctrl.spend()
        alt = alt.spend()
    }
}

/** The keys on the rail. Arrows and page keys repeat while held, as a hardware key does. */
enum class BarKey(val face: String, val label: String, val repeats: Boolean = false) {
    ESC("Esc", "Escape"),
    TAB("Tab", "Tab"),
    CTRL("Ctrl", "Ctrl for neste tast"),
    LEFT("←", "Venstre", repeats = true),
    UP("↑", "Opp", repeats = true),
    DOWN("↓", "Ned", repeats = true),
    RIGHT("→", "Høyre", repeats = true),
    KEYBOARD("⌨", "Vis eller skjul tastaturet"),
    ALT("Alt", "Alt for neste tast"),
    SLASH("/", "Skråstrek"),
    MINUS("-", "Minus"),
    PIPE("|", "Loddrett strek"),
    TILDE("~", "Tilde"),
    PGUP("PgUp", "Side opp", repeats = true),
    PGDN("PgDn", "Side ned", repeats = true),
    ENTER("⏎", "Enter"),

    // The agent row (Claude Code).
    SHIFT_TAB("⇧Tab modus", "Skift modus (Shift+Tab)"),
    ESC_ESC("Esc Esc", "Escape to ganger"),
    ;

    companion object {
        val ROWS: List<List<BarKey>> = listOf(
            listOf(ESC, TAB, CTRL, LEFT, UP, DOWN, RIGHT, KEYBOARD),
            listOf(ALT, SLASH, MINUS, PIPE, TILDE, PGUP, PGDN, ENTER),
        )
        val CLAUDE: List<BarKey> = listOf(SHIFT_TAB, ESC_ESC)
        const val REPEAT_DELAY_MS = 400L
        const val REPEAT_INTERVAL_MS = 60L
    }
}

/** The modifiers a key goes out with. */
data class Mods(val ctrl: Boolean = false, val alt: Boolean = false, val shift: Boolean = false)

/** Types a rail key through the emulator, so the emulator's modes (DECCKM etc.) apply. */
fun interface TerminalKeys {
    fun press(key: BarKey, mods: Mods)
}

/**
 * xterm's bytes for a rail key, for a renderer that doesn't encode keys itself (the plugin's
 * `keySequence`, terminalInput.ts:103-137): arrows `CSI 1;m X` with modifiers, else `ESC [ X` (or
 * `ESC O X` in application cursor mode); page keys `CSI 5~`/`CSI 6~`; Alt on anything else is an Esc in
 * front; Ctrl on a character is its control character. Null for keys that send nothing.
 */
fun xtermBytes(key: BarKey, mods: Mods, applicationCursorKeys: Boolean = false): ByteArray? {
    val meta = if (mods.alt) "\u001b" else ""
    val param = 1 + (if (mods.alt) 2 else 0) + (if (mods.ctrl) 4 else 0)
    fun arrow(final: Char) = when {
        param != 1 -> "\u001b[1;$param$final"
        applicationCursorKeys -> "\u001bO$final"
        else -> "\u001b[$final"
    }
    fun page(code: Char) = if (param == 1) "\u001b[$code~" else "\u001b[$code;$param~"
    fun char(c: Char) = meta + (if (mods.ctrl) controlCharacter(c) ?: c.toString() else c.toString())
    val s = when (key) {
        BarKey.ESC -> meta + "\u001b"
        BarKey.TAB -> meta + "\t"
        BarKey.ENTER -> meta + "\r"
        BarKey.UP -> arrow('A')
        BarKey.DOWN -> arrow('B')
        BarKey.RIGHT -> arrow('C')
        BarKey.LEFT -> arrow('D')
        BarKey.PGUP -> page('5')
        BarKey.PGDN -> page('6')
        BarKey.SLASH -> char('/')
        BarKey.MINUS -> char('-')
        BarKey.PIPE -> char('|')
        BarKey.TILDE -> char('~')
        BarKey.SHIFT_TAB -> "\u001b[Z"
        BarKey.ESC_ESC -> "\u001b\u001b"
        BarKey.CTRL, BarKey.ALT, BarKey.KEYBOARD -> return null
    }
    return s.toByteArray()
}

/** Ctrl+[c] as a terminal makes it (the plugin's `controlCharacter`, terminalInput.ts:142-175); null when Ctrl means nothing for it. */
fun controlCharacter(c: Char): String? = when (c) {
    in 'a'..'z', in 'A'..'Z' -> (c.code and 0x1f).toChar().toString()
    '@', ' ', '2' -> "\u0000"
    '[', '3' -> "\u001b"
    '\\', '4' -> "\u001c"
    ']', '5' -> "\u001d"
    '^', '6' -> "\u001e"
    '_', '-', '7', '/' -> "\u001f"
    '?', '8' -> "\u007f"
    else -> null
}

/** What the keyboard typed, with the latched modifiers: Ctrl on the first character, then Alt as an Esc in front (the plugin's `withModifiers`). */
fun withModifiers(typed: String, mods: Mods): String {
    if (typed.isEmpty()) return typed
    val controlled = if (mods.ctrl) (controlCharacter(typed[0]) ?: typed[0].toString()) + typed.substring(1) else typed
    return if (mods.alt) "\u001b" + controlled else controlled
}

/** Whether a key sends anything (the modifiers and the keyboard toggle don't). */
fun BarKey.sends(): Boolean = this != BarKey.CTRL && this != BarKey.ALT && this != BarKey.KEYBOARD

/** What the rail does on a press: toggles a latch, toggles the keyboard, or types with the latched modifiers and spends them. */
fun pressRailKey(key: BarKey, latches: KeyLatches, keys: TerminalKeys?, toggleKeyboard: () -> Unit) {
    when (key) {
        BarKey.CTRL -> latches.ctrl = latches.ctrl.tap()
        BarKey.ALT -> latches.alt = latches.alt.tap()
        BarKey.KEYBOARD -> toggleKeyboard()
        else -> {
            keys?.press(key, Mods(ctrl = latches.ctrl.active, alt = latches.alt.active))
            latches.spend()
        }
    }
}

@Composable
fun KeyBar(
    latches: KeyLatches,
    keys: TerminalKeys?,
    claude: Boolean,
    keyboardShown: Boolean,
    onToggleKeyboard: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceContainer).padding(horizontal = 2.dp, vertical = 2.dp)) {
        if (claude) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                for (k in BarKey.CLAUDE) RailKey(k, latches, keys, keyboardShown, onToggleKeyboard, Modifier.weight(1f))
            }
        }
        for (row in BarKey.ROWS) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                for (k in row) RailKey(k, latches, keys, keyboardShown, onToggleKeyboard, Modifier.weight(1f))
            }
        }
    }
}

@Composable
private fun RailKey(
    key: BarKey,
    latches: KeyLatches,
    keys: TerminalKeys?,
    keyboardShown: Boolean,
    onToggleKeyboard: () -> Unit,
    modifier: Modifier,
) {
    val colors = MaterialTheme.colorScheme
    val latch = when (key) {
        BarKey.CTRL -> latches.ctrl
        BarKey.ALT -> latches.alt
        else -> null
    }
    val lit = latch?.active == true || (key == BarKey.KEYBOARD && keyboardShown)
    val currentKeys by rememberUpdatedState(keys)
    val toggle by rememberUpdatedState(onToggleKeyboard)
    val press = { pressRailKey(key, latches, currentKeys, toggle) }
    Box(
        modifier
            .height(38.dp)
            .background(if (lit) colors.primaryContainer else colors.surfaceContainerHighest, MaterialTheme.shapes.extraSmall)
            .then(if (latch == Latch.LOCKED) Modifier.border(2.dp, colors.primary, MaterialTheme.shapes.extraSmall) else Modifier)
            .semantics {
                role = Role.Button
                contentDescription = key.label
                if (latch != null) stateDescription = latch.name.lowercase()
                onClick { press(); true }
            }
            // Acts on the press, and repeats while held for arrows and page keys. Touch here never takes
            // the focus, so the soft keyboard stays up.
            .pointerInput(key) {
                coroutineScope {
                    awaitEachGesture {
                        awaitFirstDown()
                        press()
                        val repeat = if (key.repeats) {
                            launch {
                                delay(BarKey.REPEAT_DELAY_MS)
                                while (true) {
                                    press()
                                    delay(BarKey.REPEAT_INTERVAL_MS)
                                }
                            }
                        } else null
                        waitForUpOrCancellation()
                        repeat?.cancel()
                    }
                }
            },
        contentAlignment = Alignment.Center,
    ) {
        Text(key.face, style = MaterialTheme.typography.labelMedium, fontWeight = if (lit) FontWeight.Bold else FontWeight.Normal, maxLines = 1)
    }
}
