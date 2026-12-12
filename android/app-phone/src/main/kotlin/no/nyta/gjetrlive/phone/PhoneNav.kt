// Navigation (spec 03, "Android-telefon"): one NavHost. Lines is home; a session opens its terminal,
// CoS its messages; the call screen can be minimised, and while a call runs every other screen has
// the call bar at the bottom (line, time, mute, hang up; tap goes back to the call).
package no.nyta.gjetrlive.phone

import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.core.LineInfo
import no.nyta.gjetrlive.core.LinkState

object Screens {
    const val LINES = "lines"
    const val CALL = "call"
    const val SETTINGS = "settings"
    const val SESSION = "session/{id}"
    const val COS = "cos/{id}"

    fun session(id: String) = "session/${Uri.encode(id)}"
    fun cos(id: String) = "cos/${Uri.encode(id)}"
    fun line(line: LineInfo) = if (opensHistory(line)) cos(line.id) else session(line.id)
}

@Composable
fun PhoneUi(requests: StateFlow<UiRequest?>, consumed: (UiRequest) -> Unit) {
    val graph = LocalContext.current.graph
    val pairing by graph.pairing.pairing.collectAsState()
    val client by graph.client.collectAsState()
    val c = client
    val p = pairing
    if (p == null || c == null) {
        Scaffold { padding -> Column(Modifier.padding(padding).padding(16.dp)) { PairForm(onPair = graph.pairing::save) } }
    } else {
        Main(c, p.address, requests, consumed)
    }
}

/** Starts calls: permissions first, and a confirmation when another call is running. */
class Dialer(val dial: (LineInfo) -> Unit)

@Composable
private fun rememberDialer(client: CallClient, state: ClientState, openCall: () -> Unit): Dialer {
    val context = LocalContext.current
    val graph = context.graph
    val scope = rememberCoroutineScope()
    var pendingLine by rememberSaveable { mutableStateOf<String?>(null) }
    var confirm by remember { mutableStateOf<LineInfo?>(null) }
    val permissions = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted ->
        val line = pendingLine
        pendingLine = null
        if (line != null && granted[Manifest.permission.RECORD_AUDIO] != false &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        ) CallService.dial(context, line)
    }

    fun start(line: LineInfo) {
        val wanted = buildList {
            add(Manifest.permission.RECORD_AUDIO)
            if (Build.VERSION.SDK_INT >= 33) add(Manifest.permission.POST_NOTIFICATIONS)
        }.filter { ContextCompat.checkSelfPermission(context, it) != PackageManager.PERMISSION_GRANTED }
        if (wanted.isEmpty()) CallService.dial(context, line.id) else {
            pendingLine = line.id
            permissions.launch(wanted.toTypedArray())
        }
    }

    confirm?.let { next ->
        val current = state.call?.let { call -> state.lines.firstOrNull { it.id == call.lineId }?.title ?: call.lineId } ?: ""
        AlertDialog(
            onDismissRequest = { confirm = null },
            title = { Text(stringResource(R.string.switch_call_title)) },
            text = { Text(stringResource(R.string.switch_call_text, current, next.title)) },
            confirmButton = {
                TextButton(onClick = {
                    confirm = null
                    scope.launch {
                        client.hangUp()
                        // The old CallService has to go before a new one can take the next dial.
                        withTimeoutOrNull(6_000) { graph.serviceRunning.first { !it } }
                        start(next)
                    }
                }) { Text(stringResource(R.string.switch_call_yes)) }
            },
            dismissButton = { TextButton(onClick = { confirm = null }) { Text(stringResource(R.string.cancel)) } },
        )
    }

    return Dialer { line ->
        val call = state.call
        when {
            call == null -> start(line)
            call.lineId == line.id -> openCall()
            else -> confirm = line
        }
    }
}

