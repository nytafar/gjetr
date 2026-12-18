package no.nyta.gjetrlive.wear

import android.app.Application
import android.content.Context
import android.net.Uri
import android.os.Build
import com.google.android.gms.wearable.DataMapItem
import com.google.android.gms.wearable.PutDataRequest
import com.google.android.gms.wearable.Wearable
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import no.nyta.gjetrlive.call.CallNotifications
import no.nyta.gjetrlive.call.PairingStore
import no.nyta.gjetrlive.call.WebRtcMediaPeer
import no.nyta.gjetrlive.core.AppInfo
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.DeviceKind
import no.nyta.gjetrlive.core.LocalDevice
import no.nyta.gjetrlive.core.OkHttp3Connector
import no.nyta.gjetrlive.core.Subs3

class WearApp : Application() {
    lateinit var graph: WearGraph
        private set

    override fun onCreate() {
        super.onCreate()
        CallNotifications.ensureChannels(this)
        // Before the graph, so the first connection already goes through the phone.
        PhoneRoute(this).start()
        graph = WearGraph(this)
    }
}

val Context.graph: WearGraph get() = (applicationContext as WearApp).graph

/** The watch's composition root: pairing (pushed from the phone), the CallClient, its media. */
class WearGraph(private val app: Application) {
    companion object {
        /** Shared with :app-phone's WatchPairing. */
        const val PAIRING_PATH = "/gjetr-live/pairing"
        const val KEY_ENDPOINT = "endpoint"
    }

    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    val pairing = PairingStore.get(app)
    // Protocol 3, as the phone (#37). The watch follows nothing: its store stays empty, and the link carries
    // only calls and lines.
    private val connector = OkHttp3Connector(Subs3(scope))
    private val mutableClient = MutableStateFlow<CallClient?>(null)
    val client: StateFlow<CallClient?> = mutableClient.asStateFlow()

    init {
        scope.launch {
            pairing.pairing.map { it?.endpoint }.distinctUntilChanged().collect { endpoint ->
                mutableClient.value?.close()
                mutableClient.value = endpoint?.let(::newClient)
            }
        }
        scope.launch { readPushedPairing() }
    }

    private fun newClient(endpoint: String): CallClient {
        lateinit var client: CallClient
        client = CallClient(
            connector = connector,
            endpoint = endpoint,
            device = LocalDevice(DeviceKind.WATCH, Build.MODEL ?: "watch"),
            // No Telecom on the watch: the peer takes audio focus itself; a permanent loss hangs up.
            mediaFactory = { WebRtcMediaPeer(app, ownsAudio = true).apply { onFocusLost = { scope.launch { client.hangUp("focus-lost") } } } },
            scope = scope,
            app = AppInfo("gjetr-live-wear", BuildConfig.VERSION_NAME),
        )
        return client
    }

    /** Picks up a pairing pushed while the app wasn't running. */
    private suspend fun readPushedPairing() {
        try {
            val uri = Uri.Builder().scheme(PutDataRequest.WEAR_URI_SCHEME).path(PAIRING_PATH).build()
            val items = Wearable.getDataClient(app).getDataItems(uri).await()
            try {
                val newest = items.map { DataMapItem.fromDataItem(it).dataMap }.maxByOrNull { it.getLong("at") }
                newest?.getString(KEY_ENDPOINT)?.let(::accept)
            } finally {
                items.release()
            }
        } catch (_: Exception) {
            // No Play services or no phone: the pairing arrives later through PairingListener.
        }
    }

    fun accept(endpoint: String) {
        if (endpoint != pairing.pairing.value?.endpoint) pairing.save(endpoint)
    }
}
