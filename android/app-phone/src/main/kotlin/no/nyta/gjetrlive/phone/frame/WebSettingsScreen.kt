// The app's settings (design 07, F3a): the gallery's settings page (apps/ui settings.html) on the shell
// bridge, so it reads and writes the phone's settings, and asks the app for what the host stores and for
// Claude's hook (ShellCodec.APP_REQUESTS). What the page cannot hold itself opens a small native page: the
// host's pairing and the watch's (PairingScreens.kt), and Android's choice of assistant. F3b: the notification settings,
// the background connection (started here, since a foreground service needs a visible app), Android's
// permission to notify, and Android's own pages for sound and battery. #10: the page lays out its two tiers
// by its own width (two panes from 600 dp, stacked below) and is given the whole screen; while the reader is
// inside a section or the page under it, Back goes to the page, which steps out before Back leaves it.
package no.nyta.gjetrlive.phone.frame

import android.Manifest
import android.content.Intent
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.phone.AgentNotifications
import no.nyta.gjetrlive.phone.ConnectionService
import no.nyta.gjetrlive.phone.graph
import no.nyta.gjetrlive.phone.openAssistantSettings
import no.nyta.gjetrlive.phone.shell.ShellGo
import no.nyta.gjetrlive.phone.shell.ShellMessage
import no.nyta.gjetrlive.phone.shell.ShellPage
import no.nyta.gjetrlive.phone.shell.rememberShellFeed
import no.nyta.gjetrlive.phone.theme.LocalGj

@Composable
fun WebSettingsScreen(state: ClientState, onBack: () -> Unit, onUsage: () -> Unit, onPair: () -> Unit, onWatch: () -> Unit) {
    val context = LocalContext.current
    val graph = context.graph
    val gj = LocalGj.current
    val feed = rememberShellFeed(state, null)
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ConnectionService.sync(context) }
    var depth by remember { mutableIntStateOf(0) }
    var backs by remember { mutableIntStateOf(0) }
    BackHandler(enabled = depth > 0) { backs++ }
    Box(Modifier.fillMaxSize().background(gj.canvas).safeDrawingPadding()) {
        ShellPage("settings", feed.world, feed.prefs, gj.canvas, { m ->
            when (m) {
                is ShellMessage.Set -> {
                    graph.settings.applyShellSet(m.name, m.value)
                    val on = m.value == "true"
                    // Turning notifications or the background link on asks Android for leave to notify first.
                    if (on && (m.name == "notify" || m.name == "background") && Build.VERSION.SDK_INT >= 33 && !AgentNotifications.allowed(context)) {
                        ask.launch(Manifest.permission.POST_NOTIFICATIONS)
                    } else if (m.name == "background") {
                        ConnectionService.sync(context) // on: starts it; off: it stops itself
                    }
                }
                is ShellMessage.Go -> when (m.to) {
                    ShellGo.BACK -> onBack()
                    ShellGo.SETTINGS -> Unit
                    ShellGo.USAGE -> onUsage()
                    ShellGo.PAIR -> onPair()
                    ShellGo.WATCH -> onWatch()
                    ShellGo.ASSISTANT -> openAssistantSettings(context)
                    ShellGo.ANDROID_NOTIFICATIONS -> context.startActivity(
                        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName),
                    )
                    // The list of apps and their battery use; asking for the exemption directly needs a permission the guidelines frown on.
                    ShellGo.BATTERY -> context.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
                }
                is ShellMessage.Depth -> depth = m.depth
                else -> Unit
            }
        }, back = backs)
    }
}
