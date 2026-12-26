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
import java.io.ByteArrayInputStream
import kotlin.math.roundToInt
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.HostImages
import no.nyta.gjetrlive.core.ImageRef

private const val TAG = "HybridWebView"

/** The app's end of a page's bridge: the name the page finds on `window`, and the one origin it answers. */
private const val BRIDGE_NAME = "gjetrBridge"
private val BRIDGE_ORIGINS = setOf("https://${HybridPages.HOST}")

/**
 * Gives the page in this view its bridge: [receive] gets each message with the way to answer the page that sent
 * it (a reload brings a new one). The app's own origin only, and never a frame inside the page. Main thread.
 */
@SuppressLint("RequiresFeature") // The panes only run where WEB_MESSAGE_LISTENER is supported.
internal fun WebView.addPageBridge(receive: (text: String, reply: (String) -> Unit) -> Unit) {
    WebViewCompat.addWebMessageListener(this, BRIDGE_NAME, BRIDGE_ORIGINS) { _, message, _, isMainFrame, proxy ->
        if (isMainFrame) message.data?.let { receive(it, proxy::postMessage) }
    }
}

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

/** How long a page's image request waits for the host, a little over [CallClient.IMAGE_TIMEOUT_MS]. */
private const val IMAGE_WAIT_MS = CallClient.IMAGE_TIMEOUT_MS + 1_000

/**
 * The answer to a page's `/gjetr-image/…` request (ADR-0018): the image from [images], or a 404 with no body
 * when there is none to give (no host, a malformed path, an error, a timeout). Runs on the WebView's own
 * background thread, so it may block.
 */
private fun imageResponse(images: HostImages?, ref: ImageRef?): WebResourceResponse {
    val image = if (images == null || ref == null) null else try {
        runBlocking { withTimeoutOrNull(IMAGE_WAIT_MS) { images.get(ref) } }
    } catch (e: Exception) {
        Log.w(TAG, "image ${ref.record}#${ref.index}: ${e.message}")
        null
    }
    return if (image == null) {
        WebResourceResponse("text/plain", null, 404, "Not Found", mapOf("Cache-Control" to "no-store"), ByteArrayInputStream(ByteArray(0)))
    } else {
        WebResourceResponse(
            image.mediaType, null, 200, "OK",
            mapOf("Cache-Control" to "max-age=86400, immutable", "X-Content-Type-Options" to "nosniff"),
            ByteArrayInputStream(image.bytes),
        )
    }
}

/**
 * A WebView on one of the bundled pages. Requests to the app's own origin are answered from the APK's
 * assets; a link anywhere else opens in a Custom Tab. [offscreen]: the view starts outside the screen
 * (the drawer) and rasters anyway, so it is drawn when it slides in.
 *
 * [before] runs on the new view before the page loads (a page with a bridge gets it there).
 * [images]: where the page's `/gjetr-image/` URLs are answered from (the session pane's); null answers them 404.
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
    images: HostImages? = null,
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
                val url = request.url
                if (url.host == HybridPages.HOST && url.encodedPath?.startsWith(ImageRef.PREFIX) == true) {
                    return imageResponse(images, if (request.method == "GET") ImageRef.parse(url.encodedPath) else null)
                }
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
