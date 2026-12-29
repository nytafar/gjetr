// The terminal's key rail in Compose (design 07 F4, design 08), drawn from the generated tokens to match the
// gallery's terminal page (apps/ui/src/gallery/terminal.js, .gj-rail and .gj-dir in ui.css). The logic is in
// KeyBar.kt. It sits beside a native terminal, so it is native too.
//
// - One row of ten or eleven keys (Settings → Keys on the rail). Keys are as wide as the row allows and keep
//   their shape: narrower is shorter (full size 36 by 44 at ten keys on 412).
// - Ctrl, Alt, Shift latch: one tap holds for the next key (outlined, a dot), two lock (filled, a bar).
// - The symbol key types what is on it. A hold opens a second row above the rail; a tap there types and the row
//   stays, a hold there makes that character the symbol key's (remembered) and closes the row; a hold on the
//   symbol key closes it too.
// - The direction key: a tap opens the cross and it stays (each key in it a plain key that repeats while held,
//   the middle closes it); hold and drag shows it while the finger is down, a key goes as the finger enters it
//   and repeats while it stays, and letting go closes. Around the key with the keyboard up (the finger is on
//   the keys themselves), above the rail with it down (the finger steers by how far it has moved).
// - Enter sends Enter and leaves the keyboard as it is; the keyboard key shows and hides it.
// Every key acts without taking the focus, so the keyboard stays up.
package no.nyta.gjetrlive.phone

import no.nyta.gjetrlive.phone.theme.LocalGjTheme
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.PathOperation
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.path
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.AwaitPointerEventScope
import androidx.compose.ui.input.pointer.PointerInputChange
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.onLongClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import no.nyta.gjetrlive.phone.theme.LocalGjFonts
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import no.nyta.gjetrlive.phone.theme.GjIcons
import no.nyta.gjetrlive.phone.theme.GjPalette
import no.nyta.gjetrlive.phone.theme.GjScaled
import no.nyta.gjetrlive.phone.theme.GjTokens
import no.nyta.gjetrlive.phone.theme.LocalGj

/** The cross, open or not: pinned (tapped open) or held, the key under the finger, and whether it stands above the rail. */
@Stable
private class CrossState {
    var open by mutableStateOf(false)
    var pinned by mutableStateOf(false)
    var active by mutableStateOf<CrossKey?>(null)
    /** Held with the keyboard down: the cross is above the rail and follows the finger's movement. */
    var above by mutableStateOf(false)

    fun close() {
        open = false
        pinned = false
        active = null
    }
}

private const val CROSS_LIFT_DP = 14
private val CELL = GjTokens.touch
private val CROSS_PAD = 5.dp

