// The two drawers (spec 04, ch. 2). Left, the workspace: machine chips ("All" + one per machine, an
// unreachable one grey with its why), spaces → tabs → terminals in the document's order, "Outside spaces"
// by machine and folder, settings at the foot. Right, the agents: CoS first, then pinned, then blocked →
// done → working → idle (AgentList in :core); a waiting one shows orange with its short msg. Long press:
// pin/unpin, mark unread, call. The order and the tree are computed in :core and tested there.
package no.nyta.gjetrlive.phone

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationDrawerItem
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.core.AgentList
import no.nyta.gjetrlive.core.AgentRow
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.core.LinkState
import no.nyta.gjetrlive.core.MachineState
import no.nyta.gjetrlive.core.Space
import no.nyta.gjetrlive.core.StopHow
import no.nyta.gjetrlive.core.Term
import no.nyta.gjetrlive.core.TermAttention
import no.nyta.gjetrlive.core.WorkspaceTrees

/** Orange for «waiting», as the plugin's badge. */
private val WAITING = Color(0xFFE8710A)

@Composable
fun attentionColor(a: TermAttention?): Color = when (a) {
    TermAttention.BLOCKED -> WAITING
    TermAttention.WORKING -> MaterialTheme.colorScheme.primary
    TermAttention.DONE -> MaterialTheme.colorScheme.tertiary
    TermAttention.IDLE -> MaterialTheme.colorScheme.outline
    null -> MaterialTheme.colorScheme.outlineVariant
}

@Composable
fun attentionLabel(a: TermAttention?): String = when (a) {
    TermAttention.BLOCKED -> stringResource(R.string.attention_blocked)
    TermAttention.DONE -> stringResource(R.string.attention_done)
    TermAttention.WORKING -> stringResource(R.string.attention_working)
    TermAttention.IDLE -> stringResource(R.string.attention_idle)
    null -> stringResource(R.string.activity_offline)
}

@Composable
private fun Dot(a: TermAttention?) {
    Box(Modifier.size(10.dp).background(attentionColor(a), CircleShape))
}

@Composable
fun WorkspaceDrawer(state: ClientState, selectedAddr: String?, onOpen: (Term) -> Unit, onSettings: () -> Unit, onNewAgent: (Space?) -> Unit) {
    val graph = LocalContext.current.graph
    val machine by graph.settings.machine.collectAsState()
    val view = state.workspace
    // Spaces start folded; these are the ones opened (saved across rotation, not across launches).
    var opened by rememberSaveable { mutableStateOf(listOf<String>()) }
    Column(Modifier.fillMaxHeight()) {
        Text(stringResource(R.string.open_workspace), style = MaterialTheme.typography.titleLarge, modifier = Modifier.padding(16.dp))
        if (view == null) {
            Text(stringResource(R.string.no_workspace), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(horizontal = 16.dp).weight(1f))
        } else {
            MachineChips(state)
            val tree = WorkspaceTrees.build(view, machine)
            LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(vertical = 8.dp)) {
                for (space in tree.spaces) {
                    val terms = space.tabs.flatMap { it.terms }
                    val unfolded = space.id in opened
                    item(key = "space:" + space.id) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.weight(1f).clickable { opened = if (unfolded) opened - space.id else opened + space.id }) {
                                Header(space.name, space.folder, unfolded, terms)
                            }
                            val raw = view.spaces.firstOrNull { it.id == space.id }
                            if (raw != null && state.link == LinkState.UP) {
                                TextButton(onClick = { onNewAgent(raw) }) { Text("＋", style = MaterialTheme.typography.titleMedium) }
                            }
                        }
                    }
                    if (!unfolded) continue
                    for (tab in space.tabs) {
                        // A tab with one terminal is just that terminal; only a fuller one gets a heading.
                        val heading = tabHeading(tab.terms.size)
                        if (heading) item(key = "tab:" + space.id + ":" + tab.id) {
                            Text(tab.label, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(start = 24.dp, top = 6.dp))
                        }
                        items(tab.terms, key = { "t:" + space.id + ":" + tab.id + ":" + it.addr }) { t -> TermItem(t, t.addr == selectedAddr, onOpen, indent = if (heading) 32 else 16) }
                    }
                }
                val outsideOpen = OUTSIDE in opened
                if (tree.outside.isNotEmpty()) item(key = "outside") {
                    Box(Modifier.fillMaxWidth().clickable { opened = if (outsideOpen) opened - OUTSIDE else opened + OUTSIDE }) {
                        Header(stringResource(R.string.outside_spaces), null, outsideOpen, tree.outside.flatMap { g -> g.folders.flatMap { it.second } })
                    }
                }
                if (outsideOpen) for (group in tree.outside) {
                    item(key = "om:" + group.machine) {
                        Text(group.machine, style = MaterialTheme.typography.labelLarge, modifier = Modifier.padding(start = 24.dp, top = 6.dp))
                    }
                    for ((folder, terms) in group.folders) {
                        item(key = "of:" + group.machine + ":" + folder) {
                            Text(folder, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = 32.dp))
                        }
                        items(terms, key = { "ot:" + it.addr }) { t -> TermItem(t, t.addr == selectedAddr, onOpen, indent = 40) }
                    }
                }
            }
        }
        HorizontalDivider()
        if (view != null) {
            NavigationDrawerItem(
                icon = { Text("＋", style = MaterialTheme.typography.titleMedium) },
                label = { Text(stringResource(R.string.new_agent)) },
                selected = false,
                onClick = { onNewAgent(null) },
                modifier = Modifier.padding(horizontal = 8.dp),
            )
        }
        NavigationDrawerItem(
            icon = { Icon(Icons.Filled.Settings, contentDescription = null) },
            label = { Text(stringResource(R.string.settings)) },
            selected = false,
            onClick = onSettings,
            modifier = Modifier.padding(8.dp),
        )
    }
}

