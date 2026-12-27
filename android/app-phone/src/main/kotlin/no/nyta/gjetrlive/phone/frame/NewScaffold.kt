// The new interface's main screen (design 07, F3a; Settings → Interface → New): the approved frame from the
// gallery. The voice strip and the bar on top (TopChrome.kt), the middle as before (CoS, or an agent's native
// view or terminal, one icon switching between them), and the two panels as web pages in native frames
// (Panels.kt) fed from `:core` over the shell bridge. Navigation, Back and the intents are the Classic
// screen's (MainNav.kt); only the frame differs.
//
// #10: the frame asks the layout policy (FrameLayout.kt) where each panel goes for this window and the
// reader's picks, and composes the pieces from the answer: a docked panel beside the middle with its resize
// handle (Docks.kt), an overlaid one sliding over it (Panels.kt), the same page either way. A call sits where
// callPlace says: the voice strip in the pane, or the row of its line in the docked agents panel. A docked
// panel does not open by swipe; Back closes an overlaid panel first. On a phone held upright nothing docks
// and the frame is as it was.
package no.nyta.gjetrlive.phone.frame

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.CallPhase
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.core.Feature
import no.nyta.gjetrlive.core.LineInfo
import no.nyta.gjetrlive.core.LineKind
import no.nyta.gjetrlive.core.Role
import no.nyta.gjetrlive.core.LineOrder
import no.nyta.gjetrlive.core.LineSort
import no.nyta.gjetrlive.core.LinkState
import no.nyta.gjetrlive.core.ResumeWhy
import no.nyta.gjetrlive.phone.AgentPane
import no.nyta.gjetrlive.phone.BackStep
import no.nyta.gjetrlive.phone.BarLines
import no.nyta.gjetrlive.phone.Center
import no.nyta.gjetrlive.phone.CosPane
import no.nyta.gjetrlive.phone.CosViews
import no.nyta.gjetrlive.phone.PaneView
import no.nyta.gjetrlive.phone.cosLine
import no.nyta.gjetrlive.phone.cosTerminalAddr
import no.nyta.gjetrlive.phone.cosViews
import no.nyta.gjetrlive.phone.Dialer
import no.nyta.gjetrlive.phone.DrawerSide
import no.nyta.gjetrlive.core.Focus
import no.nyta.gjetrlive.core.FocusView
import no.nyta.gjetrlive.phone.HandleUiRequests
import no.nyta.gjetrlive.phone.R
import no.nyta.gjetrlive.phone.UiRequest
import no.nyta.gjetrlive.phone.agentTab
import no.nyta.gjetrlive.phone.assistTarget
import no.nyta.gjetrlive.phone.backStep
import no.nyta.gjetrlive.phone.edgeSwipes
import no.nyta.gjetrlive.phone.focusedLine
import no.nyta.gjetrlive.phone.withInfoLine
import no.nyta.gjetrlive.phone.rememberTermInfo
import no.nyta.gjetrlive.phone.rememberWorkspaceLines
import no.nyta.gjetrlive.phone.movedTerminal
import no.nyta.gjetrlive.phone.graph
import no.nyta.gjetrlive.phone.linkLabel
import no.nyta.gjetrlive.phone.parked
import no.nyta.gjetrlive.phone.rememberElapsed
import no.nyta.gjetrlive.phone.rememberMainNav
import no.nyta.gjetrlive.phone.AgentTab
import no.nyta.gjetrlive.phone.shell.ShellCodec
import no.nyta.gjetrlive.phone.shell.ShellGo
import no.nyta.gjetrlive.phone.shell.ShellMessage
import no.nyta.gjetrlive.phone.shell.PanelVoice
import no.nyta.gjetrlive.phone.shell.ShellPage
import no.nyta.gjetrlive.phone.shell.VoiceAct
import no.nyta.gjetrlive.phone.shell.ZoneRect
import no.nyta.gjetrlive.phone.shell.rememberShellFeed
import no.nyta.gjetrlive.phone.theme.GjScaled
import no.nyta.gjetrlive.phone.theme.GjTokens
import no.nyta.gjetrlive.phone.theme.LocalGj
import no.nyta.gjetrlive.phone.hybrid.PageOverlay

