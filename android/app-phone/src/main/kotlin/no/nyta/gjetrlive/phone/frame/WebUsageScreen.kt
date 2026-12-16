// The usage page (design 10): every Claude and Codex account the host knows, as the gallery's usage page draws
// it (apps/ui usage.html, live), from the usage shelf's view in the shell bridge's `world` and the usage
// choices in its `prefs`. Reached from the gauge at the foot of the workspace panel, the dock's head, and
// Settings → Usage. The page's own Back leaves it, as Android's does; its choices are made in Settings → Usage.
package no.nyta.gjetrlive.phone.frame

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.phone.graph
import no.nyta.gjetrlive.phone.shell.ShellGo
import no.nyta.gjetrlive.phone.shell.ShellMessage
import no.nyta.gjetrlive.phone.shell.ShellPage
import no.nyta.gjetrlive.phone.shell.rememberShellFeed
import no.nyta.gjetrlive.phone.theme.LocalGj

@Composable
fun WebUsageScreen(state: ClientState, onBack: () -> Unit) {
    val graph = LocalContext.current.graph
    val gj = LocalGj.current
    val feed = rememberShellFeed(state, null)
    Box(Modifier.fillMaxSize().background(gj.canvas).safeDrawingPadding()) {
        ShellPage("usage", feed.world, feed.prefs, gj.canvas, { m ->
            when (m) {
                is ShellMessage.Set -> graph.settings.applyShellSet(m.name, m.value)
                is ShellMessage.Go -> if (m.to == ShellGo.BACK) onBack()
                else -> Unit
            }
        })
    }
}
