package no.nyta.gjetrlive.phone.hybrid

import android.annotation.SuppressLint
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.webkit.WebViewCompat
import kotlinx.coroutines.CancellationException
import no.nyta.gjetrlive.core.HostMessage
import no.nyta.gjetrlive.core.RequestException
import no.nyta.gjetrlive.phone.R
import no.nyta.gjetrlive.phone.theme.GjScaled
import no.nyta.gjetrlive.phone.theme.ResolvedTheme
import kotlin.math.roundToInt

/** A separate window so opening a document leaves the live WebView and its scroll position in place. */
@SuppressLint("RequiresFeature") // The session pane checks WEB_MESSAGE_LISTENER before offering the reader.
@Composable
internal fun MarkdownDocument(
    read: suspend (sessionKey: String, reference: String) -> HostMessage.SessionMarkdown,
    file: MarkdownLink,
    theme: ResolvedTheme,
    /** The host's theme as a sheet, when the theme is the host's. */
    sheet: String?,
    textScale: Int,
    onClose: () -> Unit,
) {
    var document by remember(file) { mutableStateOf<HostMessage.SessionMarkdown?>(null) }
    var problem by remember(file) { mutableStateOf<String?>(null) }
    val fallback = stringResource(R.string.markdown_unavailable)
    LaunchedEffect(file) {
        try {
            document = read(file.sessionKey, file.reference)
        } catch (e: CancellationException) {
            throw e
        } catch (e: RequestException) {
            problem = e.message ?: fallback
        } catch (_: Exception) {
            problem = fallback
        }
    }
    val background = theme.palette.surface
    val foreground = theme.palette.text
    val loaded = document
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Column(Modifier.fillMaxSize().background(background)) {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TextButton(shape = GjScaled.pill, onClick = onClose) { Text(stringResource(R.string.markdown_close), color = foreground) }
                Text(
                    loaded?.name ?: file.reference.substringAfterLast('/'),
                    Modifier.weight(1f).padding(horizontal = 8.dp),
                    color = foreground,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            when {
                loaded != null -> key(theme, sheet, loaded) {
                    AndroidView(
                        factory = { context ->
                            hybridWebView(context, HybridPages.document(theme), background, null, "document", localResourcesOnly = true, sheet = sheet) {
                                WebViewCompat.addWebMessageListener(this, "gjetrBridge", setOf("https://${HybridPages.HOST}")) { _, message, _, mainFrame, reply ->
                                    if (mainFrame && message.data == "ready") reply.postMessage(loaded.text)
                                }
                            }
                        },
                        update = { it.settings.textZoom = (it.resources.configuration.fontScale * textScale).roundToInt() },
                        modifier = Modifier.fillMaxSize(),
                        onRelease = { it.destroy() },
                    )
                }
                else -> Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                    val error = problem
                    if (error == null) CircularProgressIndicator()
                    else Text(error, color = foreground)
                }
            }
        }
    }
}
