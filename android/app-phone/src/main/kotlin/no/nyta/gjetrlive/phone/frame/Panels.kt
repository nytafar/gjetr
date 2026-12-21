// The new frame's side panels as they slide over the middle (design 07 §1, §2; F3a): the workspace from the
// left and the agents from the right, each holding a web page (the gallery's panel, drawn from the app's
// state). Only a panel the layout overlays is here (#10: a docked one sits beside the middle, Docks.kt), at
// the width the layout gives it. The pages are composed and loaded from the start and kept off-screen, so a
// panel is drawn when it slides in. A panel opens with a swipe in from its edge (edgeSwipes in the frame) or
// the bar's pill, and closes with a swipe toward its edge, a tap on the scrim, or back.
//
// Who takes a drag on an open panel is decided before the page sees it (as in the F0 preview): a sideways
// drag toward the panel's edge closes it, unless the finger rested first (a long press selecting text), the
// rest is the page's; and a drag that starts on what the page
// reported as its own (the machine chips, when they scroll) is always the page's, so the chips scroll
// instead of the panel closing.
package no.nyta.gjetrlive.phone.frame

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.phone.DrawerSide
import no.nyta.gjetrlive.phone.restedTooLongToSwipe
import no.nyta.gjetrlive.phone.hybrid.DragOwner
import no.nyta.gjetrlive.phone.hybrid.settlesOpen
import no.nyta.gjetrlive.phone.shell.ZoneRect
import no.nyta.gjetrlive.phone.theme.GjTokens
import no.nyta.gjetrlive.phone.theme.LocalGj

/** A release faster than this (per second) goes the way it was flung. */
private val FLING = 600.dp

/** Which panel is in, and how far each is (0 out, 1 in). */
@Stable
class PanelState internal constructor(private val scope: CoroutineScope) {
    internal val left = Animatable(0f)
    internal val right = Animatable(0f)
    /** The panel that is in or on its way in; null when both are out. */
    var open by mutableStateOf<DrawerSide?>(null)
        private set

    private fun of(side: DrawerSide) = if (side == DrawerSide.WORKSPACE) left else right

    fun open(side: DrawerSide) {
        val other = if (side == DrawerSide.WORKSPACE) DrawerSide.AGENTS else DrawerSide.WORKSPACE
        open = side
        scope.launch { of(other).snapTo(0f) }
        scope.launch { of(side).animateTo(1f, tween(GjTokens.durSlowMs, easing = GjTokens.ease)) }
    }

    fun close() {
        open = null
        scope.launch { left.animateTo(0f, tween(GjTokens.durMs, easing = GjTokens.ease)) }
        scope.launch { right.animateTo(0f, tween(GjTokens.durMs, easing = GjTokens.ease)) }
    }

    internal fun settle(side: DrawerSide, toOpen: Boolean) = if (toOpen) open(side) else close()

    internal fun drag(side: DrawerSide, fraction: Float) {
        scope.launch { of(side).snapTo(fraction.coerceIn(0f, 1f)) }
    }

    internal fun fraction(side: DrawerSide): Float = of(side).value
}

@Composable
fun rememberPanelState(): PanelState {
    val scope = rememberCoroutineScope()
    return remember { PanelState(scope) }
}

/**
 * [content] is the middle (with any docked panels beside it); [page] each panel's page. [overlay] is the
 * width the layout gives a panel that slides over the middle, null for one that is docked (not drawn here).
 * [zones] is what each page reported as its own sideways drags (CSS px from the page's top left).
 */
