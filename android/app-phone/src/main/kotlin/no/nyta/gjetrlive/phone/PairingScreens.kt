// The two small native pages the settings page opens for what it cannot hold itself (an endpoint carries the
// host's token, and the watch is reached through Google Play services): the host's pairing (pair again, or
// unpair), and sending the watch its endpoint. Everything else of the old settings screen is on the page.
package no.nyta.gjetrlive.phone

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.provider.Settings
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.phone.theme.GjScaled

/** Apps can't ask for the assistant role; the reader picks it in the system's default-apps settings. */
fun openAssistantSettings(context: Context) {
    for (action in listOf(Settings.ACTION_VOICE_INPUT_SETTINGS, Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS)) {
        try {
            context.startActivity(Intent(action).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            return
        } catch (_: ActivityNotFoundException) {
            // Try the next one.
        }
    }
}

/**
 * The host's pairing: which host and how the link is, a new endpoint to pair with instead, and Unpair, which
 * asks first: it drops the app to the pairing form.
 */
@Composable
fun PairScreen(state: ClientState, onBack: () -> Unit) {
    val graph = LocalContext.current.graph
    val pairing by graph.pairing.pairing.collectAsState()
    var unpair by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxSize()) {
        BackBar(stringResource(R.string.settings_host), onBack = onBack)
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(16.dp)) {
            pairing?.let { p ->
                Text(stringResource(R.string.settings_host_line, state.host?.name ?: p.address, p.address))
                Text(linkLabel(state, p.address), style = MaterialTheme.typography.bodySmall)
                Spacer(Modifier.height(16.dp))
            }
            Text(stringResource(R.string.settings_repair), style = MaterialTheme.typography.titleSmall)
            Spacer(Modifier.height(4.dp))
            PairForm(onPair = { graph.pairing.save(it).also { ok -> if (ok) onBack() } }, title = false)
            Spacer(Modifier.height(24.dp))
            OutlinedButton(shape = GjScaled.pill, onClick = { unpair = true }) { Text(stringResource(R.string.unpair)) }
        }
    }
    if (unpair) {
        AlertDialog(
            onDismissRequest = { unpair = false },
            title = { Text(stringResource(R.string.unpair_confirm_title)) },
            text = { Text(stringResource(R.string.unpair_confirm_text)) },
            confirmButton = {
                TextButton(shape = GjScaled.pill, onClick = {
                    unpair = false
                    graph.pairing.clear()
                }) { Text(stringResource(R.string.unpair)) }
            },
            dismissButton = { TextButton(shape = GjScaled.pill, onClick = { unpair = false }) { Text(stringResource(R.string.cancel)) } },
        )
    }
}

/** The watch: its endpoint (`pair --kind watch` on the host), sent to it over the Wearable Data Layer. */
@Composable
fun WatchScreen(onBack: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var text by remember { mutableStateOf("") }
    var result by remember { mutableStateOf<String?>(null) }
    val sent = stringResource(R.string.watch_sent)
    Column(Modifier.fillMaxSize()) {
        BackBar(stringResource(R.string.watch_title), onBack = onBack)
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(
                    value = text, onValueChange = { text = it; result = null }, modifier = Modifier.weight(1f),
                    label = { Text(stringResource(R.string.watch_endpoint)) }, singleLine = true,
                )
                OutlinedButton(shape = GjScaled.pill, onClick = {
                    scope.launch { result = WatchPairing.push(context, text) ?: sent }
                }, enabled = text.isNotBlank()) { Text(stringResource(R.string.watch_send)) }
            }
            result?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
        }
    }
}
