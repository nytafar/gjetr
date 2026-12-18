// The WebView every bundled page runs in (design 07): the session view, the side panels, settings, usage and
// the Markdown reader. Requests to the app's own origin are answered from the APK's assets; nothing else
// loads inside it.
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
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.core.net.toUri
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewClientCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlin.math.roundToInt

private const val TAG = "HybridWebView"

/**
 * A sheet for a page before its first paint: the host's theme as custom properties (HostPalettes.css), which no
 * bundled sheet has. Added at document start where the WebView can, else once the page has loaded.
 */
internal fun sheetScript(css: String): String {
    val text = kotlinx.serialization.json.JsonPrimitive(css).toString()
    return "(function(){var d=document,s=d.getElementById('gj-host-theme')||d.createElement('style');s.id='gj-host-theme';s.textContent=$text;" +
        "var r=d.head||d.documentElement;if(r)r.appendChild(s);else d.addEventListener('DOMContentLoaded',function(){d.head.appendChild(s)})})()"
}

/**
 * How long each WebView took from being created to its page loaded and to its first frame with the page
 * drawn, logged as they come, to put a number on first paint.
 */
internal class FirstFrames {
    fun loaded(name: String, ms: Long) {
        Log.i(TAG, "$name: page loaded after $ms ms")
    }

    fun drawn(name: String, ms: Long) {
        Log.i(TAG, "$name: first frame after $ms ms")
    }
}

/**
 * A WebView on one of the bundled pages. Requests to the app's own origin are answered from the APK's
 * assets; a link anywhere else opens in a Custom Tab. [offscreen]: the view starts outside the screen
 * (the drawer) and rasters anyway, so it is drawn when it slides in.
 *
 * [before] runs on the new view before the page loads (the session pane adds its bridge there).
 */
@SuppressLint("SetJavaScriptEnabled")
internal fun hybridWebView(
    context: Context,
    url: String,
    background: Color,
    frames: FirstFrames?,
    name: String,
    offscreen: Boolean = false,
    localResourcesOnly: Boolean = false,
    /** A sheet the page gets before it paints (the host's theme); null for none. */
    sheet: String? = null,
    before: WebView.() -> Unit = {},
): WebView {
    val early = sheet != null && WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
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
        // Reading an answer aloud when its turn ends (design 12) starts audio without a tap.
        settings.mediaPlaybackRequiresUserGesture = false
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

            // A renderer that crashed or was killed for memory takes only this page with it, not
            // the app; the view stays blank until the screen is opened again.
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                Log.w(TAG, "$name: renderer gone (crashed: ${detail.didCrash()})")
                return true
            }

            override fun onPageFinished(view: WebView, url: String) {
                if (sheet != null && !early) view.evaluateJavascript(sheetScript(sheet), null)
                if (reported || frames == null) return
                reported = true
                frames.loaded(name, SystemClock.elapsedRealtime() - started)
                if (WebViewFeature.isFeatureSupported(WebViewFeature.VISUAL_STATE_CALLBACK)) {
                    WebViewCompat.postVisualStateCallback(view, 0L) { frames.drawn(name, SystemClock.elapsedRealtime() - started) }
                }
            }
        }
        // Dictation records in the page: the microphone, for the app's own pages only (PageMicrophone).
        webChromeClient = PageMicrophone.client(context)
        if (early && sheet != null) WebViewCompat.addDocumentStartJavaScript(this, sheetScript(sheet), setOf("https://${HybridPages.HOST}"))
        before()
        loadUrl(url)
    }
}
