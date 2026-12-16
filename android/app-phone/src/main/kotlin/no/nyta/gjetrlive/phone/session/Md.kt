// Drawing text in the native view (spec 05, 6.5): Markdown from the cache (plain text for the one frame a tree
// isn't ready), our own code fence (language, a copy button that is always there, horizontal scrolling
// inside, over 30 lines folded to 20), DiffBlock without a library, folded output, and links: http(s) in
// Custom Tabs, paths and file:// copied with "Path copied".
package no.nyta.gjetrlive.phone.session

import android.content.ClipData
import android.content.Context
import android.net.Uri
import android.widget.Toast
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.Clipboard
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import com.mikepenz.markdown.compose.components.markdownComponents
import com.mikepenz.markdown.compose.elements.MarkdownCodeFence
import com.mikepenz.markdown.compose.elements.MarkdownHighlightedCode
import com.mikepenz.markdown.m3.Markdown
import com.mikepenz.markdown.m3.elements.MarkdownCheckBox
import com.mikepenz.markdown.m3.markdownColor
import com.mikepenz.markdown.m3.markdownTypography
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.phone.R

/** Copies [text] and says so. */
suspend fun copy(clipboard: Clipboard, context: Context, text: String, label: String = "Gjetr", toast: String? = null) {
    clipboard.setClipEntry(ClipEntry(ClipData.newPlainText(label, text)))
    toast?.let { Toast.makeText(context, it, Toast.LENGTH_SHORT).show() }
}

/** http(s) opens in Custom Tabs; anything else (a path, file://) is copied: "Path copied". */
@Composable
fun rememberLinkHandler(): UriHandler {
    val context = LocalContext.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    val copied = stringResource(R.string.okt_path_copied)
    return remember(context, clipboard) {
        object : UriHandler {
            override fun openUri(uri: String) {
                val scheme = runCatching { Uri.parse(uri).scheme?.lowercase() }.getOrNull()
                if (scheme == "http" || scheme == "https") {
                    runCatching { CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(context, Uri.parse(uri)) }
                } else {
                    scope.launch { copy(clipboard, context, uri.removePrefix("file://"), toast = copied) }
                }
            }
        }
    }
}

/**
 * Markdown for item [key] of session [session]: the cached tree, or the plain text while the tree
 * isn't parsed yet (the cache is filled off the main thread for the whole snapshot before drawing).
 */
@Composable
fun MdBlock(memory: SessionMemory, session: String, key: String, md: String, modifier: Modifier = Modifier, muted: Boolean = false) {
    val cache = memory.markdown
    val version by cache.version.collectAsState()
    val k = remember(session, key, md) { cache.key(session, key, md) }
    val state = remember(k, version) { cache.get(k) }
    LaunchedEffect(k, state == null) { if (state == null) cache.fill(session, listOf(key to md)) }
    val color = if (muted) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface
    CompositionLocalProvider(LocalUriHandler provides rememberLinkHandler(), LocalContentColor provides color) {
        if (state == null) {
            Text(md, modifier = modifier, color = color, style = MaterialTheme.typography.bodyMedium)
        } else {
            Markdown(
                state = state,
                colors = markdownColor(text = color),
                typography = markdownTypography(),
                modifier = modifier.fillMaxWidth(),
                components = markdownComponents(
                    codeFence = { CodeFence(it.content, it.node) },
                    checkbox = { MarkdownCheckBox(it.content, it.node, it.typography.text) },
                ),
            )
        }
    }
}

@Composable
private fun CodeFence(content: String, node: org.intellij.markdown.ast.ASTNode) {
    MarkdownCodeFence(content, node) { code, language, style ->
        CodeBlock(code, language) { shown ->
            MarkdownHighlightedCode(code = shown, language = language, style = style)
        }
    }
}

