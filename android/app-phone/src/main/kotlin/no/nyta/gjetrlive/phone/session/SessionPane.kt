// The native view in the middle (spec 05, 6.1-6.4): one LazyColumn of flat rows keyed by the host's keys, then the
// to-do chip, the prompt rows, the waiting card or the write field, and the session bar.
//
// Following (U50-U52): `following` turns on when the last row is visible, and off only when the reader's
// own drag moves the list up (NestedScrollSource.UserInput); the keyboard, new heights and new rows never
// turn it off. While following, the list is pinned to the bottom after each change, after layout.
// Otherwise "↓ New messages" counts what arrived. A tap or a drag down on the conversation puts the
// keyboard away; the draft stays (U105). The reading place lives in SessionMemory per session key (U53).
package no.nyta.gjetrlive.phone.session

import android.provider.Settings
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SmallFloatingActionButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.core.ClosedReason
import no.nyta.gjetrlive.core.Earlier
import no.nyta.gjetrlive.core.Focus
import no.nyta.gjetrlive.core.FocusView
import no.nyta.gjetrlive.core.Item
import no.nyta.gjetrlive.core.LinkState
import no.nyta.gjetrlive.core.RequestException
import no.nyta.gjetrlive.core.SessionPhase
import no.nyta.gjetrlive.core.Sessions
import no.nyta.gjetrlive.phone.R
import no.nyta.gjetrlive.phone.usageShelf

@Composable
fun SessionPane(
    client: CallClient,
    state: ClientState,
    addr: String,
    lineId: String?,
    memory: SessionMemory,
    tocOpen: Boolean,
    onTocClose: () -> Unit,
    onOpenTerminal: () -> Unit,
    /**
     * Read only (CoS's own Codex thread): no write field, no settings, no terminal to open, and not
     * a terminal the user is looking at (`term.looking`).
     */
    readOnly: Boolean = false,
) {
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
    // In the middle with the app in front: herdr.seen follows, as for the terminal (spec 05, 6.1).
    if (!readOnly) LaunchedEffect(client, addr) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            client.setLooking(addr, true)
            try {
                awaitCancellation()
            } finally {
                client.setLooking(addr, false)
            }
        }
    }
    DisposableEffect(addr) { onDispose { memory.focus.value = memory.focus.value - addr } }

    val s = session
    if (s == null) {
        Centered { CircularProgressIndicator() }
        return
    }
    val ui by s.state.collectAsState()
    LaunchedEffect(ui.rotations) { ui.replacedKey?.let(memory::forget) }

    // The link's grace (U14): a drop shorter than 4 s isn't shown.
    var linkProblem by remember { mutableStateOf(false) }
    LaunchedEffect(state.link) {
        if (state.link == LinkState.UP) linkProblem = false else {
            delay(4_000)
            linkProblem = true
        }
    }

    val view = ui.view
    when {
        view == null -> when (val p = ui.phase) {
            is SessionPhase.Failed -> Notice(p.message.ifBlank { stringResource(R.string.okt_unavailable, p.code) }, stringResource(R.string.okt_open_terminal), onOpenTerminal.takeUnless { readOnly })
            is SessionPhase.Closed -> Notice(closedText(p.reason), stringResource(R.string.okt_open_terminal), onOpenTerminal.takeUnless { readOnly })
            else -> Centered { if (linkProblem) Text(stringResource(R.string.term_waiting)) else CircularProgressIndicator() }
        }
        else -> SessionBody(client, state, addr, lineId, memory, s, ui, view, linkProblem, tocOpen, onTocClose, onOpenTerminal, readOnly)
    }
}

@Composable
private fun closedText(reason: ClosedReason): String = stringResource(
    when (reason) {
        ClosedReason.NO_SESSION -> R.string.okt_closed_no_session
        ClosedReason.EXITED -> R.string.okt_closed_exited
        ClosedReason.SWITCHED -> R.string.okt_closed_switched
        ClosedReason.HOST -> R.string.okt_closed_host
    },
)

@Composable
private fun Centered(content: @Composable () -> Unit) {
    Box(Modifier.fillMaxSize().padding(16.dp), contentAlignment = Alignment.Center) { content() }
}

@Composable
private fun Notice(text: String, action: String, onAction: (() -> Unit)?) {
    Column(Modifier.fillMaxSize().padding(16.dp)) {
        Text(text, style = MaterialTheme.typography.bodyMedium)
        if (onAction != null) TextButton(onClick = onAction) { Text(action) }
    }
}

