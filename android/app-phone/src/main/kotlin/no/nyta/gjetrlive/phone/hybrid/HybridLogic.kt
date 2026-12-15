// The hybrid preview's rules without Android in them (design 07, F0): who takes a drag between the
// Compose drawer frame and the WebView under it, where a released drawer settles, and the pages' URLs.
package no.nyta.gjetrlive.phone.hybrid

import java.net.URI
import java.net.URLEncoder
import kotlin.math.abs

/** Who a drag belongs to: still open, the native frame (the drawer moves), or the page (it scrolls). */
enum class DragOwner { UNDECIDED, FRAME, CONTENT }

/**
 * Decides a drag of ([dx], [dy]) so far. The frame takes it once it has gone past [slop] sideways, more
 * across than down, in the frame's direction [toward] (+1 rightward, -1 leftward): toward the edge to
 * close an open drawer, away from it to open one. A vertical or diagonal drag, or a sideways one the
 * other way (a chip row scrolling), is the page's. A tie goes to the page, so a list keeps its scroll.
 */
fun dragOwner(dx: Float, dy: Float, slop: Float, toward: Float): DragOwner = when {
    abs(dx) <= slop && abs(dy) <= slop -> DragOwner.UNDECIDED
    abs(dx) <= abs(dy) -> DragOwner.CONTENT
    abs(dx) <= slop -> DragOwner.UNDECIDED
    dx * toward > 0 -> DragOwner.FRAME
    else -> DragOwner.CONTENT
}

/**
 * Where a released drawer goes: a fling faster than [flingThreshold] (px/s) decides by its direction
 * ([velocityTowardOpen] > 0 opens); a slower release by whether it is more than half in ([fraction]).
 */
fun settlesOpen(fraction: Float, velocityTowardOpen: Float, flingThreshold: Float): Boolean =
    if (abs(velocityTowardOpen) >= flingThreshold) velocityTowardOpen > 0 else fraction > 0.5f

/** The two pages the preview loads from the APK (apps/ui, built by Gradle into assets/ui). */
object HybridPages {
    const val HOST = "appassets.androidplatform.net"
    private const val BASE = "https://$HOST/assets/ui/"

    private fun theme(dark: Boolean) = if (dark) "natt" else "dag"

    /** The plugin's native view on the fixture session, twelve rounds long so there is something to scroll. */
    fun native(dark: Boolean): String = "${BASE}native.html?embed=1&theme=${theme(dark)}&rounds=12"

    /** The plugin's native view on one agent's session from the host, through the app's bridge (F2). */
    fun session(dark: Boolean, addr: String): String =
        "${BASE}native.html?embed=1&live=1&theme=${theme(dark)}&addr=${URLEncoder.encode(addr, "UTF-8")}"

    fun document(dark: Boolean): String =
        "${BASE}native.html?embed=1&document=1&theme=${theme(dark)}"

    /** The agents panel, variant A (one choice of ready views), every group open. */
    fun agents(dark: Boolean): String = "${BASE}agents.html?embed=1&theme=${theme(dark)}&v=A&preset=needs&open=all"

    /** A shell page of the new interface (F3a): `agents`, `workspace` or `settings`, drawn from the app's bridge. */
    fun shell(page: String): String = "${BASE}$page.html?embed=1&live=1"

    /** Whether [url] is one of ours: anything else opens outside the app. */
    fun isOwn(url: String): Boolean = try {
        val uri = URI(url)
        uri.scheme == "https" && uri.host == HOST
    } catch (_: Exception) {
        false
    }
}