@Composable
fun NewScaffold(
    client: CallClient,
    state: ClientState,
    dialer: Dialer,
    requests: StateFlow<UiRequest?>,
    consumed: (UiRequest) -> Unit,
    onOpenCall: () -> Unit,
    onSettings: () -> Unit,
    onUsage: () -> Unit,
    drawerAsk: DrawerSide? = null,
    onDrawerAsked: () -> Unit = {},
) {
    val context = LocalContext.current
    val graph = context.graph
    val gj = LocalGj.current
    val scope = rememberCoroutineScope()
    val ui by graph.settings.ui.collectAsState()
    val panels = rememberPanelState()
    // Where the panels go in this window, for the reader's picks (#10).
    val windowWidth = with(LocalDensity.current) { LocalWindowInfo.current.containerSize.width.toDp().value.toInt() }
    val frame = rememberFrameState(ui.frame) { graph.settings.setFrame(it) }
    val layout = frame.layout(windowWidth)
    val overlaid = DrawerSide.entries.filter { !layout.docked(it) }.toSet()
    // A panel that docks (the screen turned, or its pin) is no longer out over the middle.
    LaunchedEffect(overlaid) {
        panels.open?.let { if (it !in overlaid) panels.close() }
    }
    fun openPanel(side: DrawerSide) {
        if (side in overlaid) panels.open(side)
    }
    val home = assistTarget(state.lines)?.let { Center.Cos(it.id) }
    val nav = rememberMainNav(home) { panels.close() }
    val center = nav.center
    val sessionFeature = Feature.SESSION.wire in state.hostFeatures
    val termFeature = Feature.TERM.wire in state.hostFeatures
    // Like the panels, take the protocol 3 workspace from Subs3. The phone does not opt into v1 workspace messages.
    val workspaceLines = rememberWorkspaceLines(graph.subs, termFeature)
    val cosCenter = center as? Center.Cos
    val cosAddr = cosCenter?.let { cosTerminalAddr(it.lineId, state, workspaceLines) }
    val webSession = remember { WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) }
    var cosPicked by rememberSaveable { mutableStateOf<PaneView?>(null) }
    val cosViews = cosCenter?.let { cosViews(sessionFeature && webSession, cosAddr != null, cosPicked) }

    fun show(c: Center, side: DrawerSide? = null) {
        val cos = (c as? Center.Terminal)?.cosLine(state, workspaceLines)
        if (cos != null) cosPicked = PaneView.TERMINAL
        nav.show(cos ?: c, side)
    }

    // A Codex Gjetr started moves from its server terminal to its TUI at the first turn: follow it.
    val centerInfo = rememberTermInfo((center as? Center.Terminal)?.addr)
    val moved = movedTerminal(center, centerInfo)
    // A terminal opened from a panel row or by address has no line until term.info names it (a managed
    // Codex TUI's line is its server's, not hc:<its addr>): the strip, the bar and focus use the named one.
    val lined = withInfoLine(center, centerInfo)
    val linkedCos = (lined as? Center.Terminal)?.cosLine(state, workspaceLines)
    LaunchedEffect(moved, linkedCos) {
        if (linkedCos != null) {
            cosPicked = PaneView.TERMINAL
            nav.replace(linkedCos)
        } else moved?.let(nav::replace)
    }
    LaunchedEffect(drawerAsk) {
        val side = drawerAsk ?: return@LaunchedEffect
        onDrawerAsked()
        openPanel(side)
    }
    HandleUiRequests(client, dialer, requests, consumed, onOpenCall) { c, request ->
        if (c is Center.Cos && request is UiRequest.OpenLine) cosPicked = PaneView.MESSAGES
        show(c)
    }
    BackHandler(enabled = panels.open != null) { panels.close() }

    val addr = (center as? Center.Terminal)?.addr
    val term = centerInfo
    val defaultTab = ui.defaultTab(term?.session)
    val centerTab = addr?.let { agentTab(term?.session, graph.tabs.tab(it), sessionFeature, defaultTab) }
    val back = backStep(center, centerTab, sessionOffered = sessionFeature && term?.session != null, nav.from, nav.history, home, defaultTab)
    fun goBack(step: BackStep) {
        when (step) {
            is BackStep.ToSession -> graph.tabs.setTab(step.addr, AgentTab.SESSION)
            is BackStep.Reopen -> {
                nav.forgetPanel()
                openPanel(step.side)
            }
            is BackStep.To -> nav.backTo(step.center)
        }
    }
    // Declared after the panels' handler, so it wins only while both are out.
    BackHandler(enabled = back != null && panels.open == null) { back?.let(::goBack) }
    // A panel page with a sheet open (its menu, New agent) says so as `depth`; Back closes the sheet first.
    val depths = remember { mutableStateMapOf<DrawerSide, Int>() }
    val backs = remember { mutableStateMapOf<DrawerSide, Int>() }
    val sheetSide = depths.entries.firstOrNull { it.value > 0 }?.key
    BackHandler(enabled = sheetSide != null) { sheetSide?.let { backs[it] = (backs[it] ?: 0) + 1 } }
    FocusReporter(client, lined, centerTab, panels.open == DrawerSide.WORKSPACE, panels.open == DrawerSide.AGENTS)

    fun dialLine(lineId: String?) {
        lineId?.let { id -> state.lines.firstOrNull { it.id == id } }?.let(dialer.dial)
    }

    val summary by graph.alerter.summary.collectAsState()
    val focused = focusedLine(lined, state)
    val bar = barOf(state, lined, term, centerTab, sessionFeature, WaitCounts(summary?.needs ?: 0, summary?.done ?: 0), cosViews)
    val call = state.call
    val voice = rememberVoiceUi(state, focused)
    // A Chief of Staff's call sits on its row in the docked agents panel; any other, in the pane.
    val callLine = if (call != null && state.lines.firstOrNull { it.id == call.lineId }?.kind == LineKind.COS) CallLine.CHIEF else CallLine.AGENT
    val callPlace = callPlace(layout, callLine)
    val paneVoice = voice.takeIf { callPlace == CallPlace.PANE }
    val rowVoice = if (call != null && voice != null && callPlace == CallPlace.AGENTS_PANEL) {
        PanelVoice(
            lineId = call.lineId,
            state = voice.state.name.lowercase(),
            time = voice.time,
            elsewhere = voice.elsewhere,
            caption = voice.caption?.let { (it.role == Role.USER) to it.text },
        )
    } else {
        null
    }
    fun onLine() {
        val c = call ?: return
        // A tap on a parked call brings the voice back (design 06); elsewhere, the strip leads to the line.
        if (c.phase == CallPhase.PARKED) scope.launch { client.resume(ResumeWhy.TAP) }
        if (voice?.elsewhere == true) nav.show(Center.ofLine(c.lineId, state)) else onOpenCall()
    }

    // The panels' pages and what they ask for.
    val feed = rememberShellFeed(state, ShellCodec.key(center))
    val zones = remember { mutableStateMapOf<DrawerSide, List<ZoneRect>>() }
    fun onShell(side: DrawerSide, m: ShellMessage) {
        when (m) {
            ShellMessage.Ready, ShellMessage.Resync -> Unit
            // Picked from a docked panel, the middle does not count as picked from a panel Back would reopen.
            is ShellMessage.Open -> ShellCodec.center(m.key, state)?.let { show(it, side.takeIf { s -> s in overlaid }) }
            is ShellMessage.Call -> dialLine(m.lineId)
            is ShellMessage.Set -> graph.settings.applyShellSet(m.name, m.value)
            is ShellMessage.Go -> {
                panels.close()
                when (m.to) {
                    ShellGo.SETTINGS -> onSettings()
                    ShellGo.USAGE -> onUsage()
                    // Only the settings page asks for these.
                    ShellGo.BACK, ShellGo.ANDROID_NOTIFICATIONS, ShellGo.BATTERY, ShellGo.PAIR, ShellGo.WATCH, ShellGo.ASSISTANT -> Unit
                }
            }
            is ShellMessage.Zones -> zones[side] = m.rects
            ShellMessage.Pin -> {
                panels.close()
                frame.pin(side, layout)
            }
            is ShellMessage.Voice -> call?.let { c ->
                when (m.act) {
                    VoiceAct.OPEN -> onLine()
                    VoiceAct.MUTE -> client.setMuted(!c.muted)
                    VoiceAct.HOLD -> client.setHeld(!c.held)
                    VoiceAct.HANG_UP -> scope.launch { client.hangUp("user") }
                }
            }
            is ShellMessage.Depth -> depths[side] = m.depth
        }
    }
    fun panelMessage(side: DrawerSide): String = ShellCodec.panel(pinOffer(layout, side)?.wire, rowVoice.takeIf { side == DrawerSide.AGENTS })

    val terminalShown = if (cosViews != null) cosViews.shown == PaneView.TERMINAL else center is Center.Terminal && centerTab != AgentTab.SESSION
    var picking by remember { mutableStateOf(false) }
    val callTarget = focused ?: assistTarget(state.lines)

    // One page per panel, moved between docked and overlaid as the layout says.
    val workspacePage = rememberPanelPage {
        ShellPage("workspace", feed.world, feed.prefs, gj.surface, { onShell(DrawerSide.WORKSPACE, it) }, offscreen = true, panel = panelMessage(DrawerSide.WORKSPACE), back = backs[DrawerSide.WORKSPACE] ?: 0)
    }
    val agentsPage = rememberPanelPage {
        ShellPage("agents", feed.world, feed.prefs, gj.surface, { onShell(DrawerSide.AGENTS, it) }, offscreen = true, panel = panelMessage(DrawerSide.AGENTS), back = backs[DrawerSide.AGENTS] ?: 0)
    }
    val page = { side: DrawerSide -> if (side == DrawerSide.WORKSPACE) workspacePage else agentsPage }
    // The middle keeps clear of the system bars, but not on a side a docked panel already covers.
    val middleInsets = WindowInsets.systemBars.only(
        DrawerSide.entries.filter { it in overlaid }
            .fold(WindowInsetsSides.Vertical) { acc, side -> acc + if (side == DrawerSide.WORKSPACE) WindowInsetsSides.Start else WindowInsetsSides.End },
    )

    PanelFrame(
        panels,
        overlay = { side -> (layout.place(side) as? PanelPlace.Overlay)?.width?.dp },
        zones = { zones[it].orEmpty() },
        page = page,
    ) {
        DockedFrame(layout, frame, windowWidth, page) {
            Column(
                Modifier.weight(1f).fillMaxSize().background(gj.canvas)
                    .edgeSwipes(enabled = panels.open == null && !PageOverlay.open, overTerminal = terminalShown, sides = overlaid) { side -> openPanel(side) }
                    .windowInsetsPadding(middleInsets).imePadding(),
            ) {
                val twoLines = ui.barLines == BarLines.TWO
                if (paneVoice != null && twoLines && call != null) {
                    PaneVoice(
                        paneVoice,
                        onLine = ::onLine,
                        onMute = { client.setMuted(!call.muted) },
                        onHold = { client.setHeld(!call.held) },
                        onHangUp = { scope.launch { client.hangUp("user") } },
                    )
                }
                TopBar(
                    bar,
                    pillVoice = paneVoice.takeIf { !twoLines },
                    onWaiting = { openPanel(DrawerSide.AGENTS) },
                    onToggleView = {
                        cosViews?.switchTo?.let { cosPicked = it }
                        addr?.let { a -> graph.tabs.setTab(a, if (centerTab == AgentTab.SESSION) AgentTab.TERMINAL else AgentTab.SESSION) }
                    },
                    onShowMessages = if (cosViews?.offerMessages == true) ({ cosPicked = PaneView.MESSAGES }) else null,
                    onCall = if (call == null && state.link == LinkState.UP && callTarget != null) ({ dialer.dial(callTarget) }) else null,
                    onPickLine = { picking = true },
                    onMute = { call?.let { client.setMuted(!it.muted) } },
                    onOpenCall = ::onLine,
                    onHangUp = { scope.launch { client.hangUp("user") } },
                    lineMenu = {
                        val arranged = LineOrder.arrange(state.lines, null, LineSort.STATE)
                        LineMenu(picking, (arranged.pinned + arranged.rest).map { it.id to it.title }, { id -> picking = false; dialLine(id) }, { picking = false })
                    },
                )
                if (paneVoice != null && !twoLines) CaptionLine(paneVoice.caption, paneVoice.line)
                val dialError by graph.dialError.collectAsState()
                (dialError ?: state.lastError?.message)?.let {
                    Text(it, color = gj.error, fontSize = GjScaled.textXs, modifier = Modifier.fillMaxWidth().padding(horizontal = GjScaled.space5, vertical = 2.dp))
                }
                Box(Modifier.weight(1f).fillMaxWidth()) {
                    when (center) {
                        is Center.Cos -> CosPane(client, state, center.lineId, cosViews?.shown ?: PaneView.MESSAGES, cosAddr) {
                            cosPicked = if (cosAddr != null) PaneView.TERMINAL else PaneView.MESSAGES
                        }
                        is Center.Terminal -> AgentPane(client, state, center.addr, center.lineId, tabButtons = false)
                        null -> Text(linkLabel(state, graph.pairing.pairing.value?.address ?: ""), color = gj.textMuted, modifier = Modifier.padding(GjScaled.space5))
                    }
                }
            }
        }
    }
}

