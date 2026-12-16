// A session's terminal (line.read every ~2 s while visible) and CoS's messages (line.history, with
// line.heard once the unheard results are on screen). Both: call button and a text field (line.send).
package no.nyta.gjetrlive.phone

import no.nyta.gjetrlive.phone.hybrid.WebSessionPane

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Card
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.ui.platform.LocalContext
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SmallFloatingActionButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.core.Feature
import no.nyta.gjetrlive.core.HistoryItem
import no.nyta.gjetrlive.core.HistoryKind
import no.nyta.gjetrlive.core.LineInfo
import no.nyta.gjetrlive.core.LineKind
import no.nyta.gjetrlive.core.LineState
import no.nyta.gjetrlive.core.LinkState
import no.nyta.gjetrlive.core.RequestException
import no.nyta.gjetrlive.phone.session.SessionPane

private const val POLL_MS = 2_000L
private const val SCREEN_LINES = 200
private const val HISTORY_LIMIT = 50
private const val READ_DWELL_MS = 1000L

private fun lineOf(state: ClientState, id: String, kind: LineKind): LineInfo =
    state.lines.firstOrNull { it.id == id } ?: LineInfo(id, kind, id, state = LineState.OFFLINE, unheard = 0)

private fun Exception.short(): String = (this as? RequestException)?.let { "${it.code}: ${it.message}" } ?: (message ?: toString())

@Composable
fun ScreenPollPane(client: CallClient, state: ClientState, lineId: String, notice: String? = null) {
    val line = lineOf(state, lineId, LineKind.SESSION)
    var text by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var wrap by rememberSaveable { mutableStateOf(true) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle

    // Poll while this screen is on top and the app is visible: the back stack entry is only STARTED then.
    LaunchedEffect(client, lineId) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                try {
                    text = client.readLine(lineId, SCREEN_LINES).text
                    error = null
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    error = e.short()
                }
                delay(POLL_MS)
            }
        }
    }

    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(notice ?: "", style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
            TextButton(onClick = { wrap = !wrap }) { Text(stringResource(R.string.wrap_lines) + if (wrap) " ✓" else "") }
        }
        error?.let { Text(stringResource(R.string.read_error, it), color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(horizontal = 16.dp)) }
        Terminal(text, wrap, Modifier.weight(1f).fillMaxWidth().padding(8.dp))
        SendField(client, line, enabled = state.link == LinkState.UP)
    }
}

/** Monospace, scrollable, starts at the bottom and follows new output while you are at the bottom. */
@Composable
private fun Terminal(text: String?, wrap: Boolean, modifier: Modifier) {
    val vertical = rememberScrollState()
    val horizontal = rememberScrollState()
    val scope = rememberCoroutineScope()
    var follow by remember { mutableStateOf(true) }
    LaunchedEffect(vertical) {
        snapshotFlow { vertical.maxValue }.collect { if (follow) vertical.scrollTo(it) }
    }
    LaunchedEffect(vertical) {
        snapshotFlow { vertical.isScrollInProgress }.collect { scrolling ->
            if (!scrolling) follow = vertical.value >= vertical.maxValue - 24
        }
    }
    Box(modifier.background(MaterialTheme.colorScheme.surfaceContainerHighest, MaterialTheme.shapes.small)) {
        if (text == null) {
            Text(stringResource(R.string.loading), modifier = Modifier.padding(12.dp))
        } else {
            val inner = Modifier.fillMaxSize().verticalScroll(vertical).let { if (wrap) it else it.horizontalScroll(horizontal) }
            SelectionContainer(inner) {
                Text(
                    text,
                    fontFamily = FontFamily.Monospace,
                    fontSize = 12.sp,
                    lineHeight = 15.sp,
                    softWrap = wrap,
                    modifier = Modifier.padding(8.dp),
                )
            }
        }
        if (!follow && text != null) {
            SmallFloatingActionButton(
                onClick = { follow = true; scope.launch { vertical.animateScrollTo(vertical.maxValue) } },
                modifier = Modifier.align(Alignment.BottomEnd).padding(8.dp),
            ) { Text(stringResource(R.string.to_bottom), modifier = Modifier.padding(horizontal = 12.dp)) }
        }
    }
}

