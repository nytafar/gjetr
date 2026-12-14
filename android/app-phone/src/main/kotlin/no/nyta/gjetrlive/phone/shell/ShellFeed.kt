// What the shell pages are sent, as Compose state: the world from the client's state (again every half
// minute, so the ages move), and the prefs from the phone's settings and the theme that applies.
package no.nyta.gjetrlive.phone.shell

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.delay
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.phone.BuildConfig
import no.nyta.gjetrlive.phone.graph

/** The `world` and `prefs` messages as they stand. [current]: the key of what is in the middle. */
data class ShellFeed(val world: String, val prefs: String)

private const val AGE_TICK_MS = 30_000L

@Composable
fun rememberShellFeed(state: ClientState, current: String?): ShellFeed {
    val settings = LocalContext.current.graph.settings
    val ui by settings.ui.collectAsState()
    val machine by settings.machine.collectAsState()
    val viewEngine by settings.viewEngine.collectAsState()
    val dark = ui.dark(isSystemInDarkTheme())
    val tick by produceState(0) {
        while (true) {
            delay(AGE_TICK_MS)
            value++
        }
    }
    // Only what the lists show: a caption or a call change does not rebuild the world.
    val world = remember(state.link, state.host, state.lines, state.workspace, current, tick) {
        ShellCodec.world(state, System.currentTimeMillis(), current)
    }
    val prefs = remember(ui, machine, viewEngine, dark) { ShellCodec.prefs(ui, machine, viewEngine, dark, BuildConfig.VERSION_NAME) }
    return ShellFeed(world, prefs)
}
