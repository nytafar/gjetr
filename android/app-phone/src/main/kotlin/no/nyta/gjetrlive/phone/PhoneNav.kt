// Navigation (spec 04, ch. 2-3): one main screen (NewScaffold.kt: the frame, its two panels, the middle)
// and the destinations it opens: the full call screen, the settings page (a web page, F3a) and the usage
// page (design 10), and from the settings page the two small native pages it cannot hold itself, the
// host's pairing and the watch's (PairingScreens.kt). Compose Navigation as before.
package no.nyta.gjetrlive.phone

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.core.LineInfo
import no.nyta.gjetrlive.phone.frame.NewScaffold
import no.nyta.gjetrlive.phone.frame.WebSettingsScreen
import no.nyta.gjetrlive.phone.frame.WebUsageScreen
import no.nyta.gjetrlive.phone.theme.GjScaled

object Screens {
    const val MAIN = "main"
    const val CALL = "call"
    const val SETTINGS = "settings"
    /** The host's pairing: pair again or unpair (PairScreen), from the settings page. */
    const val PAIR = "pair"
    /** The watch's pairing (WatchScreen), from the settings page. */
    const val WATCH = "watch"
    /** The usage page (design 10), from the new interface's gauge, dock and settings. */
    const val USAGE = "usage"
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
        Main(c, requests, consumed)
    }
}

/** Starts calls: permissions first, and a confirmation when another call is running. */
class Dialer(val dial: (LineInfo) -> Unit)

@Composable
internal fun rememberDialer(client: CallClient, state: ClientState, openCall: () -> Unit): Dialer {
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
                TextButton(shape = GjScaled.pill, onClick = {
                    confirm = null
                    scope.launch {
                        client.hangUp("switch")
                        // The old CallService has to go before a new one can take the next dial.
                        withTimeoutOrNull(6_000) { graph.serviceRunning.first { !it } }
                        start(next)
                    }
                }) { Text(stringResource(R.string.switch_call_yes)) }
            },
            dismissButton = { TextButton(shape = GjScaled.pill, onClick = { confirm = null }) { Text(stringResource(R.string.cancel)) } },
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
private fun Main(client: CallClient, requests: StateFlow<UiRequest?>, consumed: (UiRequest) -> Unit) {
    val state by client.state.collectAsState()
    val nav = rememberNavController()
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
            if (!nav.popBackStack()) nav.navigate(Screens.MAIN)
        }
    }

    // An edge swipe on the call screen or in settings goes back to the main screen with that panel open.
    var drawerAsk by remember { mutableStateOf<DrawerSide?>(null) }
    fun toDrawer(side: DrawerSide) {
        drawerAsk = side
        if (!nav.popBackStack(Screens.MAIN, inclusive = false)) nav.navigate(Screens.MAIN)
    }

    fun openSettings() = nav.navigate(Screens.SETTINGS) { launchSingleTop = true }
    fun openUsage() = nav.navigate(Screens.USAGE) { launchSingleTop = true }
    // The usage widget's tap: the usage page, whatever screen is up. Anything else (a notification, the assistant)
    // is the main screen's to take, so a screen over it goes.
    LaunchedEffect(requests) {
        requests.filterNotNull().collect { r ->
            if (r is UiRequest.OpenUsage) {
                consumed(r)
                openUsage()
            } else if (opensMainFirst(r, nav.currentDestination?.route)) {
                if (!nav.popBackStack(Screens.MAIN, inclusive = false)) nav.navigate(Screens.MAIN)
            }
        }
    }

    NavHost(nav, startDestination = Screens.MAIN, modifier = Modifier.fillMaxSize()) {
        composable(Screens.MAIN) {
            NewScaffold(
                client = client,
                state = state,
                dialer = dialer,
                requests = requests,
                consumed = consumed,
                onOpenCall = ::openCall,
                onSettings = ::openSettings,
                onUsage = ::openUsage,
                drawerAsk = drawerAsk,
                onDrawerAsked = { drawerAsk = null },
            )
        }
        composable(Screens.CALL) {
            Column(Modifier.fillMaxSize().edgeSwipes(anywhere = true, onOpen = ::toDrawer).safeDrawingPadding()) {
                CallScreen(client, state, onMinimize = { if (!nav.popBackStack()) nav.navigate(Screens.MAIN) })
            }
        }
        composable(Screens.SETTINGS) {
            WebSettingsScreen(
                state,
                onBack = { nav.popBackStack() },
                onUsage = ::openUsage,
                onPair = { nav.navigate(Screens.PAIR) { launchSingleTop = true } },
                onWatch = { nav.navigate(Screens.WATCH) { launchSingleTop = true } },
            )
        }
        composable(Screens.USAGE) {
            WebUsageScreen(state, onBack = { nav.popBackStack() })
        }
        composable(Screens.PAIR) {
            NativePage(::toDrawer) { PairScreen(state, onBack = { nav.popBackStack() }) }
        }
        composable(Screens.WATCH) {
            NativePage(::toDrawer) { WatchScreen(onBack = { nav.popBackStack() }) }
        }
    }
}

/** One of the small native pages: inside the system bars, and an edge swipe goes to that panel. */
@Composable
private fun NativePage(toDrawer: (DrawerSide) -> Unit, content: @Composable () -> Unit) {
    Column(Modifier.fillMaxSize().edgeSwipes(anywhere = true, onOpen = toDrawer).safeDrawingPadding()) { content() }
}
