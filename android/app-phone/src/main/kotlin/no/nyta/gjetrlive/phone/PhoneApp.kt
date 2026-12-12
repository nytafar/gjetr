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
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import no.nyta.gjetrlive.core.Term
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
import no.nyta.gjetrlive.core.LocalDevice
import no.nyta.gjetrlive.core.OkHttpConnector

class PhoneApp : Application() {
    lateinit var graph: PhoneGraph
        private set

    override fun onCreate() {
        super.onCreate()
        CallNotifications.ensureChannels(this)
        AgentNotifications.ensureChannels(this)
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

    /** What Økt remembers across the middle's changes (folds, drafts, reading place, tab). */
    val okt = no.nyta.gjetrlive.phone.session.SessionMemory()

    /** The phone's own choices (filter, sort, assistant gesture). */
    val settings = PhoneSettings(app)

    /** Wall-clock time the current call became active (for the call screen, the call bar), else null. */
    val connectedAt = MutableStateFlow<Long?>(null)

    /** Whether CallService exists; a new dial waits for the old service to go after a hang-up. */
    val serviceRunning = MutableStateFlow(false)

    init {
        scope.launch {
            pairing.pairing.map { it?.endpoint }.distinctUntilChanged().collectLatest { endpoint ->
                mutableClient.value?.close()
                mutableClient.value = endpoint?.let(::newClient)
                mutableClient.value?.let { c ->
                    coroutineScope {
                        launch { watchAttention(c) }
                        launch { watchCallClock(c) }
                        launch { watchAgents(c) }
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
        app = AppInfo("gjetr-live-android", BuildConfig.VERSION_NAME),
        features = listOf(Feature.WORKSPACE, Feature.TERM, Feature.SESSION, Feature.UI, Feature.PARK),
    )

    /**
     * Agent notifications (AgentAlertRules): «Venter på deg» and «Ferdig» on transitions, none for the agent
     * in the middle with the app in front; Godkjenn/Avslå follow «Krev trykk» and the request.
     */
    private suspend fun watchAgents(client: CallClient) {
        var before: List<Term>? = null
        var requireTap = client.state.value.requireTap == true
        combine(client.state, client.looking) { s, looking -> Triple(s.workspace?.terms, s.requireTap == true, looking) }
            .distinctUntilChanged()
            .collect { (terms, tap, looking) ->
                if (terms == null) return@collect
                for (a in AgentAlertRules.changes(before, terms, looking, tap)) post(client, a)
                if (tap != requireTap) {
                    requireTap = tap
                    for (a in AgentAlertRules.onRequireTap(terms, looking, tap)) post(client, a)
                }
                before = terms
            }
    }

    private fun post(client: CallClient, alert: AgentAlert) {
        when (alert) {
            is AgentAlert.Waiting -> AgentNotifications.waiting(app, alert.term, alert.decide)
            is AgentAlert.Clear -> AgentNotifications.clear(app, alert.addr)
            is AgentAlert.Done -> scope.launch {
                // The answer's first line, read through Økt when the agent has it (one turn, closed again).
                val line = if (alert.term.session != null) runCatching { AgentNotifications.answerLine(client.sessions.peek(alert.addr)) }.getOrNull() else null
                AgentNotifications.done(app, alert.term, line)
            }
        }
    }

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