@Composable
fun PanelFrame(
    panels: PanelState,
    overlay: (DrawerSide) -> Dp?,
    zones: (DrawerSide) -> List<ZoneRect>,
    page: (DrawerSide) -> @Composable () -> Unit,
    content: @Composable () -> Unit,
) {
    val gj = LocalGj.current
    val density = LocalDensity.current
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val widths = DrawerSide.entries.associateWith { overlay(it) }
        fun widthPx(side: DrawerSide): Float = with(density) { (widths[side] ?: 0.dp).toPx() }
        // Where each page is drawn while its panel is in, in the frame's pixels, for the zones.
        val layoutDirection = LocalLayoutDirection.current
        val bars = WindowInsets.systemBars
        val frameWidthPx = with(density) { maxWidth.toPx() }
        fun pageOrigin(side: DrawerSide): Offset = Offset(
            if (side == DrawerSide.WORKSPACE) bars.getLeft(density, layoutDirection).toFloat() else frameWidthPx - widthPx(side),
            bars.getTop(density).toFloat(),
        )
        LaunchedEffect(widths) {
            panels.open?.let { panels.drag(it, 1f) }
        }

        Box(
            Modifier.fillMaxSize()
                .pointerInput(widths) {
                    val slop = viewConfiguration.touchSlop
                    val fling = FLING.toPx()
                    awaitEachGesture {
                        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                        val side = panels.open ?: return@awaitEachGesture
                        val widthPx = widthPx(side).takeIf { it > 0f } ?: return@awaitEachGesture
                        // Right panel: a rightward drag closes it; left panel: a leftward one.
                        val toward = if (side == DrawerSide.AGENTS) 1f else -1f
                        val origin = pageOrigin(side)
                        val velocity = VelocityTracker()
                        velocity.addPosition(down.uptimeMillis, down.position)
                        var dx = 0f
                        var dy = 0f
                        var owner = DragOwner.UNDECIDED
                        var fraction = panels.fraction(side)
                        while (true) {
                            val change = awaitPointerEvent(PointerEventPass.Initial).changes.firstOrNull { it.id == down.id }
                            if (change == null) {
                                if (owner == DragOwner.FRAME) panels.settle(side, fraction > 0.5f)
                                break
                            }
                            velocity.addPosition(change.uptimeMillis, change.position)
                            if (!change.pressed) {
                                if (owner == DragOwner.FRAME) {
                                    change.consume()
                                    // Velocity toward the edge closes.
                                    panels.settle(side, settlesOpen(fraction, -velocity.calculateVelocity().x * toward, fling))
                                }
                                break
                            }
                            val d = change.positionChange()
                            dx += d.x
                            dy += d.y
                            if (owner == DragOwner.UNDECIDED) {
                                owner = panelDragOwner(down.position.x, down.position.y, dx, dy, slop, toward, zones(side), origin.x, origin.y, density.density)
                                // A press that rested first is a long press: the page's text selection, not a close.
                                if (owner == DragOwner.FRAME && restedTooLongToSwipe(change.uptimeMillis - down.uptimeMillis)) owner = DragOwner.CONTENT
                                if (owner == DragOwner.CONTENT) break
                            }
                            if (owner == DragOwner.FRAME) {
                                // Taken in the Initial pass: the page gets a cancel and lets go.
                                change.consume()
                                fraction = (fraction - d.x * toward / widthPx).coerceIn(0f, 1f)
                                panels.drag(side, fraction)
                            }
                        }
                    }
                },
        ) {
            content()

            val shown = maxOf(panels.fraction(DrawerSide.WORKSPACE), panels.fraction(DrawerSide.AGENTS))
            if (shown > 0f) {
                Box(
                    Modifier.fillMaxSize()
                        .graphicsLayer { alpha = shown }
                        .background(gj.scrim)
                        .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) { panels.close() },
                )
            }

            for (side in DrawerSide.entries) {
                val width = widths[side] ?: continue
                val left = side == DrawerSide.WORKSPACE
                Box(
                    Modifier.align(if (left) Alignment.CenterStart else Alignment.CenterEnd)
                        .width(width)
                        .fillMaxHeight()
                        .graphicsLayer { translationX = (1f - panels.fraction(side)) * widthPx(side) * (if (left) -1f else 1f) }
                        .background(gj.surface)
                        .windowInsetsPadding(WindowInsets.systemBars.only(WindowInsetsSides.Vertical + if (left) WindowInsetsSides.Start else WindowInsetsSides.End)),
                ) {
                    page(side)()
                }
            }
        }
    }
}