@Composable
fun TermRail(
    latches: KeyLatches,
    keys: TerminalKeys?,
    keyboardUp: Boolean,
    /** The key put the keyboard away and keeps it down: drawn struck through. */
    keptDown: Boolean = false,
    onKeyboard: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val gj = LocalGj.current
    val settings = LocalContext.current.graph.settings
    val count = settings.ui.collectAsState().value.railKeys
    val symbol by settings.railSymbol.collectAsState()
    val currentKeys by rememberUpdatedState(keys)
    val input = remember(latches) { RailInput(latches) { currentKeys } }
    val cross = remember { CrossState() }
    var secondRow by remember { mutableStateOf(false) }
    var heldChar by remember { mutableStateOf<String?>(null) }
    val slots = Rail.slots(count)

    BoxWithConstraints(modifier.fillMaxWidth()) {
        val (_, h) = Rail.keySize(maxWidth.value, count, GjTokens.railPad.value, GjTokens.railGap.value, GjTokens.key.value)
        val keyH = h.dp
        Column(Modifier.fillMaxWidth()) {
            if (secondRow) {
                Row(
                    Modifier.fillMaxWidth().background(gj.canvas)
                        .padding(start = GjTokens.railPad, end = GjTokens.railPad, top = 6.dp),
                    horizontalArrangement = Arrangement.spacedBy(GjTokens.railGap),
                ) {
                    for (c in Rail.rare(count)) {
                        RailKey(
                            Modifier.weight(1f).height(keyH),
                            look = if (heldChar == c) KeyLook.HELD else KeyLook.PLAIN,
                            label = c,
                            onTap = { input.type(c) },
                            onHold = {
                                heldChar = c
                                settings.setRailSymbol(c)
                            },
                            onHoldEnd = {
                                heldChar = null
                                secondRow = false
                            },
                        ) { CharFace(c, gj, if (heldChar == c) gj.onAccent else gj.text) }
                    }
                }
            }
            Row(
                Modifier.fillMaxWidth().background(gj.surface)
                    .drawBehind { drawRect(gj.border, size = Size(size.width, 1.dp.toPx())) }
                    .padding(horizontal = GjTokens.railPad, vertical = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(GjTokens.railGap),
            ) {
                val key = Modifier.weight(1f).height(keyH)
                for (slot in slots) when (slot) {
                    RailSlot.CTRL -> LatchKey(key, "ctrl", "Ctrl", latches.ctrl, gj) { latches.ctrl = latches.ctrl.tap() }
                    RailSlot.ALT -> LatchKey(key, "alt", "Alt", latches.alt, gj) { latches.alt = latches.alt.tap() }
                    RailSlot.SHIFT -> LatchKey(key, null, "Shift", latches.shift, gj) { latches.shift = latches.shift.tap() }
                    RailSlot.ESC -> RailKey(key, label = "Escape", onDown = { input.press(BarKey.ESC) }) { WordFace("esc", gj.text) }
                    RailSlot.TAB -> RailKey(key, label = "Tab", onDown = { input.press(BarKey.TAB) }) { WordFace("tab", gj.text) }
                    RailSlot.DIR -> DirectionKey(key, cross, keyboardUp, input, gj)
                    RailSlot.SYM -> RailKey(
                        key,
                        look = if (secondRow) KeyLook.ON else KeyLook.PLAIN,
                        label = "$symbol; hold for more",
                        onTap = { input.type(symbol) },
                        onHold = { secondRow = !secondRow },
                    ) {
                        CharFace(symbol, gj, gj.text)
                        MoreDots(gj.text, Modifier.align(Alignment.TopEnd).padding(top = 4.dp, end = 4.dp))
                    }
                    RailSlot.TILDE -> RailKey(key, label = "~", onDown = { input.type("~") }) { CharFace("~", gj, gj.text) }
                    RailSlot.MINUS -> RailKey(key, label = "-", onDown = { input.type("-") }) { CharFace("-", gj, gj.text) }
                    RailSlot.ENTER -> RailKey(key, look = KeyLook.ENTER, label = "Enter", onDown = { input.press(BarKey.ENTER) }) {
                        Icon(GjIcons.CornerDownLeft, null, tint = gj.text, modifier = Modifier.size(GjTokens.iconS))
                    }
                    RailSlot.KEYBOARD -> RailKey(
                        key,
                        look = if (keyboardUp) KeyLook.ON else KeyLook.PLAIN,
                        label = if (keyboardUp) "Hide the keyboard and keep it down" else "Show the keyboard",
                        onDown = onKeyboard,
                    ) {
                        Icon(
                            GjIcons.Keyboard,
                            null,
                            tint = gj.text,
                            modifier = Modifier.size(GjTokens.iconS).then(
                                if (keptDown && !keyboardUp) Modifier.drawWithContent {
                                    drawContent()
                                    drawLine(gj.text, Offset(0f, size.height), Offset(size.width, 0f), strokeWidth = 1.5.dp.toPx())
                                } else Modifier,
                            ),
                        )
                    }
                }
            }
        }
    }
}

private enum class KeyLook { PLAIN, ENTER, HELD, ON }

/** Font sizes in dp, as the gallery's px: the rail follows the keyboard, not the text size. */
@Composable
private fun px(v: Int): TextUnit = with(LocalDensity.current) { v.dp.toSp() }

@Composable
private fun WordFace(text: String, color: Color) {
    Text(text, color = color, fontFamily = LocalGjFonts.current.mono, fontSize = px(11), maxLines = 1, softWrap = false)
}

@Composable
private fun CharFace(text: String, gj: GjPalette, color: Color) {
    Text(text, color = color, fontFamily = LocalGjFonts.current.mono, fontSize = px(15), maxLines = 1, softWrap = false)
}

/** Three dots in the corner: hold this key for more. */
@Composable
private fun MoreDots(color: Color, modifier: Modifier) {
    Box(
        modifier.size(12.dp, 4.dp).drawBehind {
            val r = 1.dp.toPx()
            for (i in 0..2) drawCircle(color.copy(alpha = 0.55f), r, Offset(size.width * (i + 0.5f) / 3f, size.height / 2))
        },
    )
}

/**
 * One rail key. [onDown] acts on the press (typing keys, as a keyboard does); [onTap]/[onHold] split a press
 * into a tap and a hold (the long-press time), and [onHoldEnd] runs when a held finger lets go.
 */
@Composable
private fun RailKey(
    modifier: Modifier,
    look: KeyLook = KeyLook.PLAIN,
    label: String,
    onDown: (() -> Unit)? = null,
    onTap: (() -> Unit)? = null,
    onHold: (() -> Unit)? = null,
    onHoldEnd: (() -> Unit)? = null,
    face: @Composable androidx.compose.foundation.layout.BoxScope.() -> Unit,
) {
    val gj = LocalGj.current
    val haptics = LocalHapticFeedback.current
    var pressed by remember { mutableStateOf(false) }
    val down by rememberUpdatedState(onDown)
    val tap by rememberUpdatedState(onTap)
    val hold by rememberUpdatedState(onHold)
    val holdEnd by rememberUpdatedState(onHoldEnd)
    val radius = GjScaled.radiusS
    val shape = RoundedCornerShape(radius)
    val bg = when {
        look == KeyLook.HELD -> gj.accent
        pressed -> gj.borderStrong
        look == KeyLook.ENTER -> gj.borderStrong
        else -> gj.surfaceHigh
    }
    Box(
        modifier
            .clip(shape)
            .background(bg)
            // On: the accent along the bottom edge, following the corners a little way up (the gallery's
            // inset shadow, .gj-key[data-on]): the key's shape less the same shape moved up by the line's width.
            .then(
                if (look == KeyLook.ON) Modifier.drawBehind {
                    val line = 2.dp.toPx()
                    val r = CornerRadius(radius.toPx())
                    val key = Path().apply { addRoundRect(RoundRect(0f, 0f, size.width, size.height, r)) }
                    val lifted = Path().apply { addRoundRect(RoundRect(0f, -line, size.width, size.height - line, r)) }
                    drawPath(Path.combine(PathOperation.Difference, key, lifted), gj.accent)
                } else Modifier,
            )
            .semantics {
                role = Role.Button
                contentDescription = label
                onClick { (down ?: tap)?.invoke(); true }
                if (onHold != null) onLongClick { hold?.invoke(); true }
            }
            .pointerInput(Unit) {
                awaitEachGesture {
                    val first = awaitFirstDown()
                    pressed = true
                    down?.invoke()
                    if (down != null) {
                        waitUp(first)
                        pressed = false
                        return@awaitEachGesture
                    }
                    val up = withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) { waitUp(first) }
                    if (up != null) {
                        pressed = false
                        tap?.invoke()
                        return@awaitEachGesture
                    }
                    haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                    hold?.invoke()
                    waitUp(first)
                    pressed = false
                    holdEnd?.invoke()
                }
            },
        contentAlignment = Alignment.Center,
        content = face,
    )
}

