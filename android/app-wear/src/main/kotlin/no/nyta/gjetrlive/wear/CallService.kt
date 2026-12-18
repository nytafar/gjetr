// The watch's call service: FGS type microphone, startForeground once in onCreate, started from the
// visible app. The call surface is the CallStyle notification plus an OngoingActivity (no Telecom on
// the watch). Lifecycle after agentic-wear LiveVoiceService.kt (github.com/Bughunter-Geek/agentic-wear,
// Apache-2.0): one call per service, the end of the call stops the service.
package no.nyta.gjetrlive.wear

import android.Manifest
import android.app.Notification
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleService
import androidx.lifecycle.lifecycleScope
import androidx.wear.ongoing.OngoingActivity
import androidx.wear.ongoing.Status
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.call.CallIntents
import no.nyta.gjetrlive.call.CallNotifications
import no.nyta.gjetrlive.call.NotificationCallSurface
import no.nyta.gjetrlive.call.R as CallR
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
        private const val EXTRA_LINE = "line"

        /** Call from the visible app, after RECORD_AUDIO is granted. */
        fun dial(context: Context, lineId: String) {
            ContextCompat.startForegroundService(context, Intent(context, CallService::class.java).setAction(ACTION_DIAL).putExtra(EXTRA_LINE, lineId))
        }

        private fun pending(context: Context, action: String, code: Int): PendingIntent = PendingIntent.getService(
            context, code, Intent(context, CallService::class.java).setAction(action),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    private var running: Job? = null
    private var foreground = false

    private val intents by lazy {
        CallIntents(
            open = PendingIntent.getActivity(
                this, 1, Intent(this, MainActivity::class.java),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            ),
            hangUp = pending(this, ACTION_HANG_UP, 2),
            toggleMute = pending(this, ACTION_TOGGLE_MUTE, 3),
        )
    }

    /** Attaches the OngoingActivity (wear-ongoing) to the call notification. */
    private fun decorate(builder: NotificationCompat.Builder, status: String) {
        OngoingActivity.Builder(this, NOTIFICATION, builder)
            .setStaticIcon(CallR.drawable.gjetr_ic_call)
            .setTouchIntent(intents.open)
            .setStatus(Status.Builder().addTemplate(status).build())
            .build()
            .apply(this)
    }

    override fun onCreate() {
        super.onCreate()
        CallNotifications.ensureChannels(this)
        val status = CallNotifications.status(this, null)
        val first = CallNotifications.ongoing(this, "", status, intents).also { decorate(it, status) }.build()
        try {
            ServiceCompat.startForeground(this, NOTIFICATION, first, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
            foreground = true
        } catch (e: Exception) {
            Log.w(TAG, "startForeground failed", e)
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
                if (running == null && lineId != null && client != null) running = lifecycleScope.launch { runCall(lineId) }
            }
            ACTION_HANG_UP -> lifecycleScope.launch { client?.hangUp("notification") }
            ACTION_TOGGLE_MUTE -> client?.state?.value?.call?.let { client.setMuted(!it.muted) }
        }
        if (running == null) finish()
        return START_NOT_STICKY
    }

    private suspend fun runCall(lineId: String) {
        val client = graph.client.value ?: return finish()
        try {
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
            NotificationCallSurface(this, intents, post, ::decorate).present(client, line)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "call failed", e)
        } finally {
            finish()
        }
    }

    private fun canNotify() = Build.VERSION.SDK_INT < 33 ||
        ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    private fun finish() {
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        val client = graph.client.value
        if (running?.isActive == true && client != null) graph.scope.launch { client.hangUp("service-gone") }
        super.onDestroy()
    }
}
