// The background connection (design 07 §3c, F3b): a foreground service that keeps the process, and with it
// PhoneGraph's one CallClient and its notifications, alive while the app is closed or swiped away. The client
// already reconnects by itself (1, 2, 5 s, then every 5 s); this adds "Retry now", and Disconnect.
//
// Type specialUse (target SDK 35): the link is neither a data sync (limited to 6 h a day on Android 15) nor
// a call. It may start from BOOT_COMPLETED and MY_PACKAGE_REPLACED (BootReceiver), which Android 15 forbids
// for dataSync, phoneCall and microphone. Restarted by the system (START_STICKY) if the process is killed.
//
// The permanent notification shares its id with CallService's, so during a call there is one notification,
// the call's: this service stops drawing while CallService runs, and draws its own again after. Android keeps
// a notification that two foreground services share until the last of them lets it go.
package no.nyta.gjetrlive.phone

import android.app.Notification
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.text.format.DateFormat
import android.util.Log
import android.widget.RemoteViews
import androidx.compose.ui.graphics.toArgb
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleService
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.call.CallNotifications
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.core.LineKind
import no.nyta.gjetrlive.phone.notify.NoteUsageViews
import no.nyta.gjetrlive.phone.notify.StatusAction
import no.nyta.gjetrlive.phone.notify.StatusInput
import no.nyta.gjetrlive.phone.notify.StatusModel
import no.nyta.gjetrlive.phone.notify.StatusState
import no.nyta.gjetrlive.phone.notify.StatusView
import no.nyta.gjetrlive.phone.notify.usageNoteChoice