/** Text to the line (`line.send`, the same dispatch as a spoken handoff). */
@Composable
fun SendField(client: CallClient, line: LineInfo, enabled: Boolean, onSent: () -> Unit = {}) {
    val scope = rememberCoroutineScope()
    var draft by rememberSaveable(line.id) { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    Column(Modifier.padding(horizontal = 8.dp, vertical = 4.dp)) {
        error?.let { Text(stringResource(R.string.send_error, it), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(
                value = draft,
                onValueChange = { draft = it; error = null },
                modifier = Modifier.weight(1f),
                placeholder = { Text(stringResource(R.string.message_hint, line.title)) },
                maxLines = 4,
            )
            IconButton(
                enabled = enabled && draft.isNotBlank(),
                onClick = {
                    val t = draft.trim()
                    scope.launch {
                        try {
                            client.sendText(line.id, t)
                            draft = ""
                            onSent()
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            error = e.short()
                        }
                    }
                },
            ) { Icon(Icons.AutoMirrored.Filled.Send, contentDescription = stringResource(R.string.send)) }
        }
    }
}

/**
 * CoS in the middle: its state at the top, then [Messages | Native]. The native view is CoS's own Codex thread
 * (what it ran and answered), read-only as a thread; its field writes to CoS as Messages's does
 * (`line.send`, into CoS's queue), so a request becomes CoS's next turn there.
 *
 * The new frame passes [shown] (its one view icon in the top bar picks it) and draws no buttons here;
 * with the web engine the native view is the plugin's native view, whose prompt box writes to CoS's queue the same way.
 */
@Composable
fun CosPane(client: CallClient, state: ClientState, lineId: String, shown: CosTab? = null) {
    val line = lineOf(state, lineId, LineKind.COS)
    val sessionFeature = Feature.SESSION.wire in state.hostFeatures
    var picked by rememberSaveable(lineId) { mutableStateOf<CosTab?>(null) }
    val tab = cosTab(sessionFeature, shown ?: picked)
    val viewEngine by LocalContext.current.graph.settings.viewEngine.collectAsState()
    if (shown != null) {
        if (tab == CosTab.SESSION && viewEngine == NativeViewEngine.WEB) {
            WebSessionPane(client, state, lineId, onOpenTerminal = {}, sendPrompt = { client.sendText(lineId, it) })
        } else if (tab == CosTab.SESSION) {
            Column(Modifier.fillMaxSize()) {
                Column(Modifier.weight(1f)) {
                    SessionPane(
                        client, state, addr = lineId, lineId = lineId, memory = LocalContext.current.graph.okt,
                        tocOpen = false, onTocClose = {}, onOpenTerminal = {}, readOnly = true,
                    )
                }
                SendField(client, line, enabled = state.link == LinkState.UP)
            }
        } else {
            CosMessages(client, state, line, lineId)
        }
        return
    }
    Column(Modifier.fillMaxSize()) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            ActivityBadge(line)
            cosStatusDetail(line)?.let {
                Text(it, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        if (sessionFeature) {
            SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 2.dp)) {
                SegmentedButton(
                    selected = tab == CosTab.MESSAGES,
                    onClick = { picked = CosTab.MESSAGES },
                    shape = SegmentedButtonDefaults.itemShape(0, 2),
                ) { Text(stringResource(R.string.cos_messages_tab)) }
                SegmentedButton(
                    selected = tab == CosTab.SESSION,
                    onClick = { picked = CosTab.SESSION },
                    shape = SegmentedButtonDefaults.itemShape(1, 2),
                ) { Text(stringResource(R.string.okt_tab)) }
            }
        }
        if (tab == CosTab.SESSION) {
            Column(Modifier.weight(1f)) {
                SessionPane(
                    client, state, addr = lineId, lineId = lineId, memory = LocalContext.current.graph.okt,
                    tocOpen = false, onTocClose = {}, onOpenTerminal = {}, readOnly = true,
                )
            }
            SendField(client, line, enabled = state.link == LinkState.UP)
        } else {
            CosMessages(client, state, line, lineId)
        }
    }
}

@Composable
private fun CosMessages(client: CallClient, state: ClientState, line: LineInfo, lineId: String) {
    var items by remember { mutableStateOf<List<HistoryItem>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    // Results marked heard here stay highlighted for this visit, after line.heard.
    var fresh by remember { mutableStateOf(emptySet<String>()) }
    var reload by remember { mutableIntStateOf(0) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val listState = rememberLazyListState()

    // Reload when the line changes (a new result, heard, activity) or on request, while visible.
    LaunchedEffect(client, lineId, line.unheard, line.activity, line.changedAt, reload, state.link) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            try {
                val loaded = client.history(lineId, HISTORY_LIMIT)
                items = loaded
                error = null
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                error = e.short()
            }
        }
    }
    // Only results actually read count as heard: on screen (half the row, or half the viewport) for
    // READ_DWELL_MS with the app in front. Results scrolled out of view stay unheard, so the voice still
    // reads them out (e.g. on resuming a held call).
    val marked = remember(lineId) { mutableSetOf<String>() }
    LaunchedEffect(client, lineId, items) {
        val loaded = items ?: return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            snapshotFlow {
                val info = listState.layoutInfo
                val read = readIndices(info.visibleItemsInfo.map { RowSpan(it.index, it.offset, it.size) }, info.viewportStartOffset, info.viewportEndOffset)
                unheardIds(loaded.filterIndexed { i, _ -> i in read }).toSet() - marked
            }.distinctUntilChanged().collectLatest { ids ->
                if (ids.isEmpty()) return@collectLatest
                delay(READ_DWELL_MS)
                try {
                    client.markHeard(lineId, ids.toList())
                    marked += ids
                    fresh = fresh + ids
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    error = e.short()
                }
            }
        }
    }
    LaunchedEffect(items?.size) {
        val n = items?.size ?: 0
        if (n > 0) listState.scrollToItem(n - 1)
    }

    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), horizontalArrangement = Arrangement.End) {
            IconButton(onClick = { reload++ }) { Icon(Icons.Filled.Refresh, contentDescription = stringResource(R.string.refresh)) }
        }
        error?.let { Text(stringResource(R.string.history_error, it), color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(horizontal = 16.dp)) }
        val shown = items
        when {
            shown == null -> Text(stringResource(R.string.loading), modifier = Modifier.weight(1f).padding(16.dp))
            shown.isEmpty() -> Text(stringResource(R.string.history_empty), modifier = Modifier.weight(1f).padding(16.dp))
            else -> LazyColumn(
                Modifier.weight(1f).fillMaxWidth(),
                state = listState,
                contentPadding = PaddingValues(12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                items(shown) { item ->
                    HistoryRow(item, highlighted = item.unheard == true || (item.kind == HistoryKind.RESULT && item.delegationId in fresh))
                }
            }
        }
        SendField(client, line, enabled = state.link == LinkState.UP, onSent = { reload++ })
    }
}

@Composable
private fun HistoryRow(item: HistoryItem, highlighted: Boolean) {
    val colors = MaterialTheme.colorScheme
    val (label, container) = when (item.kind) {
        HistoryKind.SAID -> R.string.history_said to colors.surfaceContainerHigh
        HistoryKind.HEARD -> R.string.history_heard to colors.surfaceContainer
        HistoryKind.RESULT -> R.string.history_result to colors.secondaryContainer
        HistoryKind.DELEGATION -> R.string.history_delegation to colors.surfaceContainerLow
    }
    Card(colors = CardDefaults.cardColors(containerColor = if (highlighted) colors.primaryContainer else container)) {
        Column(Modifier.fillMaxWidth().padding(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(label), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold)
                if (highlighted) {
                    Text(" · " + stringResource(R.string.history_new), style = MaterialTheme.typography.labelLarge, color = colors.primary, fontWeight = FontWeight.SemiBold)
                }
                Text("  " + formatAt(item.at), style = MaterialTheme.typography.labelSmall, color = colors.onSurfaceVariant)
            }
            SelectionContainer { Text(item.text, style = MaterialTheme.typography.bodyMedium) }
        }
    }
}