/** Waits for the finger of [first] to lift (or the gesture to be cancelled); the last change. */
private suspend fun AwaitPointerEventScope.waitUp(first: PointerInputChange): PointerInputChange {
    while (true) {
        val e = awaitPointerEvent()
        val c = e.changes.firstOrNull { it.id == first.id } ?: return first
        if (!c.pressed) return c
    }
}

/** Ctrl, Alt or Shift: quiet until set; once is outlined with a dot, locked is filled with a bar. */
@Composable
private fun LatchKey(modifier: Modifier, word: String?, name: String, latch: Latch, gj: GjPalette, onTap: () -> Unit) {
    val shape = RoundedCornerShape(GjScaled.radiusS)
    val onTapNow by rememberUpdatedState(onTap)
    val fg = when (latch) {
        Latch.OFF -> gj.textMuted
        Latch.ONCE -> gj.text
        Latch.LOCKED -> gj.onAccent
    }
    Box(
        modifier
            .clip(shape)
            .then(
                when (latch) {
                    Latch.OFF -> Modifier.border(1.dp, gj.border, shape)
                    Latch.ONCE -> Modifier.border(1.5.dp, gj.accent, shape)
                    Latch.LOCKED -> Modifier.background(gj.accent)
                },
            )
            .semantics {
                role = Role.Button
                contentDescription = name
                stateDescription = when (latch) {
                    Latch.OFF -> "off"
                    Latch.ONCE -> "for the next key"
                    Latch.LOCKED -> "locked"
                }
                onClick { onTapNow(); true }
            }
            .pointerInput(Unit) {
                awaitEachGesture {
                    awaitFirstDown()
                    onTapNow()
                }
            },
        contentAlignment = Alignment.Center,
    ) {
        if (word != null) WordFace(word, fg) else Icon(GjIcons.ArrowBigUp, null, tint = fg, modifier = Modifier.size(GjTokens.iconS))
        if (latch != Latch.OFF) {
            Box(
                Modifier.align(Alignment.BottomCenter).padding(bottom = 6.dp)
                    .size(if (latch == Latch.LOCKED) 12.dp else 3.dp, 3.dp)
                    .background(fg, RoundedCornerShape(minOf(2.dp, GjScaled.radiusXs))),
            )
        }
    }
}

