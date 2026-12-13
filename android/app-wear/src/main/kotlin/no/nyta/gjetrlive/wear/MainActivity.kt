package no.nyta.gjetrlive.wear

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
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
import androidx.core.content.ContextCompat
import androidx.wear.compose.foundation.lazy.ScalingLazyColumn
import androidx.wear.compose.foundation.lazy.items
import androidx.wear.compose.material.Button
import androidx.wear.compose.material.ButtonDefaults
import androidx.wear.compose.material.Chip
import androidx.wear.compose.material.ChipDefaults
import androidx.wear.compose.material.MaterialTheme
import androidx.wear.compose.material.Scaffold
import androidx.wear.compose.material.Text
import androidx.wear.compose.material.TimeText
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.ClientState

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { MaterialTheme { Scaffold(timeText = { TimeText() }) { App() } } }
    }
}

@Composable
private fun App() {
    val context = LocalContext.current
    val graph = context.graph
    val pairing by graph.pairing.pairing.collectAsState()
    val client by graph.client.collectAsState()
    val c = client
    val state = c?.state?.collectAsState()?.value
    when (val screen = screenFor(pairing != null && c != null, state)) {
        Screen.UNPAIRED -> Message(stringResource(R.string.unpaired))
        Screen.OFFLINE -> Message(stringResource(R.string.offline, pairing?.address.orEmpty()))
        Screen.LINES -> Lines(state!!)
        Screen.CALLING, Screen.CONNECTING, Screen.IN_CALL -> InCall(c!!, state!!, screen)
    }
}

@Composable
private fun Message(text: String) {
    Column(Modifier.fillMaxSize().padding(16.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
        Text(text, textAlign = TextAlign.Center)
    }
}

@Composable
private fun Lines(state: ClientState) {
    val context = LocalContext.current
    var pending by remember { mutableStateOf<String?>(null) }
    val permissions = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        val line = pending
        pending = null
        if (line != null && ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            CallService.dial(context, line)
        }
    }
    fun dial(lineId: String) {
        val wanted = buildList {
            add(Manifest.permission.RECORD_AUDIO)
            if (Build.VERSION.SDK_INT >= 33) add(Manifest.permission.POST_NOTIFICATIONS)
        }.filter { ContextCompat.checkSelfPermission(context, it) != PackageManager.PERMISSION_GRANTED }
        if (wanted.isEmpty()) CallService.dial(context, lineId) else {
            pending = lineId
            permissions.launch(wanted.toTypedArray())
        }
    }
    ScalingLazyColumn(Modifier.fillMaxSize()) {
        state.lastError?.let { item { Text(it.message, color = MaterialTheme.colors.error, textAlign = TextAlign.Center) } }
        items(state.lines, key = { it.id }) { line ->
            Chip(
                onClick = { dial(line.id) },
                label = { Text(line.title, maxLines = 1) },
                secondaryLabel = if (line.unheard > 0) ({ Text(stringResource(R.string.unheard, line.unheard)) }) else null,
                colors = ChipDefaults.primaryChipColors(),
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

@Composable
private fun InCall(client: CallClient, state: ClientState, screen: Screen) {
    val scope = rememberCoroutineScope()
    val call = state.call ?: return
    val title = state.lines.firstOrNull { it.id == call.lineId }?.title ?: call.lineId
    val status = when {
        screen == Screen.CALLING -> stringResource(R.string.calling)
        screen == Screen.CONNECTING -> stringResource(R.string.connecting)
        call.muted -> stringResource(R.string.muted)
        else -> stringResource(R.string.in_call)
    }
    Column(
        Modifier.fillMaxSize().padding(horizontal = 16.dp, vertical = 24.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(title, style = MaterialTheme.typography.title3, maxLines = 1)
        Text(status, style = MaterialTheme.typography.caption2)
        lastCaption(state)?.let { Text(it.text, style = MaterialTheme.typography.body2, maxLines = 3, textAlign = TextAlign.Center) }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = { client.setMuted(!call.muted) }, colors = ButtonDefaults.secondaryButtonColors()) {
                Text(if (call.muted) stringResource(R.string.unmute) else stringResource(R.string.mute))
            }
            Button(onClick = { scope.launch { client.hangUp("user") } }, colors = ButtonDefaults.buttonColors(backgroundColor = MaterialTheme.colors.error)) {
                Text(stringResource(R.string.end))
            }
        }
    }
}
