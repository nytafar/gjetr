// An agent's session in the Gjetr plugin's native view, in a WebView (design 07, F2): Settings → Native view
// engine → Web. The page is the bundled native.html in live mode; it reaches the host only through
// SessionBridge3, over a web message listener that answers the app's own origin and nothing else. The
// session is a protocol 3 subscription in the shell's store (Subs3), followed while the page is up and let
// go 30 s after; the terminal counts as looked at while the app is in front (spec 05, 6.1).
package no.nyta.gjetrlive.phone.hybrid

import androidx.activity.compose.BackHandler
import android.annotation.SuppressLint
import kotlin.math.roundToInt
import no.nyta.gjetrlive.phone.graph
import androidx.compose.ui.platform.LocalContext
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.key
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.awaitCancellation
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.HostImage
import no.nyta.gjetrlive.core.HostImages
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.core.LinkState
import no.nyta.gjetrlive.phone.R
import no.nyta.gjetrlive.phone.theme.GjThemes
import no.nyta.gjetrlive.phone.theme.LocalGjTheme

/** The page's end of the listener: the name the page finds on `window`, and the one origin it answers. */
private const val BRIDGE_NAME = "gjetrBridge"
private val BRIDGE_ORIGINS = setOf("https://${HybridPages.HOST}")

@SuppressLint("RequiresFeature") // WEB_MESSAGE_LISTENER is checked first thing; lint doesn't follow the early return.
@Composable
fun WebSessionPane(
    client: CallClient,
    state: ClientState,
    addr: String,
    onOpenTerminal: () -> Unit,
    /** Where the prompt box's text goes instead of the session (CoS: its line's queue, `line.send`); null for the session. */
    sendPrompt: (suspend (String) -> Unit)? = null,
) {
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
        Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) { Text(stringResource(R.string.web_view_unavailable)) }
        return
    }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(client, addr) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            client.setLooking(addr, true)
            try {
                awaitCancellation()
            } finally {
                client.setLooking(addr, false)
            }
        }
    }
    val subs = LocalContext.current.graph.subs
    val alerter = LocalContext.current.graph.alerter
    val graphScope = LocalContext.current.graph.scope

    // The new interface (F3a) has its own theme (ADR-0016), and its own text size on top of the system's.
    val settings = LocalContext.current.graph.settings
    val ui = settings.ui.collectAsState().value
    val theme = LocalGjTheme.current
    // The host's theme has no bundled sheet: the page gets its values before it paints.
    val host = settings.hostTheme.collectAsState().value
    val sheet = host?.css?.takeIf { theme.theme == GjThemes.HOST }
    val textScale = ui.textScale
    val scope = rememberCoroutineScope()
    val current by rememberUpdatedState(state)
    val info by rememberUpdatedState(no.nyta.gjetrlive.phone.rememberTermInfo(addr))
    val openTerminal by rememberUpdatedState(onOpenTerminal)
    // The session's images (ADR-0018), kept across a new page (theme, fonts) for as long as the client lasts.
    val images = remember(client) {
        HostImages({ ref -> client.readImage(ref.sessionKey, ref.record, ref.index).let { HostImage.of(it.mediaType, it.data) } })
    }
    val link = remember(client, addr) { ReplyLink() }
    var markdown by remember(client, addr) { mutableStateOf<PageMessage.Markdown?>(null) }
    val bridge = remember(client, addr) {
        SessionBridge3(
            scope = scope,
            subs = subs,
            addr = addr,
            sendPrompt = sendPrompt,
            term = snapshotFlow {
                val t = info
                TermFacts(t?.attention, current.link == LinkState.UP, t?.name)
            },
            onTerminal = { openTerminal() },
            post = { link.post(it) },
            onMarkdown = { markdown = it },
            onOverlay = { PageOverlay.open = it },
            finished = alerter.finished,
            outlive = graphScope,
        )
    }
    // The page's image viewer is open: Back closes it, not the session.
    BackHandler(enabled = PageOverlay.open) { link.post(BridgeCodec.back()) }
    DisposableEffect(bridge) {
        bridge.start()
        onDispose {
            bridge.stop()
            PageOverlay.open = false
        }
    }
    // The page takes its theme, its fonts and its agent from the URL: a change to any of them, new host values or
    // another agent is a new page.
    key(HybridPages.themeQuery(theme), sheet, addr) { AndroidView(
        factory = { context ->
            hybridWebView(context, HybridPages.session(theme, addr), theme.palette.surface, null, "session", sheet = sheet, images = images) {
                WebViewCompat.addWebMessageListener(this, BRIDGE_NAME, BRIDGE_ORIGINS) { _, message, _, isMainFrame, proxy ->
                    if (!isMainFrame) return@addWebMessageListener
                    link.proxy = proxy
                    message.data?.let(bridge::receive)
                }
            }
        },
        update = { it.settings.textZoom = (it.context.resources.configuration.fontScale * textScale).roundToInt() },
        modifier = Modifier.fillMaxSize(),
        onRelease = { it.destroy() },
    ) }
    markdown?.let { file ->
        MarkdownDocument(client::readMarkdown, file, theme, sheet, textScale, onClose = {
            markdown = null
            link.post(BridgeCodec.markdownClosed())
        })
    }
}

/** Where the app's messages go: the page that posted last (a reload brings a new one). Main thread only. */
private class ReplyLink {
    var proxy: JavaScriptReplyProxy? = null

    @SuppressLint("RequiresFeature") // The pane only runs where WEB_MESSAGE_LISTENER is supported.
    fun post(text: String) {
        proxy?.postMessage(text)
    }
}