class ConnectionService : LifecycleService() {
    companion object {
        private const val TAG = "GjetrConnection"
        private const val ACTION_MUTE_HOUR = "no.nyta.gjetrlive.MUTE_HOUR"
        private const val ACTION_UNMUTE = "no.nyta.gjetrlive.UNMUTE"
        private const val ACTION_DISCONNECT = "no.nyta.gjetrlive.DISCONNECT"
        private const val ACTION_RETRY = "no.nyta.gjetrlive.RETRY"

        /** Least time between two redraws of the permanent notification while agents work. */
        private const val REDRAW_MS = 2_000L

        /** Whether the service should run now: the setting is on, the phone is paired, and not disconnected. */
        fun wanted(context: Context): Boolean {
            val g = context.graph
            return g.settings.notify.value.background && g.pairing.pairing.value != null && !g.disconnected.value
        }

        /**
         * Starts the service when [wanted]; call from a visible activity, the settings, or BootReceiver (Android
         * does not let a foreground service start from the background otherwise). Stopping is the service's own.
         */
        fun sync(context: Context) {
            if (!wanted(context)) return
            try {
                ContextCompat.startForegroundService(context, Intent(context, ConnectionService::class.java))
            } catch (e: Exception) {
                // ForegroundServiceStartNotAllowedException and friends: the next visible start tries again.
                Log.w(TAG, "could not start the background connection", e)
            }
        }

        private fun pending(context: Context, action: String, code: Int): PendingIntent = PendingIntent.getService(
            context, code, Intent(context, ConnectionService::class.java).setAction(action),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    private var foreground = false
    private var lastPosted: StatusView? = null
    private var lastPostedAt = 0L

    override fun onCreate() {
        super.onCreate()
        CallNotifications.ensureChannels(this)
        AgentNotifications.ensureChannels(this)
        val first = if (graph.serviceRunning.value) callNotification() else build(view())
        try {
            ServiceCompat.startForeground(
                this, CallService.NOTIFICATION, first,
                if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0,
            )
            foreground = true
        } catch (e: Exception) {
            Log.w(TAG, "startForeground failed", e)
            stopSelf()
            return
        }
        lifecycleScope.launch { watch() }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        super.onStartCommand(intent, flags, startId)
        if (!foreground) return START_NOT_STICKY
        val s = graph.settings
        when (intent?.action) {
            ACTION_MUTE_HOUR -> s.setMuteUntil(System.currentTimeMillis() + StatusModel.MUTE_MS)
            ACTION_UNMUTE -> s.setBell(true)
            ACTION_RETRY -> graph.client.value?.retryNow()
            ACTION_DISCONNECT -> {
                graph.disconnect()
                AgentNotifications.cancelAll(this)
                stop()
                return START_NOT_STICKY
            }
        }
        if (!wanted(this)) {
            stop()
            return START_NOT_STICKY
        }
        return START_STICKY
    }

    /** Redraws the permanent notification when what it shows changes, and stops when it is no longer wanted. */
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    private suspend fun watch() {
        val g = graph
        val clientState = g.client.flatMapLatest { it?.state ?: flowOf(ClientState()) }
        // A mute runs out by itself: tick once a minute so "Muted until" goes when it is over.
        val minute = flow {
            while (true) {
                emit(System.currentTimeMillis() / 60_000)
                delay(60_000 - System.currentTimeMillis() % 60_000)
            }
        }
        val wanted = combine(g.settings.notify, g.pairing.pairing, g.disconnected) { n, p, off -> n.background && p != null && !off }
        lifecycleScope.launch {
            wanted.distinctUntilChanged().collect { if (!it) stop() }
        }
        combine(clientState, g.settings.ui, g.settings.muteUntil, g.serviceRunning, g.lastUp) { _, _, _, _, _ -> Unit }
            .combine(minute) { _, _ -> Unit }
            // Usage (design 10): a redraw when the shelf's view changes; one that changes nothing drawn is skipped.
            .combine(usageShelf(this).view) { _, _ -> Unit }
            .collect { redraw() }
    }

    private suspend fun redraw() {
        if (graph.serviceRunning.value) {
            lastPosted = null // CallService draws the shared notification; ours comes back after the call
            return
        }
        val v = view()
        if (v == lastPosted) return
        val wait = REDRAW_MS - (System.currentTimeMillis() - lastPostedAt)
        if (wait > 0 && v.state == lastPosted?.state) delay(wait)
        // A call may have started while waiting: its notification is the one to show now.
        if (graph.serviceRunning.value || !foreground) return
        val now = view()
        lastPosted = now
        lastPostedAt = System.currentTimeMillis()
        if (!AgentNotifications.allowed(this)) return
        try {
            NotificationManagerCompat.from(this).notify(CallService.NOTIFICATION, build(now))
        } catch (_: SecurityException) {
        }
    }

    private fun view(): StatusView {
        val g = graph
        val s = g.client.value?.state?.value ?: ClientState()
        return StatusModel.of(
            StatusInput(
                link = s.link,
                host = s.host?.name ?: g.pairing.pairing.value?.endpoint?.let(::hostOf),
                workspace = s.workspace,
                hasCos = s.lines.any { it.kind == LineKind.COS },
                onCall = g.serviceRunning.value,
                bell = g.settings.ui.value.notifications,
                muteUntil = g.settings.muteUntil.value,
                now = System.currentTimeMillis(),
                lastUp = g.lastUp.value,
                usage = usageShelf(this).view.value,
                usageChoice = usageNoteChoice(this),
            ),
        ) { DateFormat.getTimeFormat(this).format(java.util.Date(it)) }
    }

    private fun hostOf(endpoint: String): String = endpoint.substringAfter("://").substringBefore('/').substringBefore(':')

    private fun callNotification(): Notification {
        val call = graph.client.value?.state?.value?.call
        return CallNotifications.ongoing(this, "", CallNotifications.status(this, call), CallService.intents(this), muted = call?.muted == true, held = call?.held == true).build()
    }

    private fun build(v: StatusView): Notification {
        val cos = graph.client.value?.state?.value?.lines?.firstOrNull { it.kind == LineKind.COS }
        val call = cos?.takeIf { v.call }?.let {
            PendingIntent.getActivity(this, "call-cos".hashCode(), MainActivity.dialLine(this, it.id), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        }
        fun views(layout: Int, withText: Boolean) = RemoteViews(packageName, layout).apply {
            setTextViewText(R.id.title, v.title)
            if (withText) {
                setTextViewText(R.id.text, v.text)
                setViewVisibility(R.id.text, if (v.text.isEmpty()) android.view.View.GONE else android.view.View.VISIBLE)
            }
            // Usage (design 10): folded it takes the row and the counts are in the head; opened it goes under them.
            v.usage?.let { u ->
                NoteUsageViews.fill(this@ConnectionService, this, folded = !withText, u)
                if (!withText) setViewVisibility(R.id.title, android.view.View.GONE)
            }
            if (call != null) setOnClickPendingIntent(R.id.call, call)
            setViewVisibility(R.id.call, if (call != null) android.view.View.VISIBLE else android.view.View.GONE)
        }
        val open = PendingIntent.getActivity(
            this, "open-app".hashCode(),
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val b = NotificationCompat.Builder(this, AgentNotifications.CONNECTION_CHANNEL)
            .setSmallIcon(R.drawable.gjetr_ic_note)
            .setSubText(v.header)
            .setContentTitle(v.title.ifEmpty { v.header })
            .setContentText(v.text)
            .setStyle(NotificationCompat.DecoratedCustomViewStyle())
            .setCustomContentView(views(R.layout.note_status, withText = false))
            .setCustomBigContentView(views(R.layout.note_status_big, withText = true))
            .setContentIntent(open)
            .setOngoing(true)
            .setSilent(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        if (v.state == StatusState.LINK_DOWN) {
            b.setColor(no.nyta.gjetrlive.phone.theme.GjTokens.Night.error.toArgb())
        }
        v.downSince?.let { b.setWhen(it).setShowWhen(true) } ?: b.setShowWhen(false)
        for (a in v.actions) {
            val (label, action, code) = when (a) {
                StatusAction.MUTE_HOUR -> Triple(R.string.notify_mute_hour, ACTION_MUTE_HOUR, 21)
                StatusAction.UNMUTE -> Triple(R.string.notify_unmute, ACTION_UNMUTE, 22)
                StatusAction.TURN_ON -> Triple(R.string.notify_turn_on, ACTION_UNMUTE, 22)
                StatusAction.DISCONNECT -> Triple(R.string.notify_disconnect, ACTION_DISCONNECT, 23)
                StatusAction.RETRY -> Triple(R.string.notify_retry, ACTION_RETRY, 24)
            }
            b.addAction(0, getString(label), pending(this, action, code))
        }
        return b.build()
    }

    private fun stop() {
        foreground = false
        // Shared with CallService: Android keeps it while a call's service still holds it.
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }
}