/** The voice session as a bar or strip shows it, with [focused] the line in view; null without a call. */
@Composable
internal fun rememberVoiceUi(state: ClientState, focused: LineInfo?): VoiceUi? {
    val connectedAt by LocalContext.current.graph.connectedAt.collectAsState()
    val elapsed = rememberElapsed(connectedAt)
    return state.call?.let {
        VoiceUi(
            line = state.lines.firstOrNull { l -> l.id == it.lineId }?.title ?: it.lineId,
            state = voiceState(it, state.captions),
            time = elapsed.takeUnless { _ -> it.parked },
            elsewhere = voiceElsewhere(it, focused),
            caption = liveCaption(it, state.captions),
        )
    }
}

/** The bar for what is in the middle: its name, where it is, its mark in its state, and the view switch. */
@Composable
internal fun barOf(
    state: ClientState,
    center: Center?,
    term: no.nyta.gjetrlive.core.TermInfo3?,
    tab: AgentTab?,
    sessionFeature: Boolean,
    counts: WaitCounts,
    cosViews: CosViews?,
): BarUi {
    val graph = LocalContext.current.graph
    val link = if (state.link != LinkState.UP) linkLabel(state, graph.pairing.pairing.value?.address ?: "") else null
    val line = focusedLine(center, state)
    return when {
        term != null -> BarUi(
            title = term.name,
            sub = listOfNotNull(link, term.machine, term.where ?: term.cwd).filter { it.isNotBlank() }.joinToString(" · "),
            agent = term.agent,
            look = rowLook(term),
            counts = counts,
            switchTo = if (term.isAgent && sessionFeature && term.session != null) {
                if (tab == AgentTab.SESSION) PaneView.TERMINAL else PaneView.SESSION
            } else null,
        )
        line != null -> BarUi(
            title = line.title,
            sub = listOfNotNull(
                link,
                if (line.kind == LineKind.COS) "CoS" else line.machine,
                line.subtitle ?: line.where,
            ).filter { it.isNotBlank() }.joinToString(" · "),
            agent = if (line.kind == LineKind.COS) "cos" else line.agent,
            look = rowLook(line),
            counts = counts,
            switchTo = cosViews?.switchTo,
        )
        else -> BarUi(
            title = (center as? Center.Terminal)?.addr ?: stringResource(R.string.app_name),
            sub = link.orEmpty(),
            agent = null,
            look = RowLook.IDLE,
            counts = counts,
        )
    }
}

/**
 * `ui.focus` (spec 04, 4.7; spec 05, 7): what is in the middle. CallClient bumps the rev on each change and
 * sends after 300 ms of quiet.
 */
@Composable
private fun FocusReporter(client: CallClient, center: Center?, tab: AgentTab?, leftOpen: Boolean, rightOpen: Boolean) {
    val focus = when {
        leftOpen -> Focus(FocusView.WORKSPACE)
        rightOpen -> Focus(FocusView.AGENTS)
        center is Center.Cos -> Focus(FocusView.COS, lineId = center.lineId)
        center is Center.Terminal && tab == AgentTab.SESSION -> Focus(FocusView.SESSION, addr = center.addr, lineId = center.lineId)
        center is Center.Terminal -> Focus(FocusView.TERMINAL, addr = center.addr, lineId = center.lineId)
        else -> null
    }
    LaunchedEffect(client, focus) { client.setFocus(focus) }
}