@Composable
private fun SessionBody(
    client: CallClient,
    state: ClientState,
    addr: String,
    lineId: String?,
    memory: SessionMemory,
    session: Sessions.Session,
    ui: no.nyta.gjetrlive.core.SessionUi,
    view: no.nyta.gjetrlive.core.SessionView,
    linkProblem: Boolean,
    tocOpen: Boolean,
    onTocClose: () -> Unit,
    onOpenTerminal: () -> Unit,
    readOnly: Boolean,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val keyboard = LocalSoftwareKeyboardController.current
    val focusManager = LocalFocusManager.current
    val key = view.sessionKey
    val folds = memory.folds(key)
    val list = remember(key) { memory.list(key) }
    var following by remember(key) { mutableStateOf(memory.following(key)) }
    fun follow(v: Boolean) {
        following = v
        memory.setFollowing(key, v)
    }

    // The whole snapshot's Markdown is parsed off the main thread before the list is drawn (P5).
    var ready by remember(key) { mutableStateOf(false) }
    LaunchedEffect(key, view.rev, view.turns.size) {
        memory.markdown.fill(key, SessionRows.markdown(view))
        ready = true
    }
    val rows = remember(view, folds.toMap()) { SessionRows.build(view, folds) }
    val reduceMotion = remember {
        Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
    }

    // Unfollow only on the reader's own upward drag; a drag down also puts the keyboard away (U105).
    val connection = remember(key) {
        object : NestedScrollConnection {
            override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                if (source == NestedScrollSource.UserInput && available.y > 0f) {
                    if (following) follow(false)
                    keyboard?.hide()
                }
                return Offset.Zero
            }
        }
    }
    LaunchedEffect(list) {
        snapshotFlow { !list.canScrollForward }.distinctUntilChanged().collect { atBottom -> if (atBottom && !following) follow(true) }
    }
    // Pinned to the bottom after each change while following, after layout.
    var newSince by remember(key) { mutableIntStateOf(rows.size) }
    LaunchedEffect(rows.size, rows.lastOrNull()?.key, view.rev, ready, following) {
        if (!ready) return@LaunchedEffect
        if (following) {
            newSince = rows.size
            if (rows.isNotEmpty()) {
                if (reduceMotion) list.scrollToItem(rows.lastIndex) else list.animateScrollToItem(rows.lastIndex)
            }
        }
    }

    // ui.focus detail: the top visible turn, the request on screen, following (spec 05, 7).
    LaunchedEffect(addr, list, view.pending?.id, following) {
        snapshotFlow { list.firstVisibleItemIndex }.distinctUntilChanged().collect { i ->
            val turnId = when (val r = rows.getOrNull(i)) {
                is SessionRow.Prompt -> r.turn.id
                is SessionRow.Entry -> r.turn.id
                is SessionRow.Call -> r.turn.id
                is SessionRow.More -> r.turn.id
                is SessionRow.Foot -> r.turn.id
                else -> view.turns.firstOrNull()?.id
            }
            memory.focus.value = memory.focus.value + (addr to Focus(FocusView.SESSION, addr, lineId, turnId, view.pending?.id, following))
        }
    }

    var copyRequest by remember { mutableStateOf<CopyRequest?>(null) }
    var todoSheet by remember { mutableStateOf<Item.Todo?>(null) }
    var contextSheet by remember { mutableStateOf(false) }
    var planSheet by remember { mutableStateOf<String?>(null) }
    var earlierError by remember { mutableStateOf<String?>(null) }
    val term = state.workspace?.term(addr)
    val composer = Composer.of(term, view, state.link == LinkState.UP)

    fun loadEarlier() {
        val anchor = list.layoutInfo.visibleItemsInfo.firstOrNull { it.key != SessionRow.Header.key && it.key != "earlier" }
        val anchorKey = anchor?.key
        val offset = anchor?.offset ?: 0
        scope.launch {
            try {
                session.earlier()
                earlierError = null
                // Keep the reading place: the first visible row stays where it was.
                val rowsNow = SessionRows.build(session.state.value.view ?: return@launch, folds)
                val i = rowsNow.indexOfFirst { it.key == anchorKey }
                if (i >= 0) list.scrollToItem(i, -offset)
            } catch (e: CancellationException) {
                throw e
            } catch (e: RequestException) {
                earlierError = e.message ?: e.code
            }
        }
    }

    BoxWithConstraints(Modifier.fillMaxSize()) {
        val fieldMax = maxHeight / 3
        val cardMax = maxHeight / 2
        Column(Modifier.fillMaxSize()) {
            val problem = view.problem ?: if (linkProblem) stringResource(R.string.term_waiting) else null
            problem?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 12.dp)) }
            (ui.phase as? SessionPhase.Closed)?.let { Text(closedText(it.reason), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 12.dp)) }
            Box(Modifier.weight(1f).fillMaxWidth()) {
                if (!ready) {
                    Centered { CircularProgressIndicator() }
                } else {
                    LazyColumn(
                        state = list,
                        modifier = Modifier.fillMaxSize().nestedScroll(connection).pointerInput(Unit) {
                            detectTapGestures(onTap = {
                                focusManager.clearFocus()
                                keyboard?.hide()
                            })
                        },
                    ) {
                        items(rows, key = { it.key }, contentType = { it.contentType }) { row ->
                            when (row) {
                                SessionRow.Header -> SessionHeader(view.info, home = null)
                                is SessionRow.LoadEarlier -> Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp)) {
                                    TextButton(onClick = ::loadEarlier, enabled = !ui.loadingEarlier, modifier = Modifier.heightIn(min = 48.dp)) {
                                        Text(
                                            if (ui.loadingEarlier) stringResource(R.string.loading)
                                            else row.count?.let { pluralStringResource(R.plurals.okt_load_earlier_n, it, it) } ?: stringResource(R.string.okt_load_earlier),
                                        )
                                    }
                                    earlierError?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
                                }
                                is SessionRow.Prompt -> PromptBlock(row.turn) { copyRequest = it }
                                is SessionRow.Entry -> ItemRow(
                                    memory, key, row.turn, row.item, row.open,
                                    toggle = { folds[row.key] = !row.open },
                                    onCopy = { copyRequest = it },
                                    onTodo = { todoSheet = it },
                                )
                                is SessionRow.Call -> CallRow(memory, key, row.turn, row.call) { copyRequest = it }
                                is SessionRow.More -> MoreCalls(row.more)
                                is SessionRow.Foot -> TurnFoot(row.turn)
                            }
                        }
                        if (view.turns.isEmpty() && view.earlier == Earlier.Count(0)) {
                            item(key = "empty") {
                                Text(stringResource(R.string.okt_empty), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp))
                            }
                        }
                    }
                    if (!following) {
                        val fresh = (rows.size - newSince).coerceAtLeast(0)
                        SmallFloatingActionButton(
                            onClick = {
                                follow(true)
                                scope.launch { if (rows.isNotEmpty()) list.scrollToItem(rows.lastIndex) }
                            },
                            modifier = Modifier.align(Alignment.BottomEnd).padding(12.dp),
                        ) {
                            Text(
                                if (fresh > 0) stringResource(R.string.okt_new_messages, fresh) else stringResource(R.string.okt_jump_last),
                                modifier = Modifier.padding(horizontal = 12.dp),
                            )
                        }
                    }
                }
            }
            currentTodo(view)?.let { t -> TodoChip(t) { todoSheet = t.list } }
            val pending = view.pending
            if (!readOnly) {
                PromptRows(session, ui, view.rows)
                if (pending != null) {
                    WaitingCard(memory, key, session, pending, cardMax, onOpenTerminal, onPlan = { planSheet = it })
                } else {
                    Composer(memory, key, session, composer, fieldMax)
                }
            }
            // Read only: the bar still shows model, effort and mode, without changing them.
            SessionBar(
                view.info,
                enabled = !readOnly && pending == null && state.link == LinkState.UP,
                onSet = { name, value -> session.setting(name, value) },
                onContext = { contextSheet = true },
            )
        }
    }

    copyRequest?.let { CopySheet(it) { copyRequest = null } }
    todoSheet?.let { TodoSheet(it) { todoSheet = null } }
    if (contextSheet) {
        val usage by usageShelf(LocalContext.current).view.collectAsState()
        ContextSheet(view.info, usage.account(view.info.account)) { contextSheet = false }
    }
    planSheet?.let { PlanSheet(memory, key, it) { planSheet = null } }
    if (tocOpen) {
        TocSheet(
            view,
            onPick = { e ->
                onTocClose()
                follow(false)
                val i = rows.indexOfFirst { it.key == e.rowKey }
                if (i >= 0) scope.launch { list.scrollToItem(i) }
            },
            onDismiss = onTocClose,
        )
    }
}

/** The write field and its sending, with the draft kept per session in [memory] (spec 05, 6.7). */
@Composable
private fun Composer(memory: SessionMemory, key: String, session: Sessions.Session, composer: Composer, fieldMax: androidx.compose.ui.unit.Dp) {
    val scope = rememberCoroutineScope()
    var draft by remember(key) { mutableStateOf(memory.draft(key)) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    PromptBox(
        draft = draft,
        onDraft = {
            draft = it
            memory.setDraft(key, it)
            error = null
        },
        composer = composer,
        maxHeight = fieldMax,
        busy = busy,
        error = error,
        onSend = { text ->
            val whenTo = composer.whenTo ?: return@PromptBox
            busy = true
            draft = ""
            memory.setDraft(key, "")
            scope.launch {
                try {
                    session.prompt(text, whenTo)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: RequestException) {
                    // The local row keeps the text with "Retry"; the error shows there.
                    if (text.trimStart().startsWith("/")) error = e.message ?: e.code
                } finally {
                    busy = false
                }
            }
        },
        onStop = {
            scope.launch {
                try {
                    session.interrupt()
                } catch (e: CancellationException) {
                    throw e
                } catch (e: RequestException) {
                    error = e.message ?: e.code
                }
            }
        },
    )
}