/** The "Outside spaces" group's key among the opened ones. */
private const val OUTSIDE = "\u0000outside"

/** The machine filter ("All" + one chip per machine, an unreachable one grey with its why), shared by both panels. */
@Composable
private fun MachineChips(state: ClientState) {
    val view = state.workspace ?: return
    val graph = LocalContext.current.graph
    val machine by graph.settings.machine.collectAsState()
    LazyRow(contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        item { FilterChip(selected = machine == null, onClick = { graph.settings.setMachine(null) }, label = { Text(stringResource(R.string.filter_all)) }) }
        items(WorkspaceTrees.machineNames(view)) { name ->
            val m = view.machines.firstOrNull { it.name == name }
            val down = m?.state == MachineState.UNREACHABLE
            FilterChip(
                selected = machine == name,
                onClick = { graph.settings.setMachine(name) },
                label = {
                    Column {
                        Text(name, color = if (down) MaterialTheme.colorScheme.outline else Color.Unspecified)
                        if (down && m?.why != null) Text(stringResource(R.string.machine_unreachable, m.why!!), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.outline)
                    }
                },
            )
        }
    }
}

/** A space's (or "Outside spaces"'s) heading: folds open and shut; folded, it shows how many and the waiting. */
@Composable
private fun Header(title: String, sub: String?, unfolded: Boolean, terms: List<Term>) {
    Row(Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(
            if (unfolded) Icons.Filled.KeyboardArrowDown else Icons.AutoMirrored.Filled.KeyboardArrowRight,
            contentDescription = stringResource(if (unfolded) R.string.fold else R.string.unfold),
            modifier = Modifier.size(20.dp),
        )
        Spacer(Modifier.width(4.dp))
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
            sub?.takeIf { it.isNotBlank() }?.let { Text(it, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis) }
        }
        if (!unfolded) {
            val blocked = terms.count { it.isAgent && it.attention == TermAttention.BLOCKED }
            if (blocked > 0) {
                Dot(TermAttention.BLOCKED)
                Spacer(Modifier.width(6.dp))
            }
            Text(terms.size.toString(), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
private fun TermItem(t: Term, selected: Boolean, onOpen: (Term) -> Unit, indent: Int) {
    NavigationDrawerItem(
        label = {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Dot(if (t.isAgent) t.attention else null)
                Spacer(Modifier.width(8.dp))
                Text(AgentList.displayName(t), maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                Spacer(Modifier.width(6.dp))
                Text(
                    (t.agent?.takeIf { t.isAgent } ?: stringResource(R.string.shell)) + if (t.pinned) " · " + stringResource(R.string.pinned) else "",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                )
            }
        },
        selected = selected,
        onClick = { onOpen(t) },
        modifier = Modifier.padding(start = indent.dp, end = 8.dp),
    )
}

@Composable
fun AgentDrawer(
    client: CallClient,
    state: ClientState,
    rows: List<AgentRow>,
    selectedKey: String?,
    onOpen: (AgentRow) -> Unit,
    onDial: (AgentRow) -> Unit,
) {
    val machine by LocalContext.current.graph.settings.machine.collectAsState()
    Column(Modifier.fillMaxHeight()) {
        Text(stringResource(R.string.open_agents), style = MaterialTheme.typography.titleLarge, modifier = Modifier.padding(16.dp))
        MachineChips(state)
        LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(top = 8.dp, bottom = 16.dp)) {
            items(agentsOn(rows, machine), key = { it.key }) { row ->
                AgentItem(client, row, row.key == selectedKey, up = state.link == LinkState.UP, onOpen = { onOpen(row) }, onDial = { onDial(row) })
                if (row.isCos) HorizontalDivider()
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun AgentItem(client: CallClient, row: AgentRow, selected: Boolean, up: Boolean, onOpen: () -> Unit, onDial: () -> Unit) {
    val scope = rememberCoroutineScope()
    val menuLabel = stringResource(R.string.pin)
    var menu by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val colors = MaterialTheme.colorScheme
    var confirmStop by remember { mutableStateOf(false) }
    fun stop(how: StopHow) {
        val addr = row.addr ?: return
        scope.launch {
            try {
                client.stopTerm(addr, how)
                error = null
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                error = e.message ?: e.toString()
            }
        }
    }
    fun mark(unread: Boolean = false, pinned: Boolean? = null) {
        val addr = row.addr ?: return
        scope.launch {
            try {
                client.markTerm(addr, unread = unread, pinned = pinned)
                error = null
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                error = e.message ?: e.toString()
            }
        }
    }
    Box {
        Row(
            Modifier
                .fillMaxWidth()
                .background(if (selected) colors.secondaryContainer else Color.Transparent)
                .combinedClickable(onClick = onOpen, onLongClick = { menu = true }, onLongClickLabel = menuLabel)
                .padding(start = 16.dp, end = 4.dp, top = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (!row.isCos) {
                        Dot(row.attention)
                        Spacer(Modifier.width(8.dp))
                    }
                    Text(row.title, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                    if (row.pinned && !row.isCos) Text(" · " + stringResource(R.string.pinned), style = MaterialTheme.typography.labelSmall, color = colors.onSurfaceVariant)
                    if (row.unheard > 0) Text("  " + row.unheard, style = MaterialTheme.typography.labelLarge, color = colors.primary, fontWeight = FontWeight.SemiBold)
                }
                val detail = listOfNotNull(row.where, row.machine).filter { it.isNotBlank() }.joinToString(" · ")
                if (detail.isNotEmpty()) Text(detail, style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (!row.isCos && row.attention == TermAttention.BLOCKED) {
                    Surface(color = WAITING, contentColor = Color.White, shape = MaterialTheme.shapes.small) {
                        Text(
                            attentionLabel(row.attention) + (row.msg?.let { ": $it" } ?: ""),
                            style = MaterialTheme.typography.labelMedium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp),
                        )
                    }
                } else if (!row.isCos) {
                    Text(attentionLabel(row.attention), style = MaterialTheme.typography.labelSmall, color = attentionColor(row.attention))
                }
                error?.let { Text(stringResource(R.string.mark_error, it), style = MaterialTheme.typography.labelSmall, color = colors.error) }
            }
            if (row.lineId != null) CallIconButton(enabled = up, onClick = onDial)
        }
        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
            if (row.addr != null) {
                DropdownMenuItem(
                    text = { Text(stringResource(if (row.pinned) R.string.unpin else R.string.pin)) },
                    onClick = { menu = false; mark(pinned = !row.pinned) },
                )
                DropdownMenuItem(text = { Text(stringResource(R.string.mark_unread)) }, onClick = { menu = false; mark(unread = true) })
            }
            if (row.lineId != null) DropdownMenuItem(text = { Text(stringResource(R.string.call)) }, onClick = { menu = false; onDial() })
            if (row.addr != null && !row.isCos) {
                if (row.attention == TermAttention.WORKING) {
                    DropdownMenuItem(text = { Text(stringResource(R.string.interrupt)) }, onClick = { menu = false; stop(StopHow.INTERRUPT) })
                }
                DropdownMenuItem(text = { Text(stringResource(R.string.stop_agent)) }, onClick = { menu = false; confirmStop = true })
            }
        }
    }
    if (confirmStop) {
        AlertDialog(
            onDismissRequest = { confirmStop = false },
            title = { Text(stringResource(R.string.stop_agent_title, row.title)) },
            text = { Text(stringResource(R.string.stop_agent_text)) },
            confirmButton = { TextButton(onClick = { confirmStop = false; stop(StopHow.KILL) }) { Text(stringResource(R.string.stop_agent)) } },
            dismissButton = { TextButton(onClick = { confirmStop = false }) { Text(stringResource(R.string.cancel)) } },
        )
    }
}
