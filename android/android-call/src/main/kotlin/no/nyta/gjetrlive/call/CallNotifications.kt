// CallStyle notifications for an ongoing call and for `attention`. The ongoing-call shape follows
// agentic-wear LiveVoiceService.kt:704-731 (github.com/Bughunter-Geek/agentic-wear, Apache-2.0):
// CallStyle.forOngoingCall, CATEGORY_CALL, ongoing + silent, chronometer from the connect time.
package no.nyta.gjetrlive.call

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import no.nyta.gjetrlive.core.CallPhase
import no.nyta.gjetrlive.core.CallView

/** What the call notification's taps do. */
data class CallIntents(
    val open: PendingIntent,
    val hangUp: PendingIntent,
    val toggleMute: PendingIntent? = null,
    val toggleHold: PendingIntent? = null,
)

object CallNotifications {
    const val CALL_CHANNEL = "gjetr_call"
    const val ATTENTION_CHANNEL = "gjetr_attention"

    fun ensureChannels(context: Context) {
        val nm = context.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(
            NotificationChannel(CALL_CHANNEL, context.getString(R.string.gjetr_channel_call), NotificationManager.IMPORTANCE_DEFAULT),
        )
        nm.createNotificationChannel(
            NotificationChannel(ATTENTION_CHANNEL, context.getString(R.string.gjetr_channel_attention), NotificationManager.IMPORTANCE_HIGH),
        )
    }

    /** [lineTitle] names what a parked call waits for (design 06). */
    fun status(context: Context, call: CallView?, lineTitle: String = ""): String = when {
        call == null -> context.getString(R.string.gjetr_status_starting)
        call.phase == CallPhase.STARTING -> context.getString(R.string.gjetr_status_starting)
        call.phase == CallPhase.CONNECTING -> context.getString(R.string.gjetr_status_connecting)
        call.held -> context.getString(R.string.gjetr_status_held)
        call.phase == CallPhase.PARKED -> context.getString(R.string.gjetr_status_parked, lineTitle.ifBlank { call.lineId })
        call.phase == CallPhase.RESUMING -> context.getString(R.string.gjetr_status_resuming)
        call.muted -> context.getString(R.string.gjetr_status_muted)
        else -> context.getString(R.string.gjetr_status_active)
    }

    /**
     * The ongoing-call notification. [connectedAtMs] (wall clock) turns on the chronometer.
     * Returns the builder so the watch can attach an OngoingActivity before building.
     */
    fun ongoing(
        context: Context,
        title: String,
        status: String,
        intents: CallIntents,
        connectedAtMs: Long? = null,
        muted: Boolean = false,
        held: Boolean = false,
    ): NotificationCompat.Builder {
        val name = title.ifBlank { context.getString(R.string.gjetr_call_default_title) }.take(120)
        val builder = NotificationCompat.Builder(context, CALL_CHANNEL)
            .setSmallIcon(R.drawable.gjetr_ic_call)
            .setContentTitle(name)
            .setContentText(status)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setStyle(NotificationCompat.CallStyle.forOngoingCall(Person.Builder().setName(name).setImportant(true).build(), intents.hangUp))
            .setContentIntent(intents.open)
            .setOngoing(true)
            .setSilent(true)
            .setOnlyAlertOnce(true)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        intents.toggleMute?.let {
            val label = context.getString(if (muted) R.string.gjetr_action_unmute else R.string.gjetr_action_mute)
            builder.addAction(NotificationCompat.Action.Builder(null, label, it).build())
        }
        // CallStyle shows at most three actions: hang up, mute, hold.
        intents.toggleHold?.let {
            val label = context.getString(if (held) R.string.gjetr_action_resume else R.string.gjetr_action_hold)
            builder.addAction(NotificationCompat.Action.Builder(null, label, it).build())
        }
        if (connectedAtMs != null) builder.setWhen(connectedAtMs).setUsesChronometer(true).setShowWhen(true)
        return builder
    }

    /**
     * "A line has an answer waiting". The host's attention text names the line, not the content
     * (design 02, ch. 5); without one we say so ourselves.
     */
    fun attention(context: Context, lineTitle: String, text: String?, open: PendingIntent): NotificationCompat.Builder =
        NotificationCompat.Builder(context, ATTENTION_CHANNEL)
            .setSmallIcon(R.drawable.gjetr_ic_call)
            .setContentTitle(lineTitle)
            .setContentText(text?.takeIf { it.isNotBlank() } ?: context.getString(R.string.gjetr_attention_text))
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setContentIntent(open)
            .setAutoCancel(true)
}
