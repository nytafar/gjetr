// The hybrid frame's rules without Android in them (design 07): who takes a drag between the
// Compose panel frame and the WebView under it, where a released panel settles, and the pages' URLs.
package no.nyta.gjetrlive.phone.hybrid

import no.nyta.gjetrlive.phone.theme.ResolvedTheme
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

    /**
     * What applies, as the pages read it from their address (theme-attrs.js `themeChoicesFromQuery`, and the
     * pre-paint script in apps/ui/build.mjs): the theme and its axes, and the three fonts. Every key of
     * theme-attrs.js `THEME_QUERY` goes here: one left out is an axis the session page never sees (the display was,
     * and the ink display drew its composer with a shadow).
     */
    fun themeQuery(t: ResolvedTheme): String =
        "theme=${enc(t.theme)}&mode=${t.mode}&oled=${if (t.oled) 1 else 0}&dens=${t.density}&shape=${t.shape}&read=${t.reading}&display=${t.display}&zen=${t.zen}" +
            "&fontUi=${enc(t.fonts.ui)}&fontRead=${enc(t.fonts.read)}&fontMono=${enc(t.fonts.mono)}"

    private fun enc(s: String): String = URLEncoder.encode(s, "UTF-8")

    /** The plugin's native view on one agent's session from the host, through the app's bridge (F2). */
    fun session(theme: ResolvedTheme, addr: String): String =
        "${BASE}native.html?embed=1&live=1&${themeQuery(theme)}&addr=${enc(addr)}"

    fun document(theme: ResolvedTheme): String =
        "${BASE}native.html?embed=1&document=1&${themeQuery(theme)}"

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
