// What the shell pages are sent, as Compose state: the world from the client's state (again every half
// minute, so the ages move), and the prefs from the phone's settings and the theme that applies, what the
// host stores, and what only Android knows: notifications and the assistant role (read again when the app
// comes back to the front).
package no.nyta.gjetrlive.phone.shell

import android.annotation.SuppressLint
import android.app.role.RoleManager
import android.content.Context
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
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
import no.nyta.gjetrlive.phone.theme.rememberResolvedTheme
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

/**
 * Whether the app is Android's digital assistant, which the assistant gesture needs. Before Android 10 there is no
 * role: the chosen assistant is a component in the secure settings.
 */
// The gate is obsolete at the default minSdk 30 but not in the Android 9 build (-Pgjetr.minSdk=28).
@SuppressLint("ObsoleteSdkInt")
fun isAssistant(context: Context): Boolean =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        context.getSystemService(RoleManager::class.java)?.isRoleHeld(RoleManager.ROLE_ASSISTANT) == true
    } else {
        Settings.Secure.getString(context.contentResolver, "assistant")
            ?.substringBefore('/')?.equals(context.packageName) == true
    }

@Composable
fun rememberShellFeed(state: ClientState, current: String?): ShellFeed {
    val context = LocalContext.current
    val settings = context.graph.settings
    val ui by settings.ui.collectAsState()
    val machine by settings.machine.collectAsState()
    val notify by settings.notify.collectAsState()
    val muteUntil by settings.muteUntil.collectAsState()
    val theme = rememberResolvedTheme()
    val host by settings.hostTheme.collectAsState()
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
    val holdMusic by settings.holdMusic.collectAsState()
    val assist by settings.assist.collectAsState()
    val engine by settings.engine.collectAsState()
    // Whether the app holds the assistant role is Android's: read again each time the app comes back.
    val app = remember(holdMusic, assist, engine, state.requireTap, state.parkAfterSec, state.host, resumed) {
        AppPrefs(holdMusic, assist, engine, isAssistant(context), state.requireTap, state.parkAfterSec, state.host?.version)
    }
    // Only what the lists show: a caption or a call change does not rebuild the world.
    val world = remember(state.link, state.host, state.lines, current, tick, usage) {
        ShellCodec.world(state, System.currentTimeMillis(), current, usage)
    }
    val prefs = remember(ui, machine, theme, host, notify, muteUntil, tick, resumed, app) {
        ShellCodec.prefs(ui, machine, theme, BuildConfig.VERSION_NAME, notify, muteUntil, deviceNotify(context), System.currentTimeMillis(), app, host)
    }
    return ShellFeed(world, prefs)
}
