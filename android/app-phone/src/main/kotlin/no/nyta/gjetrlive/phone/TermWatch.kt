// The facts of the terminal in the middle (`term.info`, protocol 3): the shell's store watches it while a
// screen shows it, and hands the last facts to a screen that comes back to it.
package no.nyta.gjetrlive.phone

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import no.nyta.gjetrlive.core.TermInfo3

/** The facts of the terminal at [addr], null until the host has said (or for no terminal). */
@Composable
fun rememberTermInfo(addr: String?): TermInfo3? {
    if (addr == null) return null
    val subs = LocalContext.current.graph.subs
    var info by remember(addr) { mutableStateOf<TermInfo3?>(null) }
    DisposableEffect(subs, addr) {
        val main = android.os.Handler(android.os.Looper.getMainLooper())
        val release = subs.watchTerm(addr) { i -> main.post { if (i.addr == addr) info = i } }
        onDispose { release() }
    }
    return info
}
