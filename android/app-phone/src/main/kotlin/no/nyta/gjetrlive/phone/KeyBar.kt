// The terminal's key rail, as logic (design 07 F4, design 08; the gallery's terminal page is the drawing).
// One row of ten or eleven keys: Ctrl, Alt, Shift (latches), Esc, Tab, the direction key, the symbol key,
// `~`, `-` (eleven only), Enter, keyboard. The direction key opens a cross of PgUp, ↑, Home / start of line,
// ←, →, end of line / PgDn, ↓, End; the symbol key's second row holds the characters without a key.
// The Compose side is TermRail.kt. Keys go out through the emulator ([TerminalKeys], one per renderer), so
// cursor-key mode and the kitty keyboard protocol are the emulator's. The latch rule (Off → Once → Locked →
// Off, a Once latch spent by the next key) is learned from the Gjetr plugin (terminalInput.ts:192-214, MIT).
package no.nyta.gjetrlive.phone

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.roundToInt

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

/** Ctrl, Alt and Shift as Compose state, shared by the rail and the emulator's keyboard path. */
@Stable
class KeyLatches {
    var ctrl by mutableStateOf(Latch.OFF)
    var alt by mutableStateOf(Latch.OFF)
    var shift by mutableStateOf(Latch.OFF)

    val mods: Mods get() = Mods(ctrl = ctrl.active, alt = alt.active, shift = shift.active)

    fun spend() {
        ctrl = ctrl.spend()
        alt = alt.spend()
        shift = shift.spend()
    }
}

/** The keys the rail and the cross send that are not characters. Arrows, page and line keys repeat while held. */
enum class BarKey(val label: String, val repeats: Boolean = false) {
    ESC("Escape"),
    TAB("Tab"),
    ENTER("Enter"),
    LEFT("Left", repeats = true),
    UP("Up", repeats = true),
    DOWN("Down", repeats = true),
    RIGHT("Right", repeats = true),
    PGUP("Page up", repeats = true),
    PGDN("Page down", repeats = true),
    HOME("Home", repeats = true),
    END("End", repeats = true),
    /** Start and end of the line: Ctrl+A and Ctrl+E, which readline, Claude Code and Codex all take. */
    BOL("Start of line", repeats = true),
    EOL("End of line", repeats = true),
    ;

    companion object {
        const val REPEAT_DELAY_MS = 400L
        const val REPEAT_INTERVAL_MS = 60L
    }
}

/** The modifiers a key goes out with. */
data class Mods(val ctrl: Boolean = false, val alt: Boolean = false, val shift: Boolean = false)

/** Types rail keys through the emulator, so the emulator's modes (DECCKM, kitty keys) apply. */
interface TerminalKeys {
    fun press(key: BarKey, mods: Mods)

    /** One or more characters, as if typed, with the latched modifiers on the first. */
    fun type(text: String, mods: Mods)
}

/** A key the line keys stand for: start and end of line are Ctrl+A and Ctrl+E. */
fun lineKeyChar(key: BarKey): Char? = when (key) {
    BarKey.BOL -> 'a'
    BarKey.EOL -> 'e'
    else -> null
}

/**
 * xterm's bytes for a key, for a renderer that doesn't encode keys itself (the plugin's `keySequence`,
 * terminalInput.ts:103-137): arrows `CSI 1;m X` with modifiers, else `ESC [ X` (or `ESC O X` in application
 * cursor mode); page keys `CSI 5~`/`CSI 6~`; Home and End `CSI H`/`CSI F`; Shift+Tab `CSI Z`; Alt on
 * anything else is an Esc in front.
 */