/** The direction key's own glyph: a dot with four heads (the gallery's DPAD). */
private val DPad: ImageVector by lazy {
    ImageVector.Builder("dpad", 24.dp, 24.dp, 24f, 24f).apply {
        path(fill = SolidColor(Color.Black)) {
            // A circle of r 2.6 at the centre, as two arcs.
            moveTo(9.4f, 12f)
            arcTo(2.6f, 2.6f, 0f, true, true, 14.6f, 12f)
            arcTo(2.6f, 2.6f, 0f, true, true, 9.4f, 12f)
            close()
            moveTo(12f, 2.8f); lineTo(15.4f, 7f); lineTo(8.6f, 7f); close()
            moveTo(12f, 21.2f); lineTo(8.6f, 17f); lineTo(15.4f, 17f); close()
            moveTo(2.8f, 12f); lineTo(7f, 8.6f); lineTo(7f, 15.4f); close()
            moveTo(21.2f, 12f); lineTo(17f, 15.4f); lineTo(17f, 8.6f); close()
        }
    }.build()
}

@Composable
private fun DirectionKey(modifier: Modifier, cross: CrossState, keyboardUp: Boolean, input: RailInput, gj: GjPalette) {
    val haptics = LocalHapticFeedback.current
    val density = LocalDensity.current
    val pitch = with(density) { (CELL + GjTokens.railGap).toPx() }
    val up by rememberUpdatedState(keyboardUp)
    val shape = RoundedCornerShape(GjScaled.radiusS)
    Box(
        modifier
            .clip(shape)
            .background(if (cross.open) gj.accent else gj.surfaceHigh)
            .semantics {
                role = Role.Button
                contentDescription = "Direction keys"
                stateDescription = if (cross.open) "open" else "closed"
                onClick {
                    if (cross.open) cross.close() else {
                        cross.open = true
                        cross.pinned = true
                    }
                    true
                }
            }
            .pointerInput(Unit) {
                coroutineScope {
                    awaitEachGesture {
                        val first = awaitFirstDown()
                        val start = first.position
                        // Tapped while it stands open (above the rail): the key closes it.
                        if (cross.open && cross.pinned) {
                            waitUp(first)
                            cross.close()
                            return@awaitEachGesture
                        }
                        val slop = viewConfiguration.touchSlop
                        val tapped = withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
                            while (true) {
                                val c = awaitPointerEvent().changes.firstOrNull { it.id == first.id } ?: return@withTimeoutOrNull true
                                if (!c.pressed) return@withTimeoutOrNull true
                                if ((c.position - start).getDistance() > slop) return@withTimeoutOrNull false
                            }
                            @Suppress("UNREACHABLE_CODE") false
                        }
                        if (tapped == true) {
                            cross.open = true
                            cross.pinned = true
                            return@awaitEachGesture
                        }
                        // Held or dragged: the cross while the finger is down.
                        val relative = !up
                        val centre = Offset(size.width / 2f, size.height / 2f)
                        cross.above = relative
                        cross.pinned = false
                        cross.active = CrossKey.MID
                        cross.open = true
                        var current: CrossKey = CrossKey.MID
                        var repeat: Job? = null
                        fun at(p: Offset) {
                            val d = p - if (relative) start else centre
                            val k = CrossKey.under(d.x, d.y, pitch)
                            if (k == current) return
                            current = k
                            cross.active = k
                            repeat?.cancel()
                            val key = k.key ?: return
                            haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                            val mods = input.press(key)
                            if (key.repeats) repeat = launchRepeat { input.repeat(key, mods) }
                        }
                        var last = start
                        while (true) {
                            val c = awaitPointerEvent().changes.firstOrNull { it.id == first.id } ?: break
                            if (!c.pressed) break
                            c.consume()
                            last = c.position
                            at(last)
                        }
                        repeat?.cancel()
                        cross.close()
                    }
                }
            },
        contentAlignment = Alignment.Center,
    ) {
        Icon(DPad, null, tint = if (cross.open) gj.onAccent else gj.text, modifier = Modifier.size(GjTokens.iconS))
        if (cross.open) {
            val around = if (cross.pinned) keyboardUp else !cross.above
            Popup(
                popupPositionProvider = remember(around, density) { CrossPosition(around, with(density) { CROSS_LIFT_DP.dp.roundToPx() }) },
                onDismissRequest = { cross.close() },
                properties = PopupProperties(focusable = false, dismissOnBackPress = true, dismissOnClickOutside = false, clippingEnabled = false),
            ) { Cross(cross, input, gj) }
        }
    }
}

