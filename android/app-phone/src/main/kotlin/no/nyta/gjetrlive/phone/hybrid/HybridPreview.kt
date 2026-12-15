// The hybrid preview (design 07, F0), behind Settings → Hybrid preview; nothing else in the app uses it.
// The middle is the Gjetr plugin's native view in a WebView, the right drawer the agents panel from the
// same web bundle (apps/ui, fixture data, no host) inside a native Compose frame. Both pages come from
// the APK through WebViewAssetLoader on https://appassets.androidplatform.net: no network, no file://,
// JavaScript on, no bridge yet. The frame follows the system bars, the notch and the keyboard, so the
// page's viewport (interactive-widget=resizes-content) shrinks when the keyboard comes up.
//
// What F0 asks the phone to answer: does a sideways swipe move the drawer without the WebView stealing it,
// does the list scroll smoothly, and is the drawer drawn when it slides in. The drawer opens with a swipe
// from the right edge (or a tap on its handle) and closes with a swipe to the right over it, a tap on the
// scrim, or back. Who takes a drag is decided in HybridLogic.dragOwner, watched before the WebView sees it.
package no.nyta.gjetrlive.phone.hybrid

import android.annotation.SuppressLint
import android.content.Context
import android.os.SystemClock
import android.util.Log
import android.view.ViewGroup
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.browser.customtabs.CustomTabsIntent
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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.systemGestureExclusion
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.net.toUri
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewClientCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.phone.EDGE_ZONE
import no.nyta.gjetrlive.phone.R
import kotlin.math.roundToInt

private const val TAG = "HybridPreview"

/** The page's surface (`--gj-surface` in apps/ui tokens.css), behind the bars so the edges match the page. */
internal val SURFACE_NATT = Color(0xFF18191C)
internal val SURFACE_DAG = Color(0xFFF8F7F3)

/** The strip left of the open drawer where the middle shows under the scrim (`--gj-touch`, rounded up). */
private val DRAWER_GUTTER = 48.dp
private val DRAWER_MAX = 440.dp
/** A release faster than this (per second) goes the way it was flung. */
private val FLING = 600.dp

@Composable
fun HybridPreviewScreen() {
    val context = LocalContext.current
    val resources = LocalResources.current
    val dark = isSystemInDarkTheme()
    val surface = if (dark) SURFACE_NATT else SURFACE_DAG
    val scope = rememberCoroutineScope()
    val frames = remember { FirstFrames() }
    LaunchedEffect(Unit) {
        delay(4_000)
        val summary = frames.summary()
        if (summary.isNotEmpty()) Toast.makeText(context, resources.getString(R.string.hybrid_first_frames, summary), Toast.LENGTH_LONG).show()
    }

    BoxWithConstraints(Modifier.fillMaxSize().background(surface)) {
        val density = LocalDensity.current
        val drawerWidth = (maxWidth - DRAWER_GUTTER).coerceAtMost(DRAWER_MAX)
        val widthPx = with(density) { drawerWidth.toPx() }
        val screenPx = with(density) { maxWidth.toPx() }
        // How far the drawer is pushed out to the right: widthPx is closed, 0 is open.
        val offset = remember { Animatable(widthPx) }
        var open by remember { mutableStateOf(false) }
        // A new width (rotation) puts the drawer where it was: fully in or fully out, never peeking.
        LaunchedEffect(widthPx) {
            offset.updateBounds(0f, widthPx)
            offset.snapTo(if (open) 0f else widthPx)
        }
        val fraction by remember(widthPx) { derivedStateOf { if (widthPx <= 0f) 0f else 1f - offset.value / widthPx } }
        fun settle(toOpen: Boolean) {
            open = toOpen
            scope.launch { offset.animateTo(if (toOpen) 0f else widthPx, tween(220)) }
        }
        BackHandler(enabled = open) { settle(false) }

        Box(
            Modifier.fillMaxSize().pointerInput(widthPx, screenPx) {
                val zone = EDGE_ZONE.toPx()
                val slop = viewConfiguration.touchSlop
                val fling = FLING.toPx()
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                    val wasOpen = open
                    // Closed, only a drag from the right edge zone is the frame's; open, any drag may close it.
                    if (!wasOpen && down.position.x < screenPx - zone) return@awaitEachGesture
                    val toward = if (wasOpen) 1f else -1f
                    val velocity = VelocityTracker()
                    velocity.addPosition(down.uptimeMillis, down.position)
                    var dx = 0f
                    var dy = 0f
                    var owner = DragOwner.UNDECIDED
                    // Where the drag has put the drawer; snapTo runs later, so offset.value can lag a move.
                    var pos = offset.value
                    while (true) {
                        val change = awaitPointerEvent(PointerEventPass.Initial).changes.firstOrNull { it.id == down.id }
                        if (change == null) {
                            // The touch went away without an up (cancelled): never leave the drawer half in.
                            if (owner == DragOwner.FRAME) settle(pos < widthPx / 2)
                            break
                        }
                        velocity.addPosition(change.uptimeMillis, change.position)
                        if (!change.pressed) {
                            if (owner == DragOwner.FRAME) {
                                change.consume()
                                // Positive x velocity closes the right-hand drawer.
                                settle(settlesOpen(1f - pos / widthPx, -velocity.calculateVelocity().x, fling))
                            }
                            break
                        }
                        val d = change.positionChange()
                        dx += d.x
                        dy += d.y
                        if (owner == DragOwner.UNDECIDED) {
                            owner = dragOwner(dx, dy, slop, toward)
                            if (owner == DragOwner.CONTENT) break
                            if (owner == DragOwner.FRAME) pos = offset.value
                        }
                        if (owner == DragOwner.FRAME) {
                            // Consumed in the Initial pass: the WebView gets ACTION_CANCEL and lets go.
                            change.consume()
                            pos = (pos + d.x).coerceIn(0f, widthPx)
                            val to = pos
                            scope.launch { offset.snapTo(to) }
                        }
                    }
                }
            },
        ) {
            // The middle: the plugin's native view. safeDrawing holds the bars, the notch and the keyboard.
            Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing)) {
                HybridWebView(HybridPages.native(dark), surface, frames, "native view")
            }

            // The drawer's handle: a tap opens it, and a swipe from it is ours, not the system's back
            // gesture (excluded there; Android allows 200 dp of each edge).
            val handleLabel = stringResource(R.string.hybrid_open_agents)
            Box(
                Modifier.align(Alignment.CenterEnd)
                    .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.End))
                    .size(width = 32.dp, height = 120.dp)
                    .systemGestureExclusion()
                    .semantics { contentDescription = handleLabel }
                    .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) { settle(true) },
                contentAlignment = Alignment.CenterEnd,
            ) {
                Box(Modifier.padding(end = 3.dp).size(width = 4.dp, height = 48.dp).background(Color.Gray.copy(alpha = 0.5f), RoundedCornerShape(2.dp)))
            }

            // The scrim over the middle while the drawer is (partly) in; a tap closes it.
            if (fraction > 0f) {
                Box(
                    Modifier.fillMaxSize()
                        .background(Color.Black.copy(alpha = 0.5f * fraction))
                        .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) { settle(false) },
                )
            }

            // The drawer: always composed and loaded (kept warm off-screen), slid in by the offset.
            Box(
                Modifier.align(Alignment.CenterEnd)
                    .width(drawerWidth)
                    .fillMaxHeight()
                    .graphicsLayer { translationX = offset.value }
                    .background(surface)
                    .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Vertical + WindowInsetsSides.End)),
            ) {
                HybridWebView(HybridPages.agents(dark), surface, frames, "agents panel", offscreen = true)
            }
        }
    }
}

