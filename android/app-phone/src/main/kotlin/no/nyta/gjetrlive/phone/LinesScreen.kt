// Home (spec 03): connection, the pinned lines (CoS) as cards, machine chips («Alle» + one per
// machine), sort, and the sessions. A tap opens a line; the phone button calls it.
package no.nyta.gjetrlive.phone

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Badge
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.core.LineInfo
import no.nyta.gjetrlive.core.LineOrder
import no.nyta.gjetrlive.core.LineSort
import no.nyta.gjetrlive.core.LinkState

@Composable
fun sortLabel(sort: LineSort): String = stringResource(
    when (sort) {
        LineSort.STATE -> R.string.sort_state
        LineSort.NAME -> R.string.sort_name
        LineSort.RECENT -> R.string.sort_recent
    },
)

@Composable
fun linkLabel(state: ClientState, address: String): String {
    val host = state.host?.name ?: address
    return when (state.link) {
        LinkState.UP -> stringResource(R.string.link_up, host)
        LinkState.CONNECTING -> stringResource(R.string.link_connecting, host)
        LinkState.DOWN -> stringResource(R.string.link_down, host)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LinesScreen(
    state: ClientState,
    address: String,
    onOpenLine: (LineInfo) -> Unit,
    onDial: (LineInfo) -> Unit,
    onSettings: () -> Unit,
) {
    val graph = LocalContext.current.graph
    val machine by graph.settings.machine.collectAsState()
    val sort by graph.settings.sort.collectAsState()
    val dialError by graph.dialError.collectAsState()
    val up = state.link == LinkState.UP
    val arranged = LineOrder.arrange(state.lines, machine, sort)
    // The remembered filter stays visible as a chip even when that machine has no sessions right now.
    val machines = (LineOrder.machines(state.lines) + listOfNotNull(machine)).distinct()
    var sortMenu by remember { mutableStateOf(false) }

    Column(Modifier.fillMaxSize()) {
        TopAppBar(
            title = {
                Column {
                    Text(stringResource(R.string.app_name))
                    Text(linkLabel(state, address), style = MaterialTheme.typography.bodySmall)
                }
            },
            actions = {
                Box {
                    IconButton(onClick = { sortMenu = true }) {
                        Icon(Icons.AutoMirrored.Filled.List, contentDescription = stringResource(R.string.sort))
                    }
                    DropdownMenu(expanded = sortMenu, onDismissRequest = { sortMenu = false }) {
                        for (s in LineSort.entries) {
                            DropdownMenuItem(
                                text = { Text(sortLabel(s)) },
                                leadingIcon = { RadioButton(selected = s == sort, onClick = null) },
                                onClick = { graph.settings.setSort(s); sortMenu = false },
                            )
                        }
                    }
                }
                IconButton(onClick = onSettings) { Icon(Icons.Filled.Settings, contentDescription = stringResource(R.string.settings)) }
            },
            windowInsets = WindowInsets(0),
        )
        (dialError ?: state.lastError?.message)?.let {
            Text(it, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(horizontal = 16.dp))
        }
        LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(bottom = 16.dp)) {
            items(arranged.pinned, key = { "pin:" + it.id }) { line ->
                PinnedCard(line, up, onOpen = { onOpenLine(line) }, onDial = { onDial(line) })
            }
            if (machines.isNotEmpty()) {
                item(key = "chips") {
                    LazyRow(
                        contentPadding = PaddingValues(horizontal = 16.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        modifier = Modifier.padding(top = 8.dp),
                    ) {
                        item { FilterChip(selected = machine == null, onClick = { graph.settings.setMachine(null) }, label = { Text(stringResource(R.string.filter_all)) }) }
                        items(machines) { m ->
                            FilterChip(selected = machine == m, onClick = { graph.settings.setMachine(m) }, label = { Text(m) })
                        }
                    }
                }
            }
            if (arranged.rest.isEmpty() && state.lines.isNotEmpty()) {
                item(key = "empty") {
                    Text(
                        if (machine != null) stringResource(R.string.no_sessions_machine, machine!!) else stringResource(R.string.no_sessions),
                        style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier.padding(16.dp),
                    )
                }
            }
            items(arranged.rest, key = { it.id }) { line ->
                SessionRow(line, up, onOpen = { onOpenLine(line) }, onDial = { onDial(line) })
                HorizontalDivider(Modifier.padding(start = 16.dp))
            }
        }
    }
}

@Composable
private fun PinnedCard(line: LineInfo, up: Boolean, onOpen: () -> Unit, onDial: () -> Unit) {
    Card(
        onClick = onOpen,
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
    ) {
        Row(Modifier.padding(start = 16.dp, top = 12.dp, bottom = 12.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(line.title, style = MaterialTheme.typography.titleLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Spacer(Modifier.height(4.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    ActivityBadge(line)
                    if (line.unheard > 0) {
                        Spacer(Modifier.width(8.dp))
                        Text(
                            pluralStringResource(R.plurals.unheard, line.unheard, line.unheard),
                            style = MaterialTheme.typography.labelLarge,
                            fontWeight = FontWeight.SemiBold,
                            color = MaterialTheme.colorScheme.primary,
                        )
                    }
                }
            }
            CallIconButton(enabled = up, onClick = onDial)
        }
    }
}

@Composable
private fun SessionRow(line: LineInfo, up: Boolean, onOpen: () -> Unit, onDial: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clickable(onClick = onOpen).padding(start = 16.dp, end = 4.dp, top = 10.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(line.title, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                Spacer(Modifier.width(8.dp))
                ActivityBadge(line)
                if (line.unheard > 0) {
                    Spacer(Modifier.width(6.dp))
                    Badge { Text(line.unheard.toString()) }
                }
            }
            sessionDetail(line).takeIf { it.isNotEmpty() }?.let {
                Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
        }
        CallIconButton(enabled = up, onClick = onDial)
    }
}