/** Repeats [send] while held: after the hardware delay, at its rate. */
private fun CoroutineScope.launchRepeat(send: () -> Unit): Job = launch {
    delay(BarKey.REPEAT_DELAY_MS)
    while (true) {
        send()
        delay(BarKey.REPEAT_INTERVAL_MS)
    }
}

/** Around the key (its middle on the key's middle) or standing [lift] px above it, kept inside the window sideways. */
private class CrossPosition(private val around: Boolean, private val lift: Int) : PopupPositionProvider {
    override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection, popupContentSize: IntSize): IntOffset {
        val x = (anchorBounds.center.x - popupContentSize.width / 2).coerceIn(0, (windowSize.width - popupContentSize.width).coerceAtLeast(0))
        val y = if (around) anchorBounds.center.y - popupContentSize.height / 2 else anchorBounds.top - lift - popupContentSize.height
        return IntOffset(x, y)
    }
}

/** The cross: five cells by three, PgUp ↑ Home / ⇤ ← ● → ⇥ / PgDn ↓ End. */
@Composable
private fun Cross(cross: CrossState, input: RailInput, gj: GjPalette) {
    val outer = RoundedCornerShape(GjScaled.radiusM)
    Column(
        Modifier
            .shadow(if (LocalGjTheme.current.still) 0.dp else 14.dp, outer)
            .background(gj.surfaceRaised, outer)
            .border(1.dp, gj.borderStrong, outer)
            .padding(CROSS_PAD),
        verticalArrangement = Arrangement.spacedBy(GjTokens.railGap),
    ) {
        for (row in -1..1) {
            Row(horizontalArrangement = Arrangement.spacedBy(GjTokens.railGap)) {
                for (k in CrossKey.entries.filter { it.row == row }.sortedBy { it.col }) {
                    val w = CELL * k.span + GjTokens.railGap * (k.span - 1)
                    CrossCell(k, Modifier.width(w).height(CELL), cross, input, gj)
                }
            }
        }
    }
}

