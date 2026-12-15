// An agent's session in the Gjetr plugin's native view, in a WebView (design 07, F2): Settings → Native view
// engine → Web. The page is the bundled native.html in live mode; it reaches the host only through
// SessionBridge, over a web message listener that answers the app's own origin and nothing else. The
// session is opened and released as SessionPane does, and the terminal counts as looked at while the
// app is in front (spec 05, 6.1).
package no.nyta.gjetrlive.phone.hybrid

import android.annotation.SuppressLint
import androidx.compose.foundation.isSystemInDarkTheme
import kotlin.math.roundToInt
import no.nyta.gjetrlive.phone.graph
import no.nyta.gjetrlive.phone.UiInterface
import androidx.compose.ui.platform.LocalContext
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.key
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.CircularProgressIndicator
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
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.core.HostMessage
import no.nyta.gjetrlive.core.LinkState
import no.nyta.gjetrlive.core.PromptWhen
import no.nyta.gjetrlive.core.QueueAction
import no.nyta.gjetrlive.core.Sessions
import no.nyta.gjetrlive.core.SettingName
import no.nyta.gjetrlive.core.WaitingAnswer
import no.nyta.gjetrlive.phone.R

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
    var session by remember(addr) { mutableStateOf<Sessions.Session?>(null) }
    LaunchedEffect(client, addr) {
        val s = client.sessions.open(addr)
        session = s
        try {
            awaitCancellation()
        } finally {
            s.release()
            session = null
        }
    }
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
    val s = session
    if (s == null) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
        return
    }

    // The new interface (F3a) has its own night and day, and its own text size on top of the system's.
    val ui = LocalContext.current.graph.settings.ui.collectAsState().value
    val systemDark = isSystemInDarkTheme()
    val dark = if (ui.ui == UiInterface.NEW) ui.dark(systemDark) else systemDark
    val textScale = if (ui.ui == UiInterface.NEW) ui.textScale else 100
    val scope = rememberCoroutineScope()
    val current by rememberUpdatedState(state)
    val openTerminal by rememberUpdatedState(onOpenTerminal)
    val link = remember(s) { ReplyLink() }
    var markdown by remember(s) { mutableStateOf<PageMessage.Markdown?>(null) }
    val bridge = remember(s) {
        SessionBridge(
            scope = scope,
            session = s.asBridgeSession(sendPrompt),
            state = s.state,
            current = { s.state.value },
            applied = s.applied,
            term = snapshotFlow {
                val t = current.workspace?.term(addr)
                TermFacts(t?.attention, current.link == LinkState.UP, t?.name)
            },
            onTerminal = { openTerminal() },
            post = { link.post(it) },
            onMarkdown = { markdown = it },
        )
    }
    DisposableEffect(bridge) {
        bridge.start()
        onDispose { bridge.stop() }
    }
    // The page takes its theme from the URL: a new theme is a new page.
    key(dark) { AndroidView(
        factory = { context ->
            hybridWebView(context, HybridPages.session(dark, addr), if (dark) SURFACE_NATT else SURFACE_DAG, null, "session") {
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
        MarkdownDocument(s, file, dark, textScale, onClose = {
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

private fun Sessions.Session.asBridgeSession(sendPrompt: (suspend (String) -> Unit)?): BridgeSession = object : BridgeSession {
    val s = this@asBridgeSession
    override suspend fun prompt(text: String, whenTo: PromptWhen, promptId: String) =
        if (sendPrompt != null) sendPrompt(text) else s.prompt(text, whenTo, promptId)
    override suspend fun answer(requestId: String, answer: WaitingAnswer): HostMessage.SessionAnswered = s.answer(requestId, answer)
    override suspend fun interrupt() = s.interrupt()
    override suspend fun rowAction(promptId: String, action: QueueAction) = s.rowAction(promptId, action)
    override suspend fun setting(setting: SettingName, value: String) = s.setting(setting, value)
    override suspend fun earlier() = s.earlier()
    override fun retry() = s.retry()
}
