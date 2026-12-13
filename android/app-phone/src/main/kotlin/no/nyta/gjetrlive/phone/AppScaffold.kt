// The main screen (spec 04, ch. 2): the call strip on top, always; under it the top field (☰ · title ·
// machine · state · agents with the waiting count) and the middle (CoS's messages or a terminal); the
// workspace drawer on the left and the agent drawer on the right. Compose's ModalNavigationDrawer only
// opens from the start, so the right one is the same drawer under Rtl with its content back in Ltr.
// Over a list the drawers' own swipes open them; over a terminal (whose own drags must win elsewhere)
// edge swipes do (edgeSwipes); both open from the top field's buttons always, and a swipe closes an
// open one. Back goes where Lasse came from (backStep): an agent's Økt, the drawer, the previous middle.
package no.nyta.gjetrlive.phone

import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.Call
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.Person
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.DrawerState
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.Text
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import no.nyta.gjetrlive.core.AgentList
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.CallPhase
import no.nyta.gjetrlive.core.ResumeWhy
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.core.Feature
import no.nyta.gjetrlive.core.Focus
import no.nyta.gjetrlive.core.FocusView
import no.nyta.gjetrlive.core.LinkState
import no.nyta.gjetrlive.phone.session.AgentTab

@Composable
fun AppScaffold(
    client: CallClient,
    state: ClientState,
    dialer: Dialer,
    requests: StateFlow<UiRequest?>,
    consumed: (UiRequest) -> Unit,
    onOpenCall: () -> Unit,
    onSettings: () -> Unit,
    /** A drawer to open, asked from another screen's edge swipe; [onDrawerAsked] once it is. */
    drawerAsk: DrawerSide? = null,
    onDrawerAsked: () -> Unit = {},
) {
    val context = LocalContext.current
    val graph = context.graph
    val scope = rememberCoroutineScope()
    val left = rememberDrawerState(DrawerValue.Closed)
    val right = rememberDrawerState(DrawerValue.Closed)
    var saved by rememberSaveable { mutableStateOf<String?>(null) }
    val home = assistTarget(state.lines)?.let { Center.Cos(it.id) }
    val center = Center.decode(saved) ?: home
    // The middles before this one, and the drawer this one was picked from (for Back).
    var history by rememberSaveable { mutableStateOf(listOf<String>()) }
    var from by rememberSaveable { mutableStateOf<DrawerSide?>(null) }
    fun show(c: Center?, side: DrawerSide? = null) {
        c ?: return
        val now = center
        if (now != null && now != c) history = pushHistory(history, now.encode())
        from = side
        saved = c.encode()
        scope.launch {
            left.close()
            right.close()
        }
    }
    fun drawer(side: DrawerSide) = if (side == DrawerSide.WORKSPACE) left else right
    LaunchedEffect(drawerAsk) {
        val side = drawerAsk ?: return@LaunchedEffect
        onDrawerAsked()
        drawer(side).open()
    }

    val rows = AgentList.rows(state)
    val waiting = AgentList.waiting(rows)
    val focused = focusedLine(center, state)

    // Intents: a notification opens a line, the call notification the call, the assistant calls CoS.
    val currentDialer by rememberUpdatedState(dialer)
    LaunchedEffect(requests, client) {
        requests.filterNotNull().collect { r ->
            consumed(r)
            when (r) {
                is UiRequest.OpenCall -> client.state.value.call?.let { call ->
                    // The call notification's tap on a parked call brings the voice back (design 06).
                    if (call.phase == CallPhase.PARKED) launch { client.resume(ResumeWhy.TAP) }
                    onOpenCall()
                }
                is UiRequest.OpenLine -> {
                    // On a cold start the lines arrive with welcome; the kind picks the middle.
                    withTimeoutOrNull(5_000) { client.state.first { s -> s.lines.any { it.id == r.lineId } } }
                    show(Center.ofLine(r.lineId, client.state.value))
                }
                is UiRequest.OpenTerm -> show(Center.Terminal(r.addr, r.lineId))
                is UiRequest.DialLine -> {
                    val line = withTimeoutOrNull(5_000) { client.state.first { s -> s.lines.any { it.id == r.lineId } } }
                        ?.lines?.firstOrNull { it.id == r.lineId }
                    if (line != null) currentDialer.dial(line)
                }
                is UiRequest.Assist -> when {
                    client.state.value.call != null -> onOpenCall()
                    graph.settings.assist.value == AssistAction.OPEN_APP -> Unit
                    else -> {
                        val ready = withTimeoutOrNull(10_000) {
                            client.state.first { it.link == LinkState.UP && assistTarget(it.lines) != null }
                        }
                        val target = ready?.let { assistTarget(it.lines) }
                        if (target != null) currentDialer.dial(target)
                        else Toast.makeText(context, R.string.assist_no_cos, Toast.LENGTH_LONG).show()
                    }
                }
            }
        }
    }

    BackHandler(enabled = left.isOpen || right.isOpen) {
        scope.launch {
            left.close()
            right.close()
        }
    }

    var toc by remember { mutableStateOf(false) }
    var newAgent by remember { mutableStateOf<NewAgentAsk?>(null) }
    newAgent?.let { ask ->
        val preferred by graph.settings.machine.collectAsState()
        NewAgentDialog(
            client, state.workspace, ask.space, preferred,
            onStarted = { started ->
                newAgent = null
                scope.launch { left.close() }
                show(Center.Terminal(started.addr, started.lineId))
            },
            onDismiss = { newAgent = null },
        )
    }
    // A terminal keeps its own drags; Økt is a list, so the edge swipes open the drawers there.
    val centerTab = (center as? Center.Terminal)?.addr?.let { a ->
        agentTab(state.workspace?.term(a), graph.okt.tab(a), Feature.SESSION.wire in state.hostFeatures)
    }
    val swipeOpens = center !is Center.Terminal || centerTab == AgentTab.SESSION
    val centerTerm = (center as? Center.Terminal)?.addr?.let { state.workspace?.term(it) }
    val back = backStep(
        center, centerTab, sessionOffered = Feature.SESSION.wire in state.hostFeatures && centerTerm?.session != null,
        from, history.mapNotNull(Center::decode), home,
    )
    fun goBack(step: BackStep) {
        when (step) {
            is BackStep.ToSession -> graph.okt.setTab(step.addr, AgentTab.SESSION)
            is BackStep.Reopen -> {
                from = null
                scope.launch { drawer(step.side).open() }
            }
            is BackStep.To -> {
                history = history.dropLast(1).takeIf { history.lastOrNull()?.let(Center::decode) == step.center } ?: history
                from = null
                saved = step.center.encode()
            }
        }
    }
    // Declared after the drawers' handler, so it wins only while both are closed.
    BackHandler(enabled = back != null && !left.isOpen && !right.isOpen) { back?.let(::goBack) }
    val callTarget = terminalCallTarget(center, state)
    FocusReporter(client, center, centerTab, left.isOpen, right.isOpen)
    CallFrame(
        inCall = state.call != null,
        strip = {
            CallStrip(
                client, state, focused, waiting,
                onDial = dialer.dial,
                onOpenCall = onOpenCall,
                onOpenAgents = { scope.launch { right.open() } },
            )
        },
    ) {
        EndDrawer(
            state = right,
            gesturesEnabled = swipeOpens || right.isOpen,
            drawer = {
                AgentDrawer(
                    client, state, rows,
                    selectedKey = rows.firstOrNull { Center.of(it) == center }?.key,
                    onOpen = { show(Center.of(it), DrawerSide.AGENTS) },
                    onDial = { row -> row.lineId?.let { id -> state.lines.firstOrNull { it.id == id } }?.let(dialer.dial) },
                )
            },
        ) {
            ModalNavigationDrawer(
                drawerState = left,
                gesturesEnabled = swipeOpens || left.isOpen,
                drawerContent = {
                    ModalDrawerSheet(Modifier.width(320.dp)) {
                        WorkspaceDrawer(
                            state,
                            selectedAddr = (center as? Center.Terminal)?.addr,
                            onOpen = { t -> show(Center.Terminal(t.addr, t.lineId), DrawerSide.WORKSPACE) },
                            onSettings = {
                                scope.launch { left.close() }
                                onSettings()
                            },
                            onNewAgent = { space -> newAgent = NewAgentAsk(space) },
                        )
                    }
                },
            ) {
                Column(
                    Modifier.fillMaxSize()
                        // Over a terminal the drawers' own swipes are off; these open them from the edges.
                        .edgeSwipes(enabled = !swipeOpens && !left.isOpen && !right.isOpen) { side -> scope.launch { drawer(side).open() } }
                        .navigationBarsPadding().imePadding(),
                ) {
                    TopField(
                        state, center, waiting,
                        onWorkspace = { scope.launch { left.open() } },
                        onAgents = { scope.launch { right.open() } },
                        onContents = if (centerTab == AgentTab.SESSION) ({ toc = true }) else null,
                        onBack = if (center is Center.Terminal) back?.let { step -> { goBack(step) } } else null,
                        onCall = callTarget?.let { line -> { dialer.dial(line) } },
                    )
                    val dialError by graph.dialError.collectAsState()
                    (dialError ?: state.lastError?.message)?.let {
                        Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 16.dp))
                    }
                    Column(Modifier.weight(1f).fillMaxWidth()) {
                        when (center) {
                            is Center.Cos -> CosPane(client, state, center.lineId)
                            is Center.Terminal -> AgentPane(client, state, center.addr, center.lineId, tocOpen = toc, onTocClose = { toc = false })
                            null -> Text(linkLabel(state, graph.pairing.pairing.value?.address ?: ""), modifier = Modifier.padding(16.dp))
                        }
                    }
                }
            }
        }
    }
}