/** A code block with its language, a copy button (always visible, 48 dp) and "Show all N lines" past 30 lines. */
@Composable
fun CodeBlock(code: String, language: String?, body: @Composable (String) -> Unit = { MonoText(it) }) {
    val context = LocalContext.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    var all by rememberSaveable(code) { mutableStateOf(false) }
    val cut = remember(code) { Fold.head(code) }
    val copied = stringResource(R.string.okt_copied)
    Column(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(language.orEmpty(), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f))
            val label = stringResource(R.string.okt_copy_code)
            IconButton(onClick = { scope.launch { copy(clipboard, context, code, toast = copied) } }, modifier = Modifier.semantics { contentDescription = label }) {
                Text("⧉", style = MaterialTheme.typography.titleMedium)
            }
        }
        body(if (all || cut.hidden == 0) code.trimEnd('\n') else cut.text)
        if (cut.hidden > 0) {
            TextButton(onClick = { all = !all }) {
                Text(if (all) stringResource(R.string.okt_show_less) else stringResource(R.string.okt_show_all_lines, cut.total))
            }
        }
    }
}

/** Monospace without wrapping, scrolled sideways inside (it doesn't take vertical swipes, O16). */
@Composable
fun MonoText(text: String, modifier: Modifier = Modifier, color: Color = Color.Unspecified) {
    Box(
        modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(6.dp))
            .horizontalScroll(rememberScrollState())
            .padding(8.dp),
    ) {
        Text(text, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall, color = color, softWrap = false)
    }
}

/** Output (a tail): over 30 lines or 1000 characters only the end shows, with "Show all N lines" (O5). */
@Composable
fun FoldedOutput(text: String, cutOnHost: Int?) {
    var all by rememberSaveable(text) { mutableStateOf(false) }
    val cut = remember(text) { Fold.tail(text) }
    MonoText(if (all || cut.hidden == 0) text.trimEnd('\n') else cut.text)
    if (cut.hidden > 0) {
        TextButton(onClick = { all = !all }) {
            Text(if (all) stringResource(R.string.okt_show_less) else stringResource(R.string.okt_show_all_lines, cut.total))
        }
    }
    cutOnHost?.let { Text(stringResource(R.string.okt_cut_on_host, it), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
}

private val ADDED = Color(0xFF2E7D32)
private val REMOVED = Color(0xFFC62828)

/** "Changes in this turn": one fold per file with +N −M; `+` green, `−` red, `@@` muted; past 400 lines "Show more". */
@Composable
fun DiffBlock(unified: String, cut: Int?) {
    val files = remember(unified) { Diffs.split(unified) }
    for (file in files) {
        var open by rememberSaveable(unified, file.name) { mutableStateOf(files.size == 1) }
        var more by rememberSaveable(unified, file.name) { mutableStateOf(false) }
        Row(
            Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable { open = !open }.padding(horizontal = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text((if (open) "▾ " else "▸ ") + file.name.ifEmpty { "diff" }, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            Text("+${file.added}", color = ADDED, style = MaterialTheme.typography.labelMedium)
            Text(" −${file.removed}", color = REMOVED, style = MaterialTheme.typography.labelMedium)
        }
        if (open) {
            val shown = if (more || file.lines.size <= Fold.DIFF_LINES) file.lines else file.lines.take(Fold.DIFF_LINES)
            val outline = MaterialTheme.colorScheme.outline
            val text = remember(shown, outline) {
                buildAnnotatedString {
                    shown.forEachIndexed { i, line ->
                        val color = when {
                            line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ") || line.startsWith("index ") -> outline
                            line.startsWith("@@") -> outline
                            line.startsWith("+") -> ADDED
                            line.startsWith("-") -> REMOVED
                            else -> Color.Unspecified
                        }
                        withStyle(SpanStyle(color = color)) { append(line) }
                        if (i < shown.size - 1) append('\n')
                    }
                }
            }
            Box(
                Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(6.dp))
                    .horizontalScroll(rememberScrollState()).padding(8.dp),
            ) {
                Text(text, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall, softWrap = false)
            }
            if (file.lines.size > Fold.DIFF_LINES && !more) TextButton(onClick = { more = true }) { Text(stringResource(R.string.okt_show_more)) }
        }
    }
    cut?.let { Text(stringResource(R.string.okt_cut_on_host, it), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
}
