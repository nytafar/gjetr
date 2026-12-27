// What a bubble opens (Bubbles.kt): the agents list as the panel draws it, where a tap opens the agent in a
// bubble of its own, or one agent (AgentBubble.kt). Android may keep the activity while the bubble is folded or
// destroy it, and then the page starts again; logcat says how long that takes.
package no.nyta.gjetrlive.phone.bubble

import android.content.Intent
import android.os.Bundle
import android.os.SystemClock
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.phone.Center
import no.nyta.gjetrlive.phone.ConnectionService
import no.nyta.gjetrlive.phone.MainActivity
import no.nyta.gjetrlive.phone.graph
import no.nyta.gjetrlive.phone.shell.ShellCodec
import no.nyta.gjetrlive.phone.shell.ShellMessage
import no.nyta.gjetrlive.phone.shell.ShellPage
import no.nyta.gjetrlive.phone.shell.rememberShellFeed
import no.nyta.gjetrlive.phone.theme.GjTheme
import no.nyta.gjetrlive.phone.theme.LocalGj
import no.nyta.gjetrlive.phone.theme.rememberResolvedTheme

class BubbleActivity : ComponentActivity() {
    companion object {
        /** The agent's address; none for the list. */
        const val ADDR = "addr"
        const val HEIGHT_DP = 640
    }

    private val started = SystemClock.elapsedRealtime()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val addr = intent.getStringExtra(ADDR)
        Log.i(Bubbles.TAG, "${addr ?: Bubbles.LIST}: opened, bubbled ${if (Bubbles.supported() && android.os.Build.VERSION.SDK_INT >= 31) isLaunchedFromBubble else "?"}")
        setContent {
            val ui by graph.settings.ui.collectAsState()
            GjTheme(rememberResolvedTheme(), ui.textScale) {
                Surface(Modifier.fillMaxSize()) {
                    Box(Modifier.fillMaxSize().background(LocalGj.current.canvas).safeDrawingPadding()) {
                        val client by graph.client.collectAsState()
                        client?.let { c ->
                            val state by c.state.collectAsState()
                            if (addr == null) AgentsList(state) else AgentBubble(
                                c, state, addr,
                                onAgents = { if (!graph.bubbles.openList()) openInApp(app()) },
                                onOpenCall = { openInApp(MainActivity.openCall(this@BubbleActivity)) },
                            )
                        }
                    }
                }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        graph.reconnect()
        ConnectionService.sync(this)
    }

    override fun onResume() {
        super.onResume()
        Log.i(Bubbles.TAG, "resumed after ${SystemClock.elapsedRealtime() - started} ms")
    }

    override fun onDestroy() {
        Log.i(Bubbles.TAG, "closed")
        super.onDestroy()
    }

    @Composable
    private fun AgentsList(state: ClientState) {
        val feed = rememberShellFeed(state, null)
        ShellPage("agents", feed.world, feed.prefs, LocalGj.current.surface, { m ->
            when (m) {
                is ShellMessage.Open -> when (val c = ShellCodec.center(m.key, state)) {
                    is Center.Cos -> openInApp(MainActivity.openLine(this, c.lineId))
                    // Its own bubble, beside this one; the app only when Android shows no bubbles.
                    is Center.Terminal -> c.addr?.let { if (!graph.bubbles.open(it)) openInApp(MainActivity.openTerm(this, it, c.lineId)) }
                        ?: c.lineId?.let { openInApp(MainActivity.openLine(this, it)) }
                    null -> Unit
                }
                is ShellMessage.Call -> openInApp(MainActivity.dialLine(this, m.lineId))
                is ShellMessage.Set -> graph.settings.applyShellSet(m.name, m.value)
                is ShellMessage.Go -> openInApp(app())
                else -> Unit
            }
        })
    }

    private fun app() = Intent(this, MainActivity::class.java).setAction(Intent.ACTION_MAIN).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    /** In a task of its own, so Android folds the bubble and shows the app in full. */
    private fun openInApp(intent: Intent) = startActivity(intent)
}
