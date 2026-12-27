package no.nyta.gjetrlive.phone

import android.app.Application
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.call.CallNotifications
import no.nyta.gjetrlive.call.PairingStore
import no.nyta.gjetrlive.call.WebRtcMediaPeer
import no.nyta.gjetrlive.core.AppInfo
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.CallPhase
import no.nyta.gjetrlive.core.DeviceKind
import no.nyta.gjetrlive.core.Feature
import no.nyta.gjetrlive.core.LinkState
import no.nyta.gjetrlive.core.LocalDevice
import no.nyta.gjetrlive.core.OkHttp3Connector
import no.nyta.gjetrlive.core.Subs3
import no.nyta.gjetrlive.core.SubsShelf
import no.nyta.gjetrlive.phone.notify.AlertGate
import no.nyta.gjetrlive.widget.UsageWidgets
import java.io.File

class PhoneApp : Application() {
    /**
     * Built when something first needs it (an activity, a service, a receiver), not when the process starts: a
     * process started for the home-screen widget or its worker reads the usage shelf and never opens the link.
     */
    val graph: PhoneGraph by lazy { PhoneGraph(this, settings) }

    /** The phone's own choices (filter, sort, assistant gesture). Read without the graph, so without the link. */
    val settings by lazy { PhoneSettings(this) }

    override fun onCreate() {
        super.onCreate()
        CallNotifications.ensureChannels(this)
        AgentNotifications.ensureChannels(this)
        // The usage widget reads the shelf, and is redrawn from it while the process lives; no graph, no link.
        UsageWidgets.install(this, CoroutineScope(SupervisorJob() + Dispatchers.Default), ::usageShelf)
        // An e-ink reader's first start: light, Ink · Bare and Newsreader, once (ADR-0020); the user's after that.
        settings.applyInkPreset(no.nyta.gjetrlive.phone.theme.EinkProbe.verdict(this).eink)
    }
}

val Context.graph: PhoneGraph get() = (applicationContext as PhoneApp).graph

/**
 * The phone's composition root for what outlives a screen: the pairing, the one CallClient (rebuilt
 * when the pairing changes; it stays connected while the process lives, so lines and `attention`
 * arrive), and the call surface of the running call.
 */
class PhoneGraph(private val app: Application, val settings: PhoneSettings) {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    val pairing = PairingStore.get(app)
    /** The shell's store of protocol 3 subscriptions: it outlives each link, so a new one resumes them. */
    val subs = Subs3(scope, SubsShelf(File(app.noBackupFilesDir, "subs3")))
    private var lastEndpoint: String? = null
    private val connector = OkHttp3Connector(subs)

    private val mutableClient = MutableStateFlow<CallClient?>(null)
    val client: StateFlow<CallClient?> = mutableClient.asStateFlow()

    /** The Telecom surface of the running call, for the route picker. */
    val surface = MutableStateFlow<TelecomCallSurface?>(null)

    /** Why the last dial didn't start, for the UI. */
    val dialError = MutableStateFlow<String?>(null)

    /** Which view (the native view or Terminal) each agent shows. */
    val tabs = AgentTabs()

    /** Wall-clock time the current call became active (for the call screen, the call bar), else null. */
    val connectedAt = MutableStateFlow<Long?>(null)

    /** Whether CallService exists; a new dial waits for the old service to go after a hang-up. */
    val serviceRunning = MutableStateFlow(false)

    /** Agent notifications (design 07 §3c, F3b). */
    val alerter = AgentAlerter(app, settings)

    /** The agents list and the agents picked from it in Android's bubbles (a trial). */
    val bubbles = no.nyta.gjetrlive.phone.bubble.Bubbles(app)

    private val mutableDisconnected = MutableStateFlow(false)
    /**
     * Disconnect from the permanent notification: the link is closed and the background connection stops until
     * the app is opened again ([reconnect], from MainActivity).
     */
    val disconnected: StateFlow<Boolean> = mutableDisconnected.asStateFlow()

    /** When the link was last up (wall clock), for the permanent notification's "Last heard at". */
    val lastUp = MutableStateFlow<Long?>(null)

    fun disconnect() {
        mutableDisconnected.value = true
    }

    /** Undoes Disconnect, and tries the link at once if it is waiting to try again. */
    fun reconnect() {
        mutableDisconnected.value = false
        client.value?.retryNow()
    }

