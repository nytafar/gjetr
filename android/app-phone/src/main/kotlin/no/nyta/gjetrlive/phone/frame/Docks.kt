// The frame's docked panels (#10): on a screen wide enough (a tablet, a phone held sideways), a panel whose
// pin is on sits beside the middle instead of sliding over it. The pieces, each with one job:
//   - FrameState: the frame's picks as they stand, with a width being dragged laid over them, and the pin.
//   - rememberPanelPage: one panel's page as movable content, so the same WebView moves between docked
//     and overlaid without loading again.
//   - DockedPanel: a page held at the width the layout gives it.
//   - ResizeHandle: the seam on a docked panel's inner edge, dragged to set its width.
//   - DockedFrame: the docked panels and the middle in a row, with a handle on each docked panel's edge.
// Where things go is FrameLayout.kt's; nothing here has a threshold of its own.
package no.nyta.gjetrlive.phone.frame

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.movableContentOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import no.nyta.gjetrlive.phone.DrawerSide
import no.nyta.gjetrlive.phone.R
import no.nyta.gjetrlive.phone.theme.GjScaled
import no.nyta.gjetrlive.phone.theme.GjTokens
import no.nyta.gjetrlive.phone.theme.LocalGj

/** How wide a handle's grab area is, centred on the seam (the issue's 20 dp at least). */
private val HANDLE_GRAB = 24.dp

/**
 * The frame's picks as they stand: [saved] (from the settings), with the width being dragged laid over it
 * until the drag lets go, when [save] keeps it. [save] also keeps what a pin does.
 */
@Stable
class FrameState internal constructor(saved: FramePrefs, internal var save: (FramePrefs) -> Unit) {
    /** Set from the settings each composition; the frame recomposes when they change. */
    var saved: FramePrefs = saved
        internal set

    /** The panel being resized and the width it has now, while a handle is held. */
    var dragging by mutableStateOf<Pair<DrawerSide, DragWidth>?>(null)
        private set

    val prefs: FramePrefs get() = dragging?.let { (side, w) -> saved.withWidth(side, w.width) } ?: saved

    fun layout(windowWidth: Int): FrameLayout = frameLayout(windowWidth, prefs)

    /** A handle dragged to [width] dp: snapped and clamped by the policy, and never so wide the middle loses its room. */
    fun drag(side: DrawerSide, width: Float, windowWidth: Int) {
        val max = maxDockWidth(windowWidth, frameLayout(windowWidth, saved), side)
        val w = dragWidth(width).let { if (it.width > max) DragWidth(max, false) else it }
        dragging = side to w
    }

    fun dragEnd() {
        val (side, w) = dragging ?: return
        dragging = null
        save(saved.withWidth(side, w.width))
    }

    /** A tap on [side]'s pin. */
    fun pin(side: DrawerSide, layout: FrameLayout) {
        save(pin(saved, layout, side))
    }
}

@Composable
fun rememberFrameState(saved: FramePrefs, save: (FramePrefs) -> Unit): FrameState {
    val state = remember { FrameState(saved, save) }
    state.saved = saved
    state.save = save
    return state
}

/**
 * [content] (a panel's page) as movable content: wherever the frame puts the result, docked or overlaid, it
 * is the same composition, so its WebView and what it has drawn come along. Compose it in one place at a time.
 */
@Composable
fun rememberPanelPage(content: @Composable () -> Unit): @Composable () -> Unit {
    val current by rememberUpdatedState(content)
    return remember { movableContentOf { current() } }
}

/** A docked panel's page at [width], clear of the system bars on its outer side. */
@Composable
fun DockedPanel(side: DrawerSide, width: Dp, page: @Composable () -> Unit, modifier: Modifier = Modifier) {
    val gj = LocalGj.current
    val outer = if (side == DrawerSide.WORKSPACE) WindowInsetsSides.Start else WindowInsetsSides.End
    Box(
        modifier.width(width).fillMaxHeight().background(gj.surface)
            .windowInsetsPadding(WindowInsets.systemBars.only(WindowInsetsSides.Vertical + outer)),
    ) { page() }
}

