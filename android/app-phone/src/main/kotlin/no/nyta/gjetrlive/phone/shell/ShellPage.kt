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
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.RequestException
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.core.Protocol3
import no.nyta.gjetrlive.core.Subs3
import no.nyta.gjetrlive.phone.R
import no.nyta.gjetrlive.phone.graph
import no.nyta.gjetrlive.phone.hybrid.SessionBridge3
import no.nyta.gjetrlive.phone.hybrid.HybridPages
import no.nyta.gjetrlive.phone.hybrid.hybridWebView

private const val BRIDGE_NAME = "gjetrBridge"
private val BRIDGE_ORIGINS = setOf("https://${HybridPages.HOST}")

/**
 * [page]: `agents`, `workspace` or `settings`. [world] and [prefs] are the messages as they would be sent
 * now (ShellCodec), and [panel] what the frame puts in a panel page (null for none); a new value goes to the
 * page once it is ready. [onMessage] gets everything else the page says. [back]: each time it goes up, the
 * page is sent Back (it said it was inside its own pages). [offscreen]: the page may sit outside the screen
 * until a panel slides in, and rasters anyway.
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
    panel: String? = null,
    back: Int = 0,
) {
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
        Box(modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) { Text(stringResource(R.string.web_view_unavailable)) }
        return
    }
    val link = remember { ShellLink() }
    val subs = LocalContext.current.graph.subs
    val client = LocalContext.current.graph.client
    val scope = rememberCoroutineScope()
    val workspace = remember { ShellWorkspace(subs, scope, link) }
    DisposableEffect(Unit) { onDispose { workspace.stop() } }
    val currentWorld by rememberUpdatedState(world)
    val currentPrefs by rememberUpdatedState(prefs)
    val currentPanel by rememberUpdatedState(panel)
    val handle by rememberUpdatedState(onMessage)
    LaunchedEffect(world) { link.send("world", world) }
    LaunchedEffect(prefs) { link.send("prefs", prefs) }
    LaunchedEffect(panel) { panel?.let { link.send("panel", it) } }
    LaunchedEffect(back) { if (back > 0) link.event(ShellCodec.back()) }
    AndroidView(
        factory = { context ->
            hybridWebView(context, HybridPages.shell(page), background, null, page, offscreen) {
                WebViewCompat.addWebMessageListener(this, BRIDGE_NAME, BRIDGE_ORIGINS) { _, message, _, isMainFrame, proxy ->
                    if (!isMainFrame) return@addWebMessageListener
                    // A request to the host goes on unread, and its answer comes back to the page that asked.
                    message.data?.let(ShellCodec::request)?.let { r ->
                        scope.launch { link.event(ShellCodec.answer(r, if (page == "settings") ({ appRequest(client.value, it) }) else null) { body, timeout -> subs.request(body, timeout) }) }
                        return@addWebMessageListener
                    }
                    val m = message.data?.let(ShellCodec::decode) ?: return@addWebMessageListener
                    if (m == ShellMessage.Ready) {
                        // A reload says ready again: everything once more, to the page that asked.
                        link.ready(proxy, listOfNotNull("world" to currentWorld, "prefs" to currentPrefs, currentPanel?.let { "panel" to it }).toMap())
                        workspace.follow()
                    } else if (m == ShellMessage.Resync) {
                        workspace.follow()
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
internal class ShellLink {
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

    /** A message that is an event, not a state: sent each time, never skipped as unchanged. */
    @SuppressLint("RequiresFeature")
    fun event(message: String) {
        proxy?.postMessage(message)
    }
}

/**
 * The page's workspace subscription (protocol 3): the shell's store hands over what it holds, then what comes,
 * and each message goes to the page as the host sent it. Main thread, but for the store's callback.
 */
internal class ShellWorkspace(private val subs: Subs3, private val scope: CoroutineScope, private val link: ShellLink) {
    private var release: (() -> Unit)? = null

    fun follow() {
        release?.invoke()
        release = subs.subscribe(Protocol3.WHAT_WORKSPACE) { m -> scope.launch { link.event(SessionBridge3.sub(m)) } }
    }

    fun stop() {
        release?.invoke()
        release = null
    }
}

/**
 * A request the app makes itself (ShellCodec.APP_REQUESTS) through [client]: what the host stores, or Claude's
 * hook on a machine. The host's `host.settings` that follows comes to the page in the next prefs.
 */
internal suspend fun appRequest(client: CallClient?, r: ShellRequest): Subs3.Rep {
    val c = client ?: return Subs3.Rep("link-lost", """{"message":"The host is not connected."}""")
    return try {
        when (r.t) {
            "host.setting" -> {
                val (tap, park) = ShellCodec.hostSetting(r)
                val live = ShellCodec.liveSetting(r)
                if (tap == null && park == null && live == null) return Subs3.Rep("bad-message", """{"message":"Nothing to set."}""")
                tap?.let { c.setRequireTap(it) }
                park?.let { c.setParkAfter(it) }
                live?.let { c.setLive(it.kind, it.provider) }
                Subs3.Rep(null, "{}")
            }
            else -> {
                val (machine, action) = ShellCodec.hook(r) ?: return Subs3.Rep("bad-message", """{"message":"Check or install?"}""")
                Subs3.Rep(null, ShellCodec.hookBody(c.claudeHook(machine, action)))
            }
        }
    } catch (e: CancellationException) {
        throw e
    } catch (e: RequestException) {
        Subs3.Rep(e.code, buildJsonObject { put("message", e.message ?: e.code) }.toString())
    } catch (e: IllegalArgumentException) {
        // A value the protocol does not take (a park time out of range).
        Subs3.Rep("bad-message", buildJsonObject { put("message", e.message ?: "Not a value the host takes.") }.toString())
    }
}