    /** A new default network (Wi-Fi back, a switch to mobile, the VPN up again): try the link at once. */
    private fun watchNetwork() {
        val cm = app.getSystemService(ConnectivityManager::class.java) ?: return
        try {
            cm.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    client.value?.retryNow()
                }
            })
        } catch (_: RuntimeException) {
            // Too many callbacks or no permission: the backoff still tries every 5 s.
        }
    }

    init {
        watchNetwork()
        // Usage belongs to the paired host: no pairing, no usage (Disconnect keeps it; it only stops the link).
        // The sessions kept on disk (#35) too.
        scope.launch { pairing.pairing.collect { if (it == null) { usageShelf(app).forget(); subs.clear(); settings.forgetHostTheme() } } }
        scope.launch {
            combine(pairing.pairing.map { it?.endpoint }, disconnected) { endpoint, off -> endpoint.takeUnless { off } }
                .distinctUntilChanged()
                .collectLatest { endpoint ->
                    mutableClient.value?.close()
                    // Another host: the sessions held were the old one's (Disconnect and back keeps them).
                    if (endpoint != null && endpoint != lastEndpoint) {
                        if (lastEndpoint != null) {
                            subs.clear()
                            // Its theme too: the next host sends its own, or has none.
                            settings.forgetHostTheme()
                        }
                        lastEndpoint = endpoint
                    }
                    lastUp.value = null
                    mutableClient.value = endpoint?.let(::newClient)
                    mutableClient.value?.let { c ->
                        coroutineScope {
                            launch { watchAttention(c) }
                            launch { watchCallClock(c) }
                            launch { alerter.run(c, subs) }
                            launch { bubbles.run(subs, alerter.summary) }
                            launch { c.state.collect { if (it.link == LinkState.UP) lastUp.value = System.currentTimeMillis() } }
                            // The host's theme (ADR-0016) is kept, so it applies before the link is up next time.
                            launch { c.state.map { it.hostTheme }.distinctUntilChanged().collect { t -> t?.let(settings::setHostTheme) } }
                            // In logcat, so a link that will not come back can be told from one that never went.
                            launch { c.state.map { it.link }.distinctUntilChanged().collect { Log.i("GjetrLink", "link $it") } }
                        }
                    }
                }
        }
    }

    private suspend fun watchCallClock(client: CallClient) {
        var callId: String? = null
        client.state.collect { s ->
            val call = s.call
            when {
                call == null -> { callId = null; connectedAt.value = null }
                call.callId != callId && call.phase == CallPhase.ACTIVE -> { callId = call.callId; connectedAt.value = System.currentTimeMillis() }
                call.callId != callId -> connectedAt.value = null
            }
        }
    }

    private fun newClient(endpoint: String) = CallClient(
        connector = connector,
        endpoint = endpoint,
        device = LocalDevice(DeviceKind.PHONE, Build.MODEL ?: "phone"),
        mediaFactory = { WebRtcMediaPeer(app, ownsAudio = false) }, // Telecom owns audio on the phone
        scope = scope,
        app = AppInfo("gjetr-android", BuildConfig.VERSION_NAME),
        features = listOf(Feature.TERM, Feature.SESSION, Feature.UI, Feature.PARK, Feature.SESSION_MARKDOWN, Feature.USAGE),
        usage = usageShelf(app),
        watchTerm = subs::watchTerm,
    )

    /** Shows a notification for every new `attention` (suspends while the client lives); the bell and a mute hold it. */
    private suspend fun watchAttention(client: CallClient) {
        var seen = client.state.value.attention.size
        client.state.collect { s ->
            val fresh = newAttention(seen, s.attention)
            seen = s.attention.size
            if (AlertGate.silenced(settings.ui.value.notifications, settings.muteUntil.value, System.currentTimeMillis())) return@collect
            for (a in fresh) notifyAttention(s.lines.firstOrNull { it.id == a.lineId }?.title ?: a.lineId, a.text, a.lineId)
        }
    }

    private fun notifyAttention(title: String, text: String, lineId: String) {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(app, android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return
        // Tapping opens the line (CoS: its messages), so the answer can be read without calling.
        val open = PendingIntent.getActivity(
            app, lineId.hashCode(), MainActivity.openLine(app, lineId),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        NotificationManagerCompat.from(app).notify(lineId, ATTENTION_NOTIFICATION, CallNotifications.attention(app, title, text, open).build())
    }

    companion object {
        const val ATTENTION_NOTIFICATION = 2
    }
}