/**
 * The seam on a docked panel's inner edge, [HANDLE_GRAB] wide to catch a finger. Dragging it reports the
 * width the panel would have ([onDrag], in dp from where the drag began); letting go, [onEnd]. Its grip
 * stands out while it is held, with the width beside it.
 */
@Composable
fun ResizeHandle(side: DrawerSide, width: Int, dragging: DragWidth?, onDrag: (Float) -> Unit, onEnd: () -> Unit, modifier: Modifier = Modifier) {
    val gj = LocalGj.current
    val currentWidth by rememberUpdatedState(width)
    val drag by rememberUpdatedState(onDrag)
    val end by rememberUpdatedState(onEnd)
    val held = dragging != null
    val gripHeight by animateDpAsState(if (held) 64.dp else 40.dp, label = "grip")
    val gripColor by animateColorAsState(if (held) gj.accent else gj.borderStrong, label = "grip")
    val label = stringResource(if (side == DrawerSide.WORKSPACE) R.string.resize_workspace else R.string.resize_agents)
    // Toward the middle widens the workspace (rightward) and the agents (leftward).
    val toward = if (side == DrawerSide.WORKSPACE) 1f else -1f
    Box(
        modifier.width(HANDLE_GRAB).fillMaxHeight()
            .semantics { contentDescription = label }
            .pointerInput(side) {
                var start = 0
                var moved = 0f
                detectHorizontalDragGestures(
                    onDragStart = {
                        start = currentWidth
                        moved = 0f
                    },
                    onDragEnd = { end() },
                    onDragCancel = { end() },
                ) { change, dx ->
                    change.consume()
                    moved += dx
                    drag(start + moved.toDp().value * toward)
                }
            },
    ) {
        Box(Modifier.align(Alignment.Center).width(1.dp).fillMaxHeight().background(gj.border))
        Box(Modifier.align(Alignment.Center).width(6.dp).height(gripHeight).clip(RoundedCornerShape(minOf(3.dp, GjScaled.radiusXs))).background(gripColor))
        if (dragging != null) {
            Text(
                stringResource(if (dragging.snapped) R.string.resize_width_snapped else R.string.resize_width, dragging.width),
                color = gj.text,
                fontSize = GjScaled.textSm,
                modifier = Modifier.align(Alignment.Center).wrapContentWidth(unbounded = true).offset(y = (-56).dp).zIndex(1f)
                    .clip(RoundedCornerShape(GjScaled.radiusPill)).background(gj.surfaceHigh)
                    .padding(horizontal = GjScaled.space4, vertical = GjScaled.space2),
            )
        }
    }
}

/**
 * The middle with the panels [layout] docks beside it, and a [ResizeHandle] on each docked panel's inner
 * edge. [page] is each panel's movable page; a panel the layout overlays is not drawn here (PanelFrame).
 */
@Composable
fun DockedFrame(
    layout: FrameLayout,
    frame: FrameState,
    windowWidth: Int,
    page: (DrawerSide) -> @Composable () -> Unit,
    middle: @Composable RowScope.() -> Unit,
) {
    Box(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxSize()) {
            (layout.workspace as? PanelPlace.Docked)?.let { DockedPanel(DrawerSide.WORKSPACE, it.width.dp, page(DrawerSide.WORKSPACE)) }
            middle()
            (layout.agents as? PanelPlace.Docked)?.let { DockedPanel(DrawerSide.AGENTS, it.width.dp, page(DrawerSide.AGENTS)) }
        }
        // Drawn after the row, so a touch on the seam reaches the handle before the page or the middle under it.
        for (side in DrawerSide.entries) {
            val docked = layout.place(side) as? PanelPlace.Docked ?: continue
            val left = side == DrawerSide.WORKSPACE
            val inset = docked.width.dp - HANDLE_GRAB / 2
            ResizeHandle(
                side,
                docked.width,
                frame.dragging?.takeIf { it.first == side }?.second,
                onDrag = { frame.drag(side, it, windowWidth) },
                onEnd = frame::dragEnd,
                modifier = Modifier.align(if (left) Alignment.TopStart else Alignment.TopEnd).offset(x = if (left) inset else -inset),
            )
        }
    }
}
