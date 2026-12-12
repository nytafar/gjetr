package no.nyta.gjetrlive.phone

import android.app.Application
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.call.CallNotifications
import no.nyta.gjetrlive.call.PairingStore
import no.nyta.gjetrlive.call.WebRtcMediaPeer
import no.nyta.gjetrlive.core.AppInfo
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.DeviceKind
import no.nyta.gjetrlive.core.LocalDevice
import no.nyta.gjetrlive.core.OkHttpConnector

class PhoneApp : Application() {
    lateinit var graph: PhoneGraph
        private set

    override fun onCreate() {
        super.onCreate()
        CallNotifications.ensureChannels(this)
        graph = PhoneGraph(this)
    }
}

val Context.graph: PhoneGraph get() = (applicationContext as PhoneApp).graph

/**
 * The phone's composition root for what outlives a screen: the pairing, the one CallClient (rebuilt
 * when the pairing changes; it stays connected while the process lives, so lines and `attention`
 * arrive), and the call surface of the running call.
 */
class PhoneGraph(private val app: Application) {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    val pairing = PairingStore.get(app)
    private val connector = OkHttpConnector()

    private val mutableClient = MutableStateFlow<CallClient?>(null)
    val client: StateFlow<CallClient?> = mutableClient.asStateFlow()

    /** The Telecom surface of the running call, for the route picker. */
    val surface = MutableStateFlow<TelecomCallSurface?>(null)

    /** Why the last dial didn't start, for the UI. */
    val dialError = MutableStateFlow<String?>(null)

    init {
        scope.launch {
            pairing.pairing.map { it?.endpoint }.distinctUntilChanged().collectLatest { endpoint ->
                mutableClient.value?.close()
                mutableClient.value = endpoint?.let(::newClient)
                mutableClient.value?.let { watchAttention(it) }
            }
        }
    }

    private fun newClient(endpoint: String) = CallClient(
        connector = connector,
        endpoint = endpoint,
        device = LocalDevice(DeviceKind.PHONE, Build.MODEL ?: "phone"),
        mediaFactory = { WebRtcMediaPeer(app, ownsAudio = false) }, // Telecom owns audio on the phone
        scope = scope,
        app = AppInfo("gjetr-live-android", BuildConfig.VERSION_NAME),
    )

    /** Shows a notification for every new `attention` (suspends while the client lives). */
    private suspend fun watchAttention(client: CallClient) {
        var seen = client.state.value.attention.size
        client.state.collect { s ->
            val fresh = newAttention(seen, s.attention)
            seen = s.attention.size
            for (a in fresh) notifyAttention(s.lines.firstOrNull { it.id == a.lineId }?.title ?: a.lineId, a.text, a.lineId)
        }
    }

    private fun notifyAttention(title: String, text: String, lineId: String) {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(app, android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return
        val open = PendingIntent.getActivity(
            app, 0, Intent(app, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        NotificationManagerCompat.from(app).notify(lineId, ATTENTION_NOTIFICATION, CallNotifications.attention(app, title, text, open).build())
    }

    companion object {
        const val ATTENTION_NOTIFICATION = 2
    }
}
