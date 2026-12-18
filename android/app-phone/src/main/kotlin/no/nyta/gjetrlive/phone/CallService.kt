// The call's foreground service and composition root for one call (design 02, 4.8). Type
// phoneCall|microphone; startForeground once, in onCreate; started from a visible activity, since a
// microphone FGS can't be created from the background. The notification shape and the mute/end
// actions follow zeron VoiceCallService.kt:76-199 (github.com/zeronsh/zeron, MIT).
package no.nyta.gjetrlive.phone

import android.Manifest
import android.app.Notification
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.telecom.CallEndpointCompat
import androidx.lifecycle.LifecycleService
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.call.CallIntents
import no.nyta.gjetrlive.call.CallNotifications
import no.nyta.gjetrlive.call.NotificationCallSurface
import no.nyta.gjetrlive.call.ParkTones
import no.nyta.gjetrlive.call.ParkedMic
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.ParkCue
import no.nyta.gjetrlive.core.ParkCues
import no.nyta.gjetrlive.core.ResumeWhy
import no.nyta.gjetrlive.core.Tones
import no.nyta.gjetrlive.core.LineInfo
import no.nyta.gjetrlive.core.LineKind
import no.nyta.gjetrlive.core.LineState

class CallService : LifecycleService() {
    companion object {
        private const val TAG = "GjetrCallService"
        const val NOTIFICATION = 1
        private const val ACTION_DIAL = "no.nyta.gjetrlive.DIAL"
        private const val ACTION_HANG_UP = "no.nyta.gjetrlive.HANG_UP"
        private const val ACTION_TOGGLE_MUTE = "no.nyta.gjetrlive.TOGGLE_MUTE"
        private const val ACTION_TOGGLE_HOLD = "no.nyta.gjetrlive.TOGGLE_HOLD"
        private const val EXTRA_LINE = "line"

        /** Call from a visible activity, after RECORD_AUDIO is granted. */
        fun dial(context: Context, lineId: String) {
            ContextCompat.startForegroundService(context, Intent(context, CallService::class.java).setAction(ACTION_DIAL).putExtra(EXTRA_LINE, lineId))
        }

        fun hangUp(context: Context) = context.startService(Intent(context, CallService::class.java).setAction(ACTION_HANG_UP))

        private fun pending(context: Context, action: String, code: Int): PendingIntent = PendingIntent.getService(
            context, code, Intent(context, CallService::class.java).setAction(action),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

        /**
         * The call notification's taps. ConnectionService (F3b) shares [NOTIFICATION] with this service, so the
         * permanent notification becomes the call's while one runs; started during a call it shows this one.
         */
        fun intents(context: Context) = CallIntents(
            open = PendingIntent.getActivity(
                context, 1, MainActivity.openCall(context),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            ),
            hangUp = pending(context, ACTION_HANG_UP, 2),
            toggleMute = pending(context, ACTION_TOGGLE_MUTE, 3),
            toggleHold = pending(context, ACTION_TOGGLE_HOLD, 4),
        )
    }

    private var running: Job? = null
    private var foreground = false

    private val intents by lazy { intents(this) }

    override fun onCreate() {
        super.onCreate()
        graph.serviceRunning.value = true
        CallNotifications.ensureChannels(this)
        val first = CallNotifications.ongoing(this, "", CallNotifications.status(this, null), intents).build()
        try {
            ServiceCompat.startForeground(
                this, NOTIFICATION, first,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE,
            )
            foreground = true
        } catch (e: Exception) {
            // E.g. started from the background: a microphone FGS can't be created there.
            Log.w(TAG, "startForeground failed", e)
            graph.dialError.value = e.message ?: "could not start the call service"
            stopSelf()
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        super.onStartCommand(intent, flags, startId)
        if (!foreground) return START_NOT_STICKY
        val client = graph.client.value
        when (intent?.action) {
            ACTION_DIAL -> {
                val lineId = intent.getStringExtra(EXTRA_LINE)
                if (running == null && lineId != null && client != null) {
                    running = lifecycleScope.launch { runCall(lineId) }
                } else if (running == null) {
                    finish()
                }
            }
            ACTION_HANG_UP -> lifecycleScope.launch { client?.hangUp("notification") }
            ACTION_TOGGLE_MUTE -> client?.state?.value?.call?.let { client.setMuted(!it.muted) }
            // Telecom follows: TelecomCallSurface calls setInactive/setActive when `held` changes.
            ACTION_TOGGLE_HOLD -> client?.state?.value?.call?.let { client.setHeld(!it.held) }
        }
        if (running == null && intent?.action != ACTION_DIAL) finish()
        return START_NOT_STICKY
    }

    private suspend fun runCall(lineId: String) {
        val client = graph.client.value ?: return finish()
        try {
            graph.dialError.value = null
            client.dial(lineId)
            // Local setup can fail before the host gets a call. Let the service finish so Call can be tapped again.
            if (client.state.value.call?.lineId != lineId) return
            val line = client.state.value.lines.firstOrNull { it.id == lineId }
                ?: LineInfo(id = lineId, kind = LineKind.SESSION, title = lineId, state = LineState.IDLE, unheard = 0)
            val post: (Notification) -> Unit = { n ->
                if (canNotify()) {
                    try {
                        NotificationManagerCompat.from(this).notify(NOTIFICATION, n)
                    } catch (_: SecurityException) {
                        // Notifications were turned off meanwhile.
                    }
                }
            }
            val surface = TelecomCallSurface(this, NotificationCallSurface(this, intents, post))
            graph.surface.value = surface
            coroutineScope {
                val parking = launch { parking(client) }
                val music = launch { holdMusic(client, surface) }
                surface.present(client, line)
                parking.cancel()
                music.cancel()
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "call failed", e)
            graph.dialError.value = e.message ?: e.toString()
        } finally {
            graph.surface.value = null
            finish()
        }
    }

    /**
     * Design 06 on the phone: the tones in and out of parking, and the parked mic, which brings the
     * voice back when the user starts to talk and hands what it heard to the new session.
     */
    private suspend fun parking(client: CallClient) {
        val cues = ParkCues()
        lateinit var mic: ParkedMic
        mic = ParkedMic {
            cues.speech()
            graph.scope.launch {
                // Not sent (no host, on hold, already resuming): keep listening for the next start.
                if (!client.resume(ResumeWhy.SPEECH)) {
                    cues.speechDropped()
                    mic.relisten()
                }
            }
        }
        try {
            client.state.map { it.call }.distinctUntilChanged().collect { call ->
                for (cue in cues.next(call)) when (cue) {
                    ParkCue.PARK_TONE -> ParkTones.play(Tones.park(ParkTones.rate()))
                    ParkCue.LISTEN_TONE -> ParkTones.play(Tones.listening(ParkTones.rate()))
                    ParkCue.MIC_ON -> mic.start()
                    ParkCue.MIC_OFF -> mic.stop()
                }
            }
        } finally {
            mic.stop(force = true)
        }
    }

    /**
     * Hold music (issue #2): plays while the line waits, and after a quiet spell while the agent works
     * (issue #9), if it is on and the call is not on the speaker; the call screen's toggle, speech on the
     * line, or a switch to the speaker stops it at once.
     */
    private suspend fun holdMusic(client: CallClient, surface: TelecomCallSurface) {
        val player = HoldMusicPlayer()
        val speaker = surface.routes.map { it.current?.type == CallEndpointCompat.TYPE_SPEAKER }
        try {
            combine(client.state.map { it.call }, graph.settings.holdMusic, speaker) { call, prefs, loud ->
                musicCue(call, prefs, loud)
            }
                .distinctUntilChanged()
                .collectLatest { cue ->
                    if (cue == null) return@collectLatest player.stop()
                    val wait = cue.at - System.currentTimeMillis()
                    if (wait > 0) {
                        player.stop()
                        delay(wait)
                    }
                    player.play(cue.url)
                }
        } finally {
            player.stop()
        }
    }

    private fun canNotify() = Build.VERSION.SDK_INT < 33 ||
        ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    private fun finish() {
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        // The service going away ends the call: nothing else holds the mic.
        val client = graph.client.value
        if (running?.isActive == true && client != null) graph.scope.launch { client.hangUp("service-gone") }
        graph.serviceRunning.value = false
        super.onDestroy()
    }
}