/**
 * How long each WebView took from being created to its page loaded and to its first frame with the page
 * drawn; logged as they come, and a few seconds in shown once as a toast, to put a number on first paint.
 */
internal class FirstFrames {
    private val loaded = linkedMapOf<String, Long>()
    private val drawn = linkedMapOf<String, Long>()

    fun loaded(name: String, ms: Long) {
        Log.i(TAG, "$name: page loaded after $ms ms")
        loaded[name] = ms
    }

    fun drawn(name: String, ms: Long) {
        Log.i(TAG, "$name: first frame after $ms ms")
        drawn[name] = ms
    }

    fun summary(): String = (loaded.keys + drawn.keys).distinct().joinToString(" · ") { name ->
        drawn[name]?.let { "$name drawn $it ms" } ?: "$name loaded ${loaded[name]} ms"
    }
}

/**
 * A WebView on one of the bundled pages. Requests to the app's own origin are answered from the APK's
 * assets; a link anywhere else opens in a Custom Tab. [offscreen]: the view starts outside the screen
 * (the drawer) and rasters anyway, so it is drawn when it slides in.
 */
@Composable
private fun HybridWebView(url: String, background: Color, frames: FirstFrames, name: String, offscreen: Boolean = false) {
    AndroidView(
        factory = { context -> hybridWebView(context, url, background, frames, name, offscreen) },
        modifier = Modifier.fillMaxSize(),
        onRelease = { it.destroy() },
    )
}

/** [before] runs on the new view before the page loads (the session pane adds its bridge there). */
@SuppressLint("SetJavaScriptEnabled")
internal fun hybridWebView(
    context: Context,
    url: String,
    background: Color,
    frames: FirstFrames?,
    name: String,
    offscreen: Boolean = false,
    localResourcesOnly: Boolean = false,
    before: WebView.() -> Unit = {},
): WebView {
    val started = SystemClock.elapsedRealtime()
    val assets = WebViewAssetLoader.Builder()
        .setDomain(HybridPages.HOST)
        .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(context))
        .build()
    // Alpha: the pages can be inspected from a computer over adb (chrome://inspect). Take this out, or put it
    // behind a setting, before a release meant for anyone else.
    WebView.setWebContentsDebuggingEnabled(true)
    return WebView(context).apply {
        // Without this the view measures as wrap-content inside Compose, and the page then gets a viewport
        // of height zero: every vh and dvh is 0 and a page that fills the screen collapses (seen on a phone).
        layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        setBackgroundColor(background.toArgb())
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        // The system's font size, as the rest of the app follows it.
        settings.textZoom = (context.resources.configuration.fontScale * 100).roundToInt()
        settings.offscreenPreRaster = offscreen
        webViewClient = object : WebViewClientCompat() {
            private var reported = false

            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                val asset = assets.shouldInterceptRequest(request.url)
                return asset ?: if (localResourcesOnly) WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", emptyMap(), null) else null
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val target = request.url.toString()
                if (HybridPages.isOwn(target)) return false
                runCatching { CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(view.context, target.toUri()) }
                return true
            }

            // A renderer that crashed or was killed for memory takes only this preview's page with it, not
            // the app; the view stays blank until the screen is opened again.
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                Log.w(TAG, "$name: renderer gone (crashed: ${detail.didCrash()})")
                return true
            }

            override fun onPageFinished(view: WebView, url: String) {
                if (reported || frames == null) return
                reported = true
                frames.loaded(name, SystemClock.elapsedRealtime() - started)
                if (WebViewFeature.isFeatureSupported(WebViewFeature.VISUAL_STATE_CALLBACK)) {
                    WebViewCompat.postVisualStateCallback(view, 0L) { frames.drawn(name, SystemClock.elapsedRealtime() - started) }
                }
            }
        }
        before()
        loadUrl(url)
    }
}
