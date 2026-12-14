// One shell page (design 07, F3a) in a WebView: the agents panel, the workspace panel or the settings page
// from the APK (apps/ui, built by Gradle), on the shell bridge. The page talks first (`ready`); the app then
// sends the world and the prefs, and again whenever either changes. The listener answers the app's own
// origin and nothing else, as the native view's does (WebSessionPane).
package no.nyta.gjetrlive.phone.shell

import android.annotation.SuppressLint
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import no.nyta.gjetrlive.phone.R
import no.nyta.gjetrlive.phone.hybrid.HybridPages
import no.nyta.gjetrlive.phone.hybrid.hybridWebView

private const val BRIDGE_NAME = "gjetrBridge"
private val BRIDGE_ORIGINS = setOf("https://${HybridPages.HOST}")

/**
 * [page]: `agents`, `workspace` or `settings`. [world] and [prefs] are the messages as they would be sent
 * now (ShellCodec); a new value goes to the page once it is ready. [onMessage] gets everything else the page
 * says. [offscreen]: the page sits outside the screen until a panel slides in, and rasters anyway.
 */
@SuppressLint("RequiresFeature") // WEB_MESSAGE_LISTENER is checked first thing.
@Composable
fun ShellPage(
    page: String,
    world: String,
    prefs: String,
    background: Color,
    onMessage: (ShellMessage) -> Unit,
    modifier: Modifier = Modifier,
    offscreen: Boolean = false,
) {
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
        Box(modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) { Text(stringResource(R.string.web_view_unavailable)) }
        return
    }
    val link = remember { ShellLink() }
    val currentWorld by rememberUpdatedState(world)
    val currentPrefs by rememberUpdatedState(prefs)
    val handle by rememberUpdatedState(onMessage)
    LaunchedEffect(world) { link.send("world", world) }
    LaunchedEffect(prefs) { link.send("prefs", prefs) }
    AndroidView(
        factory = { context ->
            hybridWebView(context, HybridPages.shell(page), background, null, page, offscreen) {
                WebViewCompat.addWebMessageListener(this, BRIDGE_NAME, BRIDGE_ORIGINS) { _, message, _, isMainFrame, proxy ->
                    if (!isMainFrame) return@addWebMessageListener
                    val m = message.data?.let(ShellCodec::decode) ?: return@addWebMessageListener
                    if (m == ShellMessage.Ready) {
                        // A reload says ready again: everything once more, to the page that asked.
                        link.ready(proxy, mapOf("world" to currentWorld, "prefs" to currentPrefs))
                    } else {
                        handle(m)
                    }
                }
            }
        },
        update = { it.setBackgroundColor(background.toArgb()) },
        modifier = modifier.fillMaxSize(),
        onRelease = { it.destroy() },
    )
}

/** Where the app's messages go, and what each kind last sent (a world or prefs that did not change is not sent again). Main thread only. */
private class ShellLink {
    private var proxy: JavaScriptReplyProxy? = null
    private val last = HashMap<String, String>()

    @SuppressLint("RequiresFeature")
    fun ready(proxy: JavaScriptReplyProxy, messages: Map<String, String>) {
        this.proxy = proxy
        last.clear()
        messages.forEach { (kind, m) -> send(kind, m) }
    }

    @SuppressLint("RequiresFeature")
    fun send(kind: String, message: String) {
        val p = proxy ?: return
        if (last[kind] == message) return
        last[kind] = message
        p.postMessage(message)
    }
}
