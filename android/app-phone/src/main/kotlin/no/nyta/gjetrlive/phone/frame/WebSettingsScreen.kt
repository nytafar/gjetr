// The new interface's settings (design 07, F3a): the gallery's settings page (apps/ui settings.html) on the
// shell bridge, so it reads and writes the phone's settings. What only the host or this phone knows (the
// pairing, approval, parking, the Claude hook, the watch, the assistant gesture, the engines) stays on the
// Classic settings screen, which the page's "Host" and "Voice" rows open.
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
fun WebSettingsScreen(state: ClientState, onBack: () -> Unit, onHost: () -> Unit) {
    val graph = LocalContext.current.graph
    val gj = LocalGj.current
    val feed = rememberShellFeed(state, null)
    Box(Modifier.fillMaxSize().background(gj.canvas).safeDrawingPadding()) {
        ShellPage("settings", feed.world, feed.prefs, gj.canvas, { m ->
            when (m) {
                is ShellMessage.Set -> graph.settings.applyShellSet(m.name, m.value)
                is ShellMessage.Go -> when (m.to) {
                    ShellGo.BACK -> onBack()
                    ShellGo.HOST -> onHost()
                    ShellGo.SETTINGS -> Unit
                }
                else -> Unit
            }
        })
    }
}