fun xtermBytes(key: BarKey, mods: Mods, applicationCursorKeys: Boolean = false): ByteArray {
    val meta = if (mods.alt) "\u001b" else ""
    val param = 1 + (if (mods.shift) 1 else 0) + (if (mods.alt) 2 else 0) + (if (mods.ctrl) 4 else 0)
    fun arrow(final: Char) = when {
        param != 1 -> "\u001b[1;$param$final"
        applicationCursorKeys -> "\u001bO$final"
        else -> "\u001b[$final"
    }
    fun page(code: Char) = if (param == 1) "\u001b[$code~" else "\u001b[$code;$param~"
    val s = when (key) {
        BarKey.ESC -> meta + "\u001b"
        BarKey.TAB -> if (mods.shift) meta + "\u001b[Z" else meta + "\t"
        BarKey.ENTER -> meta + "\r"
        BarKey.UP -> arrow('A')
        BarKey.DOWN -> arrow('B')
        BarKey.RIGHT -> arrow('C')
        BarKey.LEFT -> arrow('D')
        BarKey.HOME -> arrow('H')
        BarKey.END -> arrow('F')
        BarKey.PGUP -> page('5')
        BarKey.PGDN -> page('6')
        BarKey.BOL, BarKey.EOL -> withModifiers(lineKeyChar(key)!!.toString(), mods.copy(ctrl = true))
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

/** Typed text with the latched modifiers: Shift upper-cases the first character, Ctrl makes it a control character, Alt puts an Esc in front. */
fun withModifiers(typed: String, mods: Mods): String {
    if (typed.isEmpty()) return typed
    val first = if (mods.shift) typed[0].uppercaseChar() else typed[0]
    val controlled = (if (mods.ctrl) controlCharacter(first) ?: first.toString() else first.toString()) + typed.substring(1)
    return if (mods.alt) "\u001b" + controlled else controlled
}

/** What sits on the rail, left to right. */
enum class RailSlot { CTRL, ALT, SHIFT, ESC, TAB, DIR, SYM, TILDE, MINUS, ENTER, KEYBOARD }

object Rail {
    /** The rail for [keys] keys (Settings → Keys on the rail): eleven puts the direction key dead centre and gives `-` a key. */
    fun slots(keys: Int): List<RailSlot> = buildList {
        addAll(listOf(RailSlot.CTRL, RailSlot.ALT, RailSlot.SHIFT, RailSlot.ESC, RailSlot.TAB, RailSlot.DIR, RailSlot.SYM, RailSlot.TILDE))
        if (keys >= 11) add(RailSlot.MINUS)
        add(RailSlot.ENTER)
        add(RailSlot.KEYBOARD)
    }

    /** The symbol key's second row: the characters without a key, as many as the rail has keys (the gallery's). */
    fun rare(keys: Int): List<String> =
        if (keys >= 11) listOf("/", "\\", "|", "_", "`", "'", "\"", "$", "&", "*", "=")
        else listOf("/", "-", "\\", "|", "_", "`", "$", "&", "*", "=")

    const val DEFAULT_SYMBOL = "/"

    /**
     * A key's size in dp on a rail [width] dp wide with [keys] keys: on the keyboard's grid (side padding and
     * gap as its own), and it keeps its shape, so narrower is shorter (full size 36 by 44 at ten keys on 412).
     */
    fun keySize(width: Float, keys: Int, pad: Float = 6f, gap: Float = 4f, full: Float = 44f): Pair<Float, Float> {
        val w = (width - 2 * pad - (keys - 1) * gap) / keys
        return w to min(full, w * 1.22f)
    }
}

/** The cross around the direction key (design 08), three rows: PgUp ↑ Home / ⇤ ← ● → ⇥ / PgDn ↓ End. */
enum class CrossKey(val key: BarKey?, val col: Int, val row: Int, val span: Int = 1) {
    PGUP(BarKey.PGUP, -2, -1, 2), UP(BarKey.UP, 0, -1), HOME(BarKey.HOME, 1, -1, 2),
    BOL(BarKey.BOL, -2, 0), LEFT(BarKey.LEFT, -1, 0), MID(null, 0, 0), RIGHT(BarKey.RIGHT, 1, 0), EOL(BarKey.EOL, 2, 0),
    PGDN(BarKey.PGDN, -2, 1, 2), DOWN(BarKey.DOWN, 0, 1), END(BarKey.END, 1, 1, 2),
    ;

    /** The dimmer keys: page and line keys step back, the arrows are the bright ones. */
    val quiet: Boolean get() = this != UP && this != DOWN && this != LEFT && this != RIGHT && this != MID

    companion object {
        /** The key at a column (-2..2) and row (-1..1) from the middle. */
        fun at(col: Int, row: Int): CrossKey {
            val c = col.coerceIn(-2, 2)
            return when (row.coerceIn(-1, 1)) {
                -1 -> if (c < 0) PGUP else if (c == 0) UP else HOME
                1 -> if (c < 0) PGDN else if (c == 0) DOWN else END
                else -> entries.first { it.row == 0 && it.col == c }
            }
        }

        /**
         * The key a finger [dx], [dy] from the middle is on, with cells [pitch] apart (a cell and a gap).
         * Rounded, so the middle cell reaches half a pitch each way; beyond the cross it is the edge key.
         */
        fun under(dx: Float, dy: Float, pitch: Float): CrossKey {
            if (abs(dx) < pitch / 2 && abs(dy) < pitch / 2) return MID
            return at((dx / pitch).roundToInt(), (dy / pitch).roundToInt())
        }
    }
}

/** What a rail key does: sends with the latched modifiers and spends a Once latch. [keys] is the renderer's, null until it is ready. */
class RailInput(private val latches: KeyLatches, private val keys: () -> TerminalKeys?) {
    /** Sends [key] with the latched modifiers and spends a Once latch; the modifiers it went with, for its repeats. */
    fun press(key: BarKey): Mods {
        val mods = latches.mods
        keys()?.press(key, mods)
        latches.spend()
        return mods
    }

    /** A held key's repeat: the modifiers its first press went with (a Once latch is spent by then, but holds for the hold). */
    fun repeat(key: BarKey, mods: Mods) {
        keys()?.press(key, mods)
    }

    fun type(text: String) {
        keys()?.type(text, latches.mods)
        latches.spend()
    }
}
