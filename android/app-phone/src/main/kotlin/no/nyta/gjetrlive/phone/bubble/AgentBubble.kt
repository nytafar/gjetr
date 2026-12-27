// An agent in its bubble: the app's own top bar (title, the counts, the view switch, call) over the app's own
// pane, so it works as the middle of the app does. The counts lead to the list's bubble, where the app opens
// its agents panel.
package no.nyta.gjetrlive.phone.bubble

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.CallPhase
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.core.Feature
import no.nyta.gjetrlive.core.LineOrder
import no.nyta.gjetrlive.core.LineSort
import no.nyta.gjetrlive.core.LinkState
import no.nyta.gjetrlive.core.ResumeWhy
import no.nyta.gjetrlive.phone.AgentPane
import no.nyta.gjetrlive.phone.AgentTab
import no.nyta.gjetrlive.phone.BackStep
import no.nyta.gjetrlive.phone.Center
import no.nyta.gjetrlive.phone.agentTab
import no.nyta.gjetrlive.phone.assistTarget
import no.nyta.gjetrlive.phone.backStep
import no.nyta.gjetrlive.phone.focusedLine
import no.nyta.gjetrlive.phone.frame.CaptionLine
import no.nyta.gjetrlive.phone.frame.LineMenu
import no.nyta.gjetrlive.phone.frame.TopBar
import no.nyta.gjetrlive.phone.frame.WaitCounts
import no.nyta.gjetrlive.phone.frame.barOf
import no.nyta.gjetrlive.phone.frame.rememberVoiceUi
import no.nyta.gjetrlive.phone.graph
import no.nyta.gjetrlive.phone.movedTerminal
import no.nyta.gjetrlive.phone.rememberDialer
import no.nyta.gjetrlive.phone.rememberTermInfo
import no.nyta.gjetrlive.phone.theme.GjScaled
import no.nyta.gjetrlive.phone.theme.LocalGj
import no.nyta.gjetrlive.phone.withInfoLine

@Composable
internal fun AgentBubble(client: CallClient, state: ClientState, opened: String, onAgents: () -> Unit, onOpenCall: () -> Unit) {
    val graph = LocalContext.current.graph
    val scope = rememberCoroutineScope()
    val ui by graph.settings.ui.collectAsState()
    var at by rememberSaveable(opened) { mutableStateOf(opened) }
    val info = rememberTermInfo(at)
    val center = Center.Terminal(at, null)
    // A Codex Gjetr started moves from its server terminal to its TUI at the first turn: follow it.
    val moved = movedTerminal(center, info)
    LaunchedEffect(moved) { moved?.addr?.let { at = it } }
    val lined = withInfoLine(center, info)

    val sessionFeature = Feature.SESSION.wire in state.hostFeatures
    val defaultTab = ui.defaultTab(info?.session)
    val tab = agentTab(info?.session, graph.tabs.tab(at), sessionFeature, defaultTab)
    val back = backStep(center, tab, sessionFeature && info?.session != null, from = null, history = emptyList(), home = null, defaultTab)
    BackHandler(enabled = back is BackStep.ToSession) { graph.tabs.setTab(at, AgentTab.SESSION) }

    val summary by graph.alerter.summary.collectAsState()
    val bar = barOf(state, lined, info, tab, sessionFeature, WaitCounts(summary?.needs ?: 0, summary?.done ?: 0), null)
    val focused = focusedLine(lined, state)
    val call = state.call
    val voice = rememberVoiceUi(state, focused)
    val dialer = rememberDialer(client, state, onOpenCall)
    val callTarget = focused ?: assistTarget(state.lines)
    var picking by remember { mutableStateOf(false) }

    Column(Modifier.fillMaxSize()) {
        TopBar(
            bar,
            pillVoice = voice,
            onWaiting = onAgents,
            onToggleView = { graph.tabs.setTab(at, if (tab == AgentTab.SESSION) AgentTab.TERMINAL else AgentTab.SESSION) },
            onShowMessages = null,
            onCall = if (call == null && state.link == LinkState.UP && callTarget != null) ({ dialer.dial(callTarget) }) else null,
            onPickLine = { picking = true },
            onMute = { call?.let { client.setMuted(!it.muted) } },
            onOpenCall = { if (call?.phase == CallPhase.PARKED) scope.launch { client.resume(ResumeWhy.TAP) } else onOpenCall() },
            onHangUp = { scope.launch { client.hangUp("user") } },
            lineMenu = {
                val lines = LineOrder.arrange(state.lines, null, LineSort.STATE).let { it.pinned + it.rest }
                LineMenu(picking, lines.map { it.id to it.title }, { id -> picking = false; lines.firstOrNull { it.id == id }?.let(dialer.dial) }, { picking = false })
            },
        )
        if (voice != null) CaptionLine(voice.caption, voice.line)
        val dialError by graph.dialError.collectAsState()
        (dialError ?: state.lastError?.message)?.let {
            Text(it, color = LocalGj.current.error, fontSize = GjScaled.textXs, modifier = Modifier.fillMaxWidth().padding(horizontal = GjScaled.space5, vertical = 2.dp))
        }
        Box(Modifier.weight(1f).fillMaxWidth()) { AgentPane(client, state, at, lineId = null, tabButtons = false) }
    }
}
