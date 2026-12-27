// The one activity (spec 03): Compose Navigation between lines, a session's terminal, CoS's messages,
// the call and settings (PhoneNav.kt). Intents from notifications and the assistant come in here.
package no.nyta.gjetrlive.phone

import android.annotation.SuppressLint
import android.Manifest
import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.compose.setContent
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import no.nyta.gjetrlive.phone.theme.GjTheme
import no.nyta.gjetrlive.phone.theme.rememberResolvedTheme
import android.graphics.Color as AndroidColor
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.ui.Modifier
import kotlinx.coroutines.flow.MutableStateFlow
import no.nyta.gjetrlive.phone.hybrid.PageMicrophone
import no.nyta.gjetrlive.phone.hybrid.WebViewFloor

/** What an intent asked the UI to do; [n] makes two equal requests distinct. */
sealed interface UiRequest {
    val n: Long

    data class Assist(override val n: Long) : UiRequest
    data class OpenLine(val lineId: String, override val n: Long) : UiRequest
    data class OpenCall(override val n: Long) : UiRequest
    data class OpenTerm(val addr: String, val lineId: String?, override val n: Long) : UiRequest
    data class DialLine(val lineId: String, override val n: Long) : UiRequest
    /** The usage widget's tap (design 10): the usage page. */
    data class OpenUsage(override val n: Long) : UiRequest
}

class MainActivity : ComponentActivity() {
    companion object {
        private const val ACTION_OPEN_LINE = "no.nyta.gjetrlive.OPEN_LINE"
        private const val ACTION_OPEN_CALL = "no.nyta.gjetrlive.OPEN_CALL"
        private const val ACTION_ASSIST = "no.nyta.gjetrlive.ASSIST"
        private const val ACTION_OPEN_TERM = "no.nyta.gjetrlive.OPEN_TERM"
        private const val ACTION_DIAL_LINE = "no.nyta.gjetrlive.DIAL_LINE"
        /** What the usage widget's tap sends (the widget module's `OPEN_USAGE`, the same string). */
        private const val ACTION_OPEN_USAGE = "no.nyta.gjetrlive.OPEN_USAGE"
        private const val EXTRA_LINE = "line"
        private const val EXTRA_ADDR = "addr"

        /** Opens an agent in the middle (its notification's tap). */
        fun openTerm(context: Context, addr: String, lineId: String?): Intent =
            intent(context, ACTION_OPEN_TERM).putExtra(EXTRA_ADDR, addr).putExtra(EXTRA_LINE, lineId)

        /** Calls a line (a notification's "Call"): permissions and the switch dialog as from the app. */
        fun dialLine(context: Context, lineId: String): Intent = intent(context, ACTION_DIAL_LINE).putExtra(EXTRA_LINE, lineId)

        private fun intent(context: Context, action: String) = Intent(context, MainActivity::class.java)
            .setAction(action)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)

        /** Opens a line: CoS's messages, or a session's terminal. */
        fun openLine(context: Context, lineId: String): Intent = intent(context, ACTION_OPEN_LINE).putExtra(EXTRA_LINE, lineId)

        /** Opens the call screen (the call notification's tap). */
        fun openCall(context: Context): Intent = intent(context, ACTION_OPEN_CALL)

        /** The assistant gesture: calls CoS or opens the app, as the setting says. */
        fun assist(context: Context): Intent = intent(context, ACTION_ASSIST)
    }

    private val requests = MutableStateFlow<UiRequest?>(null)
    private var counter = 0L

    /** Android's microphone permission for a page that records (PageMicrophone), one answer at a time. */
    private var micAnswer: ((Boolean) -> Unit)? = null
    // Lint reads the Fragment versions libraries ask for (1.0.0); the one resolved is 1.5.4, past the 1.3.0 it needs.
    @SuppressLint("InvalidFragmentVersionForActivityResult")
    private val micPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        micAnswer?.invoke(ok)
        micAnswer = null
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        PageMicrophone.inCall = { graph.client.value?.state?.value?.call != null }
        PageMicrophone.asker = { answer ->
            runOnUiThread {
                micAnswer?.invoke(false)
                micAnswer = answer
                micPermission.launch(Manifest.permission.RECORD_AUDIO)
            }
        }
        if (savedInstanceState == null) handle(intent)
        setContent {
            val ui = graph.settings.ui.collectAsState().value
            val theme = rememberResolvedTheme()
            val content = @Composable {
                Surface(Modifier.fillMaxSize()) {
                    PhoneUi(requests) { done -> requests.compareAndSet(done, null) }
                }
            }
            // The interface has its own light and dark (Settings → Appearance); the bars' icons follow it.
            val dark = theme.dark
            LaunchedEffect(dark) {
                val style = if (dark) SystemBarStyle.dark(AndroidColor.TRANSPARENT) else SystemBarStyle.light(AndroidColor.TRANSPARENT, AndroidColor.TRANSPARENT)
                enableEdgeToEdge(statusBarStyle = style, navigationBarStyle = style)
            }
            GjTheme(theme, ui.textScale, content)
        }
        if (savedInstanceState == null) WebViewFloor.check(this)
    }

    override fun onStart() {
        super.onStart()
        // Opening the app undoes Disconnect, and (re)starts the background connection when it is on (F3b).
        graph.reconnect()
        graph.bubbles.restore()
        ConnectionService.sync(this)
    }

    override fun onDestroy() {
        // A page's question for the microphone dies with the activity that would have asked Android.
        micAnswer?.invoke(false)
        micAnswer = null
        PageMicrophone.asker = null
        super.onDestroy()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handle(intent)
    }

    private fun handle(intent: Intent?) {
        val n = ++counter
        requests.value = when (intent?.action) {
            ACTION_ASSIST, Intent.ACTION_ASSIST -> UiRequest.Assist(n)
            ACTION_OPEN_CALL -> UiRequest.OpenCall(n)
            ACTION_OPEN_LINE -> intent.getStringExtra(EXTRA_LINE)?.let { UiRequest.OpenLine(it, n) }
            ACTION_OPEN_TERM -> intent.getStringExtra(EXTRA_ADDR)?.let { UiRequest.OpenTerm(it, intent.getStringExtra(EXTRA_LINE), n) }
            ACTION_DIAL_LINE -> intent.getStringExtra(EXTRA_LINE)?.let { UiRequest.DialLine(it, n) }
            ACTION_OPEN_USAGE -> UiRequest.OpenUsage(n)
            else -> null
        } ?: return
    }
}