@Composable
private fun Main(client: CallClient, address: String, requests: StateFlow<UiRequest?>, consumed: (UiRequest) -> Unit) {
    val context = LocalContext.current
    val graph = context.graph
    val state by client.state.collectAsState()
    val nav = rememberNavController()
    val entry by nav.currentBackStackEntryAsState()
    val route = entry?.destination?.route
    fun openCall() = nav.navigate(Screens.CALL) { launchSingleTop = true }
    val dialer = rememberDialer(client, state, ::openCall)

    // A new call (from here, the notification or the assistant) opens the call screen once; when the
    // call ends, the call screen goes away.
    var shownCall by rememberSaveable { mutableStateOf<String?>(null) }
    val callId = state.call?.callId
    LaunchedEffect(callId) {
        if (callId != null && callId != shownCall) {
            shownCall = callId
            openCall()
        } else if (callId == null && nav.currentDestination?.route == Screens.CALL) {
            if (!nav.popBackStack()) nav.navigate(Screens.LINES)
        }
    }

    // Collected, not keyed on the value: consuming a request must not cancel its handling (the
    // assistant waits for the host on a cold start).
    val currentDialer by rememberUpdatedState(dialer)
    LaunchedEffect(requests, client) {
        requests.filterNotNull().collect { r ->
            consumed(r)
            when (r) {
                is UiRequest.OpenCall -> if (client.state.value.call != null) openCall()
                is UiRequest.OpenLine -> {
                    // On a cold start the lines arrive with welcome; the kind picks the screen.
                    val line = withTimeoutOrNull(5_000) {
                        client.state.first { s -> s.lines.any { it.id == r.lineId } }
                    }?.lines?.firstOrNull { it.id == r.lineId }
                    nav.navigate(if (line != null) Screens.line(line) else Screens.cos(r.lineId)) { launchSingleTop = true }
                }
                is UiRequest.Assist -> when {
                    client.state.value.call != null -> openCall()
                    graph.settings.assist.value == AssistAction.OPEN_APP -> nav.popBackStack(Screens.LINES, inclusive = false)
                    else -> {
                        // A cold start: wait for the host and its lines before calling CoS.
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

    Scaffold(
        bottomBar = {
            if (state.call != null && route != Screens.CALL) CallBar(client, state, onOpen = ::openCall)
        },
    ) { padding ->
        NavHost(nav, startDestination = Screens.LINES, modifier = Modifier.padding(padding).fillMaxSize()) {
            composable(Screens.LINES) {
                LinesScreen(
                    state = state,
                    address = address,
                    onOpenLine = { nav.navigate(Screens.line(it)) },
                    onDial = dialer.dial,
                    onSettings = { nav.navigate(Screens.SETTINGS) { launchSingleTop = true } },
                )
            }
            composable(Screens.SESSION, arguments = listOf(navArgument("id") { type = NavType.StringType })) { e ->
                val id = e.arguments?.getString("id") ?: return@composable
                SessionScreen(client, state, id, onBack = { nav.popBackStack() }, onDial = dialer.dial)
            }
            composable(Screens.COS, arguments = listOf(navArgument("id") { type = NavType.StringType })) { e ->
                val id = e.arguments?.getString("id") ?: return@composable
                CosScreen(client, state, id, onBack = { nav.popBackStack() }, onDial = dialer.dial)
            }
            composable(Screens.CALL) {
                CallScreen(client, state, onMinimize = { if (!nav.popBackStack()) nav.navigate(Screens.LINES) })
            }
            composable(Screens.SETTINGS) {
                SettingsScreen(state, onBack = { nav.popBackStack() })
            }
        }
    }
}

/** The bar at the bottom of every screen but the call while a call runs. */
@Composable
private fun CallBar(client: CallClient, state: ClientState, onOpen: () -> Unit) {
    val call = state.call ?: return
    val graph = LocalContext.current.graph
    val scope = rememberCoroutineScope()
    val connectedAt by graph.connectedAt.collectAsState()
    val title = state.lines.firstOrNull { it.id == call.lineId }?.title ?: call.lineId
    val status = rememberElapsed(connectedAt) ?: callStatus(call)
    Surface(color = MaterialTheme.colorScheme.primaryContainer, tonalElevation = 3.dp) {
        Row(
            Modifier.fillMaxWidth().clickable(onClickLabel = stringResource(R.string.open_call), onClick = onOpen)
                .navigationBarsPadding().padding(horizontal = 16.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Column(Modifier.weight(1f)) {
                Text(title, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(
                    if (call.held) stringResource(R.string.call_held) + " · " + status else status,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            FilledTonalButton(onClick = { client.setMuted(!call.muted) }) {
                Text(stringResource(if (call.muted) R.string.unmute else R.string.mute))
            }
            Button(
                onClick = { scope.launch { client.hangUp() } },
                colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error),
            ) { Text(stringResource(R.string.hang_up)) }
        }
    }
}