@Composable
private fun CrossCell(k: CrossKey, modifier: Modifier, cross: CrossState, input: RailInput, gj: GjPalette) {
    val haptics = LocalHapticFeedback.current
    val shape: Shape = RoundedCornerShape(if (k == CrossKey.MID) GjScaled.radiusPill else GjScaled.radiusS)
    val active = cross.active == k && k != CrossKey.MID
    val drag = !cross.pinned
    var pressed by remember { mutableStateOf(false) }
    val lit = active || (pressed && k != CrossKey.MID)
    val fg = when {
        lit -> gj.onAccent
        k == CrossKey.MID -> if (drag) gj.text else gj.onAccent
        k.quiet -> gj.textMuted
        else -> gj.text
    }
    val label = k.key?.label ?: if (drag) "Direction keys" else "Close"
    Box(modifier.then(if (k == CrossKey.MID) Modifier.padding(3.dp) else Modifier), contentAlignment = Alignment.Center) {
        if (lit) RepeatRing(shape, gj.accent)
        Box(
            Modifier.fillMaxSize()
                .clip(shape)
                .then(
                    when {
                        lit -> Modifier.background(gj.accent)
                        k == CrossKey.MID && drag -> Modifier.border(1.5.dp, gj.accent, shape)
                        k == CrossKey.MID -> Modifier.background(gj.accent)
                        k.quiet -> Modifier.border(1.dp, gj.border, shape)
                        else -> Modifier.background(gj.surfaceHigh)
                    },
                )
                .semantics {
                    role = Role.Button
                    contentDescription = label
                    onClick {
                        k.key?.let(input::press) ?: cross.close()
                        true
                    }
                }
                // Tapped open, each key is a plain key: it goes on the press and repeats while held; the middle closes.
                .pointerInput(k) {
                    coroutineScope {
                        awaitEachGesture {
                            val first = awaitFirstDown()
                            val key = k.key
                            if (key == null) {
                                waitUp(first)
                                cross.close()
                                return@awaitEachGesture
                            }
                            pressed = true
                            haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                            val mods = input.press(key)
                            val repeat = if (key.repeats) launchRepeat { input.repeat(key, mods) } else null
                            waitUp(first)
                            repeat?.cancel()
                            pressed = false
                        }
                    }
                },
            contentAlignment = Alignment.Center,
        ) {
            when (k) {
                CrossKey.PGUP -> WordFace("PgUp", fg)
                CrossKey.PGDN -> WordFace("PgDn", fg)
                CrossKey.HOME -> WordFace("Home", fg)
                CrossKey.END -> WordFace("End", fg)
                CrossKey.UP -> Icon(GjIcons.ArrowUp, null, tint = fg, modifier = Modifier.size(GjTokens.iconS))
                CrossKey.DOWN -> Icon(GjIcons.ArrowDown, null, tint = fg, modifier = Modifier.size(GjTokens.iconS))
                CrossKey.LEFT -> Icon(GjIcons.ArrowLeft, null, tint = fg, modifier = Modifier.size(GjTokens.iconS))
                CrossKey.RIGHT -> Icon(GjIcons.ArrowRight, null, tint = fg, modifier = Modifier.size(GjTokens.iconS))
                CrossKey.BOL -> Icon(GjIcons.ArrowLeftToLine, null, tint = fg, modifier = Modifier.size(GjTokens.iconS))
                CrossKey.EOL -> Icon(GjIcons.ArrowRightToLine, null, tint = fg, modifier = Modifier.size(GjTokens.iconS))
                CrossKey.MID -> Icon(if (drag) DPad else GjIcons.X, null, tint = fg, modifier = Modifier.size(GjTokens.iconS))
            }
        }
    }
}

/** It repeats while the finger stays: a ring that grows and fades, as the gallery's `gj-repeat`. */
@Composable
private fun RepeatRing(shape: Shape, color: Color) {
    val radius = GjScaled.radiusS
    val t by rememberInfiniteTransition(label = "repeat").animateFloat(
        0f, 1f, infiniteRepeatable(tween(500, easing = LinearEasing), RepeatMode.Restart), label = "ring",
    )
    Box(
        Modifier.fillMaxSize().drawBehind {
                val grow = 5.dp.toPx() * t
                val corner = radius.toPx()
                val o = Offset(-grow, -grow)
                val s = Size(size.width + 2 * grow, size.height + 2 * grow)
                drawRoundRect(color.copy(alpha = 1f - t), o, s, androidx.compose.ui.geometry.CornerRadius(if (corner == 0f) 0f else corner + grow), style = androidx.compose.ui.graphics.drawscope.Stroke(1.5.dp.toPx()))
            },
    )
}
