// What the shell pages are sent, as Compose state: the world from the client's state (again every half
// minute, so the ages move), and the prefs from the phone's settings and the theme that applies, with what
// only Android knows about notifications (read again when the app comes back to the front).
package no.nyta.gjetrlive.phone.shell

import android.content.Context
import android.os.PowerManager
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.LifecycleResumeEffect
import kotlinx.coroutines.delay
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.phone.AgentNotifications
import no.nyta.gjetrlive.phone.BuildConfig
import no.nyta.gjetrlive.phone.graph
import no.nyta.gjetrlive.phone.usageShelf

/** The `world` and `prefs` messages as they stand. [current]: the key of what is in the middle. */
data class ShellFeed(val world: String, val prefs: String)

private const val AGE_TICK_MS = 30_000L

/** Whether Android lets the app notify, and whether battery optimisation is off for it. */
fun deviceNotify(context: Context): DeviceNotify = DeviceNotify(
    canNotify = AgentNotifications.allowed(context) &&
        androidx.core.app.NotificationManagerCompat.from(context).areNotificationsEnabled(),
    batteryUnrestricted = context.getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(context.packageName) == true,
)

@Composable
fun rememberShellFeed(state: ClientState, current: String?): ShellFeed {
    val context = LocalContext.current
    val settings = context.graph.settings
    val ui by settings.ui.collectAsState()
    val machine by settings.machine.collectAsState()
    val viewEngine by settings.viewEngine.collectAsState()
    val notify by settings.notify.collectAsState()
    val muteUntil by settings.muteUntil.collectAsState()
    val dark = ui.dark(isSystemInDarkTheme())
    val tick by produceState(0) {
        while (true) {
            delay(AGE_TICK_MS)
            value++
        }
    }
    var resumed by remember { mutableIntStateOf(0) }
    LifecycleResumeEffect(Unit) {
        resumed++
        onPauseOrDispose { }
    }
    val usage by usageShelf(context).view.collectAsState()
    // Only what the lists show: a caption or a call change does not rebuild the world.
    val world = remember(state.link, state.host, state.lines, state.workspace, current, tick, usage) {
        ShellCodec.world(state, System.currentTimeMillis(), current, usage)
    }
    val prefs = remember(ui, machine, viewEngine, dark, notify, muteUntil, tick, resumed) {
        ShellCodec.prefs(ui, machine, viewEngine, dark, BuildConfig.VERSION_NAME, notify, muteUntil, deviceNotify(context), System.currentTimeMillis())
    }
    return ShellFeed(world, prefs)
}
