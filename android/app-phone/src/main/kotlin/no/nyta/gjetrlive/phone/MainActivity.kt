package no.nyta.gjetrlive.phone

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.Badge
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.foundation.isSystemInDarkTheme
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
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.CallPhase
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.core.LineInfo
import no.nyta.gjetrlive.core.LinkState
import no.nyta.gjetrlive.core.Role

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            MaterialTheme(colorScheme = if (isSystemInDarkTheme()) darkColorScheme() else lightColorScheme()) {
                Surface(Modifier.fillMaxSize()) { App() }
            }
        }
    }
}

@Composable
private fun App() {
    val context = LocalContext.current
    val graph = context.graph
    val pairing by graph.pairing.pairing.collectAsState()
    val client by graph.client.collectAsState()
    Scaffold { padding ->
        Column(Modifier.padding(padding).padding(16.dp).fillMaxSize()) {
            val c = client
            if (pairing == null || c == null) {
                PairScreen(onPair = graph.pairing::save)
            } else {
                val state by c.state.collectAsState()
                val call = state.call
                if (call != null) InCallScreen(c, state) else LinesScreen(state, pairing!!.address)
            }
        }
    }
}

@Composable
private fun PairScreen(onPair: (String) -> Boolean) {
    var text by remember { mutableStateOf("") }
    var bad by remember { mutableStateOf(false) }
    Text(stringResource(R.string.pair_title), style = MaterialTheme.typography.headlineSmall)
    Spacer(Modifier.height(8.dp))
    Text(stringResource(R.string.pair_help))
    Spacer(Modifier.height(16.dp))
    OutlinedTextField(
        value = text, onValueChange = { text = it; bad = false }, modifier = Modifier.fillMaxWidth(),
        label = { Text(stringResource(R.string.pair_endpoint)) }, isError = bad, singleLine = true,
    )
    Spacer(Modifier.height(8.dp))
    Button(onClick = { bad = !onPair(text) }, enabled = text.isNotBlank()) { Text(stringResource(R.string.pair_action)) }
}

@Composable
private fun ColumnScope.LinesScreen(state: ClientState, address: String) {
    val context = LocalContext.current
    val graph = context.graph
    val dialError by graph.dialError.collectAsState()
    var pendingLine by remember { mutableStateOf<String?>(null) }
    val permissions = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted ->
        val line = pendingLine
        pendingLine = null
        if (line != null && granted[Manifest.permission.RECORD_AUDIO] != false &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        ) CallService.dial(context, line)
    }
    fun dial(line: LineInfo) {
        val wanted = buildList {
            add(Manifest.permission.RECORD_AUDIO)
            if (Build.VERSION.SDK_INT >= 33) add(Manifest.permission.POST_NOTIFICATIONS)
        }.filter { ContextCompat.checkSelfPermission(context, it) != PackageManager.PERMISSION_GRANTED }
        if (wanted.isEmpty()) CallService.dial(context, line.id) else {
            pendingLine = line.id
            permissions.launch(wanted.toTypedArray())
        }
    }

    val hostName = state.host?.name ?: address
    val link = when (state.link) {
        LinkState.UP -> stringResource(R.string.link_up, hostName)
        LinkState.CONNECTING -> stringResource(R.string.link_connecting, hostName)
        LinkState.DOWN -> stringResource(R.string.link_down, hostName)
    }
    Text(link, style = MaterialTheme.typography.titleMedium)
    (dialError ?: state.lastError?.message)?.let {
        Spacer(Modifier.height(4.dp))
        Text(it, color = MaterialTheme.colorScheme.error)
    }
    Spacer(Modifier.height(12.dp))
    LazyColumn(Modifier.weight(1f)) {
        items(state.lines, key = { it.id }) { line ->
            Row(
                Modifier.fillMaxWidth().clickable(enabled = state.link == LinkState.UP) { dial(line) }.padding(vertical = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(line.title, style = MaterialTheme.typography.titleMedium)
                    val sub = listOfNotNull(line.subtitle, line.state.name.lowercase()).joinToString(" · ")
                    Text(sub, style = MaterialTheme.typography.bodySmall)
                }
                if (line.unheard > 0) Badge { Text(line.unheard.toString()) }
            }
            HorizontalDivider()
        }
    }
    WatchSection()
    TextButton(onClick = { graph.pairing.clear() }) { Text(stringResource(R.string.unpair)) }
}

@Composable
private fun WatchSection() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var text by remember { mutableStateOf("") }
    var result by remember { mutableStateOf<String?>(null) }
    Spacer(Modifier.height(8.dp))
    Text(stringResource(R.string.watch_title), style = MaterialTheme.typography.titleSmall)
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedTextField(
            value = text, onValueChange = { text = it; result = null }, modifier = Modifier.weight(1f),
            label = { Text(stringResource(R.string.watch_endpoint)) }, singleLine = true,
        )
        OutlinedButton(onClick = {
            scope.launch {
                val error = WatchPairing.push(context, text)
                result = error ?: context.getString(R.string.watch_sent)
            }
        }, enabled = text.isNotBlank()) { Text(stringResource(R.string.watch_send)) }
    }
    result?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
}

@Composable
private fun ColumnScope.InCallScreen(client: CallClient, state: ClientState) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val call = state.call ?: return
    val line = state.lines.firstOrNull { it.id == call.lineId }
    val surface by context.graph.surface.collectAsState()
    Text(line?.title ?: call.lineId, style = MaterialTheme.typography.headlineSmall)
    Text(
        when (call.phase) {
            CallPhase.STARTING -> stringResource(R.string.call_starting)
            CallPhase.CONNECTING -> stringResource(R.string.call_connecting)
            CallPhase.ACTIVE -> if (call.muted) stringResource(R.string.call_muted) else stringResource(R.string.call_active)
        },
        style = MaterialTheme.typography.bodyMedium,
    )
    Spacer(Modifier.height(12.dp))
    val captions = state.captions.filter { it.lineId == call.lineId }
    val listState = rememberLazyListState()
    LaunchedEffect(captions.size, captions.lastOrNull()?.text) {
        if (captions.isNotEmpty()) listState.animateScrollToItem(captions.size - 1)
    }
    LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = listState, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        items(captions) { c ->
            val who = if (c.role == Role.USER) stringResource(R.string.caption_you) else (line?.title ?: call.lineId)
            Column {
                Text(who, style = MaterialTheme.typography.labelSmall)
                Text(c.text, style = MaterialTheme.typography.bodyLarge, color = if (c.final) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
    surface?.let { s ->
        val routes by s.routes.collectAsState()
        if (routes.available.size > 1) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                for (ep in routes.available) {
                    FilterChip(
                        selected = routes.current?.identifier == ep.identifier,
                        onClick = { s.requestRoute(ep) },
                        label = { Text(ep.name.toString()) },
                    )
                }
            }
        }
    }
    Spacer(Modifier.height(12.dp))
    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        OutlinedButton(onClick = { client.setMuted(!call.muted) }) {
            Text(if (call.muted) stringResource(R.string.unmute) else stringResource(R.string.mute))
        }
        Button(
            onClick = { scope.launch { client.hangUp() } },
            colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error),
        ) { Text(stringResource(R.string.hang_up)) }
    }
}
