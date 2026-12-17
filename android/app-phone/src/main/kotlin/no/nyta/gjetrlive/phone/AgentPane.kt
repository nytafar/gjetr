// An agent in the middle (spec 04, ch. 2; spec 05, 6.1): two views of the same tab, the native view and Terminal.
// The native view is the default when the host offers it (`Term.session`); otherwise Terminal shows and the native view is grey
// with the host's reason (`Term.sessionWhy`). The native view is the plugin's, in a WebView (hybrid/WebSessionPane.kt).
package no.nyta.gjetrlive.phone

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.core.Feature
import no.nyta.gjetrlive.core.Term
import no.nyta.gjetrlive.phone.hybrid.WebSessionPane

/**
 * Which view [term] shows: the reader's pick, else [default] (Settings → Views, per agent type; the native view unless
 * set) when the host offers the native view and has the feature, else the terminal.
 */
fun agentTab(term: Term?, picked: AgentTab?, sessionFeature: Boolean, default: AgentTab = AgentTab.SESSION): AgentTab =
    agentTab(term?.session, picked, sessionFeature, default)

/** The same from `term.info`'s [session]: the session view is offered when the host says it is. */
fun agentTab(session: no.nyta.gjetrlive.core.SessionAgent?, picked: AgentTab?, sessionFeature: Boolean, default: AgentTab = AgentTab.SESSION): AgentTab {
    val offered = sessionFeature && session != null
    return when {
        !offered -> AgentTab.TERMINAL
        picked != null -> picked
        else -> default
    }
}

@Composable
fun AgentPane(
    client: CallClient,
    state: ClientState,
    addr: String?,
    lineId: String?,
    /** Classic shows the native view and Terminal as two buttons here; the new frame has one icon in its top bar instead. */
    tabButtons: Boolean = true,
) {
    val memory = LocalContext.current.graph.tabs
    val ui by LocalContext.current.graph.settings.ui.collectAsState()
    val term = rememberTermInfo(addr)
    // A host that does not answer (link down at the first open) does not keep the pane empty for long.
    var waited by remember(addr) { mutableStateOf(false) }
    LaunchedEffect(addr) {
        kotlinx.coroutines.delay(1_500)
        waited = true
    }
    val sessionFeature = Feature.SESSION.wire in state.hostFeatures
    val tab = agentTab(term?.session, addr?.let { memory.tab(it) }, sessionFeature, ui.defaultTab(term?.session))
    val showTabs = tabButtons && addr != null && term?.isAgent == true && sessionFeature
    Column(Modifier.fillMaxSize()) {
        if (showTabs) {
            val offered = term?.session != null
            SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 2.dp)) {
                SegmentedButton(
                    selected = tab == AgentTab.SESSION,
                    onClick = { memory.setTab(addr!!, AgentTab.SESSION) },
                    enabled = offered,
                    shape = SegmentedButtonDefaults.itemShape(0, 2),
                ) { Text(stringResource(R.string.okt_tab)) }
                SegmentedButton(
                    selected = tab == AgentTab.TERMINAL,
                    onClick = { memory.setTab(addr!!, AgentTab.TERMINAL) },
                    shape = SegmentedButtonDefaults.itemShape(1, 2),
                ) { Text(stringResource(R.string.terminal_tab)) }
            }
            if (!offered) term?.sessionWhy?.let {
                Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(horizontal = 16.dp))
            }
        }
        if (addr != null && term == null && !waited) {
            // Until term.info says whether it has a session view: neither pane, so the terminal does not
            // flash and attach (as the active viewer) only to close when the session view takes over.
            Box(Modifier.fillMaxSize())
        } else if (tab == AgentTab.SESSION && addr != null) {
            WebSessionPane(client, state, addr, onOpenTerminal = { memory.setTab(addr, AgentTab.TERMINAL) })
        } else {
            TerminalPane(client, state, addr, lineId)
        }
    }
}