/** A drawer from the end: the start drawer under Rtl, with drawer and content back in Ltr. */
@Composable
private fun EndDrawer(state: DrawerState, gesturesEnabled: Boolean, drawer: @Composable () -> Unit, content: @Composable () -> Unit) {
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl) {
        ModalNavigationDrawer(
            drawerState = state,
            gesturesEnabled = gesturesEnabled,
            drawerContent = {
                CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                    ModalDrawerSheet(Modifier.width(320.dp)) { drawer() }
                }
            },
        ) {
            CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) { content() }
        }
    }
}

@Composable
private fun TopField(
    state: ClientState,
    center: Center?,
    waiting: Int,
    onWorkspace: () -> Unit,
    onAgents: () -> Unit,
    onContents: (() -> Unit)?,
    onBack: (() -> Unit)? = null,
    onCall: (() -> Unit)? = null,
) {
    val graph = LocalContext.current.graph
    val term = (center as? Center.Terminal)?.addr?.let { state.workspace?.term(it) }
    val line = focusedLine(center, state)
    val title = term?.let(AgentList::displayName) ?: line?.title ?: (center as? Center.Terminal)?.addr ?: stringResource(R.string.app_name)
    val link = if (state.link != LinkState.UP) linkLabel(state, graph.pairing.pairing.value?.address ?: "") else null
    val subtitle = listOfNotNull(
        link,
        term?.machine ?: line?.machine,
        term?.let { if (it.isAgent) attentionLabel(it.attention) else stringResource(R.string.shell) },
        term?.where ?: line?.where,
    ).filter { it.isNotBlank() }.joinToString(" · ")
    Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 2.dp), verticalAlignment = Alignment.CenterVertically) {
        if (onBack != null) {
            IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back)) }
        }
        IconButton(onClick = onWorkspace) { Icon(Icons.Filled.Menu, contentDescription = stringResource(R.string.open_workspace)) }
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (subtitle.isNotEmpty()) Text(subtitle, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (onContents != null) {
            IconButton(onClick = onContents) { Icon(Icons.AutoMirrored.Filled.List, contentDescription = stringResource(R.string.okt_contents)) }
        }
        if (onCall != null && state.link == LinkState.UP) {
            IconButton(onClick = onCall) { Icon(Icons.Filled.Call, contentDescription = stringResource(R.string.call), tint = MaterialTheme.colorScheme.primary) }
        }
        IconButton(onClick = onAgents) {
            BadgedBox(badge = { if (waiting > 0) Badge { Text(waiting.toString()) } }) {
                Icon(Icons.Filled.Person, contentDescription = stringResource(R.string.open_agents))
            }
        }
    }
}

/**
 * `ui.focus` (spec 04, 4.7; spec 05, 7): what is in the middle, with Økt's detail (top turn, the request
 * on screen, following). CallClient bumps the rev on each change and sends after 300 ms of quiet.
 */
@Composable
private fun FocusReporter(client: CallClient, center: Center?, tab: AgentTab?, leftOpen: Boolean, rightOpen: Boolean) {
    val detail by LocalContext.current.graph.okt.focus.collectAsState()
    val focus = when {
        leftOpen -> Focus(FocusView.WORKSPACE)
        rightOpen -> Focus(FocusView.AGENTS)
        center is Center.Cos -> Focus(FocusView.COS, lineId = center.lineId)
        center is Center.Terminal && tab == AgentTab.SESSION ->
            center.addr?.let { detail[it] } ?: Focus(FocusView.SESSION, addr = center.addr, lineId = center.lineId)
        center is Center.Terminal -> Focus(FocusView.TERMINAL, addr = center.addr, lineId = center.lineId)
        else -> null
    }
    LaunchedEffect(client, focus) { client.setFocus(focus) }
}
