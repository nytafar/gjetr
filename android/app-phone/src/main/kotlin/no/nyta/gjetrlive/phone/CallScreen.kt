// The call, full screen (spec 03): line, time, captions, mute, hold, hold music, audio route, hang up. Minimise
// goes back to where you were; the call bar brings you here again.
package no.nyta.gjetrlive.phone

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.CallPhase
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.core.ResumeWhy
import no.nyta.gjetrlive.core.Role
import no.nyta.gjetrlive.phone.theme.GjScaled

@Composable
fun CallScreen(client: CallClient, state: ClientState, onMinimize: () -> Unit) {
    val graph = LocalContext.current.graph
    val scope = rememberCoroutineScope()
    val call = state.call ?: return
    val line = state.lines.firstOrNull { it.id == call.lineId }
    val title = line?.title ?: call.lineId
    val surface by graph.surface.collectAsState()
    val connectedAt by graph.connectedAt.collectAsState()
    val elapsed = rememberElapsed(connectedAt)

    Column(Modifier.fillMaxSize().padding(16.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = onMinimize) {
                Icon(Icons.Filled.KeyboardArrowDown, contentDescription = stringResource(R.string.minimize))
            }
        }
        Text(title, style = MaterialTheme.typography.headlineMedium, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth())
        Text(
            listOfNotNull(callStatus(call, title), elapsed.takeUnless { call.parked }).joinToString(" · "),
            style = MaterialTheme.typography.bodyLarge,
            textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth(),
            color = if (call.held) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.height(16.dp))

        val captions = state.captions.filter { it.lineId == call.lineId }
        val listState = rememberLazyListState()
        LaunchedEffect(captions.size, captions.lastOrNull()?.text) {
            if (captions.isNotEmpty()) listState.animateScrollToItem(captions.size - 1)
        }
        LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = listState, verticalArrangement = Arrangement.spacedBy(8.dp)) {
            items(captions) { c ->
                val who = if (c.role == Role.USER) stringResource(R.string.caption_you) else title
                Column {
                    Text(who, style = MaterialTheme.typography.labelSmall)
                    Text(
                        c.text,
                        style = MaterialTheme.typography.bodyLarge,
                        color = if (c.final) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }

        surface?.let { s ->
            val routes by s.routes.collectAsState()
            if (routes.available.size > 1) {
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(vertical = 8.dp)) {
                    items(routes.available, key = { it.identifier.toString() }) { ep ->
                        FilterChip(
                            selected = routes.current?.identifier == ep.identifier,
                            onClick = { s.requestRoute(ep) },
                            label = { Text(ep.name.toString()) },
                        )
                    }
                }
            }
        }

        Row(horizontalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.fillMaxWidth().padding(top = 8.dp)) {
            FilledTonalButton(onClick = { client.setMuted(!call.muted) }, modifier = Modifier.weight(1f)) {
                Text(stringResource(if (call.muted) R.string.unmute else R.string.mute))
            }
            OutlinedButton(
                shape = GjScaled.pill,
                onClick = { client.setHeld(!call.held) },
                enabled = call.phase == CallPhase.ACTIVE || call.phase == CallPhase.PARKED,
                modifier = Modifier.weight(1f),
            ) { Text(stringResource(if (call.held) R.string.resume else R.string.hold)) }
        }
        HoldMusicRow(graph.settings)
        if (call.phase == CallPhase.PARKED && !call.held) {
            state.lastError?.takeIf { it.code == CallClient.RESUME_FAILED }?.let {
                Text(it.message, color = MaterialTheme.colorScheme.error)
            }
            Spacer(Modifier.height(8.dp))
            FilledTonalButton(onClick = { scope.launch { client.resume(ResumeWhy.TAP) } }, modifier = Modifier.fillMaxWidth()) {
                Text(stringResource(R.string.resume_call))
            }
        }
        Spacer(Modifier.height(8.dp))
        Button(
            shape = GjScaled.pill,
            onClick = { scope.launch { client.hangUp("user") } },
            colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error),
            modifier = Modifier.fillMaxWidth(),
        ) { Text(stringResource(R.string.hang_up)) }
    }
}

/** Hold music on or off, and which stream: the presets, and one's own address if Settings has one. */
@Composable
private fun HoldMusicRow(settings: PhoneSettings) {
    val music by settings.holdMusic.collectAsState()
    var picking by remember { mutableStateOf(false) }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(top = 4.dp)) {
        FilterChip(
            selected = music.on,
            onClick = { settings.setHoldMusic(!music.on) },
            label = { Text(stringResource(R.string.hold_music_toggle)) },
        )
        Box {
            AssistChip(
                onClick = { picking = true },
                label = { Text(HoldStreams.label(music.url), maxLines = 1) },
                trailingIcon = { Icon(Icons.Filled.ArrowDropDown, contentDescription = stringResource(R.string.hold_music_pick)) },
            )
            DropdownMenu(expanded = picking, onDismissRequest = { picking = false }) {
                val streams = HoldStreams.PRESETS.map { it.url } + listOf(music.url).filter { url -> HoldStreams.PRESETS.none { it.url == url } }
                for (url in streams) {
                    DropdownMenuItem(
                        text = { Text(HoldStreams.label(url)) },
                        leadingIcon = { RadioButton(selected = url == music.url, onClick = null) },
                        onClick = {
                            settings.setHoldStream(url)
                            settings.setHoldMusic(true)
                            picking = false
                        },
                    )
                }
            }
        }
    }
}
