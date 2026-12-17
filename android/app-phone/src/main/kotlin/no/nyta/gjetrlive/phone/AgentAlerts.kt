// Agent notifications on Android (design 07 §3c, F3b; the gallery's notifications page). What notifies and
// what it says is decided in notify/* (pure, tested); this draws it. Channels per kind, so Android's own
// controls work: Needs you (high), Errors (high), Done (low, silent), Connection (low, the permanent one) and
// the call's own. One notification per agent (tag) that the next replaces, one done notification for all
// agents that finished, all in one group ordered by sort key: newest need first, then errors, then done.
//
// Allow and Deny (a decidable Codex command, «Answer from the notification» on) ask for the unlock first and go
// to DecideReceiver → DecideWorker → `term.decide` over the link. The lock screen shows everything, or with
// «Hide what it asks» who needs you and not what for.
package no.nyta.gjetrlive.phone

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import androidx.compose.ui.graphics.toArgb
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull
import no.nyta.gjetrlive.core.Decision
import no.nyta.gjetrlive.core.HostMessage
import no.nyta.gjetrlive.core.LinkState
import no.nyta.gjetrlive.core.RequestException
import no.nyta.gjetrlive.phone.notify.AgentMark
import no.nyta.gjetrlive.phone.notify.AlertKind
import no.nyta.gjetrlive.phone.notify.AlertSetRules
import no.nyta.gjetrlive.phone.notify.DoneNote
import no.nyta.gjetrlive.phone.notify.LockMode
import no.nyta.gjetrlive.phone.notify.Note
import no.nyta.gjetrlive.phone.notify.NoteAction
import no.nyta.gjetrlive.phone.notify.NoteState
import no.nyta.gjetrlive.phone.notify.NoteTexts
import no.nyta.gjetrlive.phone.notify.AnswerResult
import no.nyta.gjetrlive.phone.notify.Words

object AgentNotifications {
    const val NEEDS_CHANNEL = "gjetr_agent_waiting"
    const val ERRORS_CHANNEL = "gjetr_agent_error"
    const val DONE_CHANNEL = "gjetr_agent_done"
    const val CONNECTION_CHANNEL = "gjetr_connection"
    private const val GROUP = "no.nyta.gjetrlive.AGENTS"
    private const val SUMMARY_TAG = "summary"
    private const val ID = 10

    fun ensureChannels(context: Context) {
        val nm = context.getSystemService(NotificationManager::class.java)
        fun channel(id: String, name: Int, about: Int, importance: Int) =
            NotificationChannel(id, context.getString(name), importance).apply { description = context.getString(about) }
        nm.createNotificationChannels(
            listOf(
                channel(NEEDS_CHANNEL, R.string.channel_waiting, R.string.channel_waiting_about, NotificationManager.IMPORTANCE_HIGH),
                channel(ERRORS_CHANNEL, R.string.channel_errors, R.string.channel_errors_about, NotificationManager.IMPORTANCE_HIGH),
                channel(DONE_CHANNEL, R.string.channel_done, R.string.channel_done_about, NotificationManager.IMPORTANCE_LOW),
                channel(CONNECTION_CHANNEL, R.string.channel_connection, R.string.channel_connection_about, NotificationManager.IMPORTANCE_LOW).apply {
                    setShowBadge(false)
                },
            ),
        )
    }

    fun allowed(context: Context) = android.os.Build.VERSION.SDK_INT < 33 ||
        ContextCompat.checkSelfPermission(context, android.Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    private fun post(context: Context, tag: String, n: android.app.Notification) {
        if (!allowed(context)) return
        try {
            NotificationManagerCompat.from(context).notify(tag, ID, n)
        } catch (_: SecurityException) {
            // Notifications were turned off meanwhile.
        }
        summary(context)
    }

    fun cancel(context: Context, tag: String) {
        NotificationManagerCompat.from(context).cancel(tag, ID)
        summary(context)
    }

    /** Whether the agent notification [tag] is showing now. */
    fun isShown(context: Context, tag: String): Boolean =
        context.getSystemService(NotificationManager::class.java).activeNotifications.any { it.id == ID && it.tag == tag }

    /** Takes every agent notification away (Disconnect, a new pairing). */
    fun cancelAll(context: Context) {
        val nm = context.getSystemService(NotificationManager::class.java)
        for (s in nm.activeNotifications) if (s.id == ID) nm.cancel(s.tag, ID)
    }

    /** The group's summary while it has children; Android draws the children, and this ties them together. */
    private fun summary(context: Context) {
        val nm = context.getSystemService(NotificationManager::class.java)
        val children = nm.activeNotifications.count { it.id == ID && it.tag != SUMMARY_TAG && it.notification.group == GROUP }
        if (children == 0) {
            nm.cancel(SUMMARY_TAG, ID)
            return
        }
        if (!allowed(context)) return
        val n = NotificationCompat.Builder(context, NEEDS_CHANNEL)
            .setSmallIcon(R.drawable.gjetr_ic_note)
            .setContentTitle(context.getString(R.string.notify_waiting_summary))
            .setGroup(GROUP)
            .setGroupSummary(true)
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
            .setSilent(true)
            .setSortKey("0")
            .setContentIntent(openApp(context))
            .build()
        try {
            NotificationManagerCompat.from(context).notify(SUMMARY_TAG, ID, n)
        } catch (_: SecurityException) {
        }
    }

    private fun openApp(context: Context): PendingIntent = PendingIntent.getActivity(
        context, "open-app".hashCode(),
        Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun open(context: Context, addr: String, lineId: String?): PendingIntent = PendingIntent.getActivity(
        context, ("open:$addr").hashCode(), MainActivity.openTerm(context, addr, lineId),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun decide(context: Context, addr: String, requestId: String, decision: Decision): PendingIntent = PendingIntent.getBroadcast(
        context, ("decide:" + addr + decision.name).hashCode(),
        DecideReceiver.intent(context, addr, requestId, decision),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun channelOf(kind: AlertKind) = when (kind) {
        AlertKind.PERMISSION, AlertKind.QUESTION -> NEEDS_CHANNEL
        AlertKind.ERROR, AlertKind.MACHINE -> ERRORS_CHANNEL
        AlertKind.DONE -> DONE_CHANNEL
    }

    /** The small icon's tint: the state's colour in the theme picked for the phone's own dark mode (the shade follows it). */
    private fun colorOf(context: Context, state: NoteState): Int {
        val p = no.nyta.gjetrlive.phone.theme.ThemeResolver.forSystem(context)
        return when (state) {
            NoteState.BLOCKED -> p.blocked
            NoteState.ERROR -> p.error
            NoteState.DONE -> p.done
        }.toArgb()
    }

    private fun builder(context: Context, channel: String, state: NoteState, title: String, text: String, where: String, sortKey: String) =
        NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.drawable.gjetr_ic_note)
            .setColor(colorOf(context, state))
            .setContentTitle(title)
            .setContentText(text)
            .setSubText(where.takeIf { it.isNotBlank() })
            .setGroup(GROUP)
            .setSortKey(sortKey)
            .setAutoCancel(true)
            .setShowWhen(true)

    /** A permission, question, error or unreachable machine. [silent]: an update that should not sound again. */
    fun show(context: Context, note: Note, lock: LockMode, silent: Boolean = false) {
        val channel = channelOf(note.kind)
        val tap = note.addr?.let { open(context, it, note.lineId) } ?: openApp(context)
        val b = builder(context, channel, note.state, note.title, note.text, note.where, note.sortKey)
            .setStyle(NotificationCompat.BigTextStyle().bigText(note.text))
            .setCategory(if (note.kind == AlertKind.ERROR || note.kind == AlertKind.MACHINE) NotificationCompat.CATEGORY_ERROR else NotificationCompat.CATEGORY_STATUS)
            .setContentIntent(tap)
            .setOnlyAlertOnce(silent)
            .setSilent(silent)
        if (note.kind != AlertKind.MACHINE) b.setLargeIcon(AgentMark.bitmap(context, note.agent, note.state))
        for (a in note.actions) {
            val action = when (a) {
                NoteAction.ALLOW -> note.requestId?.let { r -> note.addr?.let { addr ->
                    NotificationCompat.Action.Builder(0, context.getString(R.string.notify_approve), decide(context, addr, r, Decision.APPROVE))
                } }
                NoteAction.DENY -> note.requestId?.let { r -> note.addr?.let { addr ->
                    NotificationCompat.Action.Builder(0, context.getString(R.string.notify_deny), decide(context, addr, r, Decision.DENY))
                } }
                NoteAction.OPEN -> NotificationCompat.Action.Builder(0, context.getString(R.string.notify_open), tap)
            } ?: continue
            // Answering asks for the unlock first (Android 12+); Open unlocks anyway.
            if (a != NoteAction.OPEN) action.setAuthenticationRequired(true)
            b.addAction(action.build())
        }
        lockScreen(context, b, lock, channel, note.state, note.title, note.hiddenText, note.where, tap)
        post(context, note.tag, b.build())
    }

    /** The done notification for everything that finished, or none. */
    fun showDone(context: Context, done: DoneNote?, lock: LockMode) {
        if (done == null) {
            cancel(context, NoteTexts.DONE_TAG)
            return
        }
        val tap = done.addr?.let { open(context, it, done.lineId) } ?: openApp(context)
        val b = builder(context, DONE_CHANNEL, NoteState.DONE, done.title, done.text, done.where, done.sortKey)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setContentIntent(tap)
            .setSilent(true)
            .setOnlyAlertOnce(true)
            .addAction(0, context.getString(R.string.notify_open), tap)
            .setDeleteIntent(
                PendingIntent.getBroadcast(
                    context, "done-dismissed".hashCode(),
                    Intent(context, DoneDismissReceiver::class.java).setAction(DoneDismissReceiver.ACTION),
                    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                ),
            )
        if (done.lines.isEmpty()) {
            b.setStyle(NotificationCompat.BigTextStyle().bigText(done.text))
            b.setLargeIcon(AgentMark.bitmap(context, done.agent, NoteState.DONE))
        } else {
            b.setStyle(NotificationCompat.InboxStyle().also { s -> done.lines.take(6).forEach { s.addLine(it) } })
        }
        lockScreen(context, b, lock, DONE_CHANNEL, NoteState.DONE, done.title, done.hiddenText, done.where, tap)
        post(context, NoteTexts.DONE_TAG, b.build())
    }

    private fun lockScreen(
        context: Context,
        b: NotificationCompat.Builder,
        lock: LockMode,
        channel: String,
        state: NoteState,
        title: String,
        hidden: String,
        where: String,
        tap: PendingIntent,
    ) {
        if (lock == LockMode.ALL) {
            b.setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            return
        }
        val public = NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.drawable.gjetr_ic_note)
            .setColor(colorOf(context, state))
            .setContentTitle(title)
            .setContentText(hidden)
            .setSubText(where.takeIf { it.isNotBlank() })
            .setContentIntent(tap)
            .addAction(0, context.getString(R.string.notify_open), tap)
            .build()
        b.setVisibility(NotificationCompat.VISIBILITY_PRIVATE).setPublicVersion(public)
    }
}

/** Allow/Deny from a notification: hands the decision to WorkManager (spec 05, 4.8). */
class DecideReceiver : BroadcastReceiver() {
    companion object {
        private const val ACTION = "no.nyta.gjetrlive.DECIDE"
        const val ADDR = "addr"
        const val REQUEST = "request"
        const val DECISION = "decision"

        fun intent(context: Context, addr: String, requestId: String, decision: Decision): Intent =
            Intent(context, DecideReceiver::class.java).setAction(ACTION)
                .putExtra(ADDR, addr).putExtra(REQUEST, requestId).putExtra(DECISION, decision.name)
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ACTION) return
        val addr = intent.getStringExtra(ADDR) ?: return
        val request = intent.getStringExtra(REQUEST) ?: return
        val decision = intent.getStringExtra(DECISION) ?: return
        val work = OneTimeWorkRequestBuilder<DecideWorker>()
            .setInputData(workDataOf(ADDR to addr, REQUEST to request, DECISION to decision))
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork("decide:$addr:$request", ExistingWorkPolicy.KEEP, work)
    }
}

/** Sends `term.decide` over the app's link and updates the notification with the outcome. */
class DecideWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val addr = inputData.getString(DecideReceiver.ADDR) ?: return Result.failure()
        val request = inputData.getString(DecideReceiver.REQUEST) ?: return Result.failure()
        val decision = inputData.getString(DecideReceiver.DECISION)?.let { d -> Decision.entries.firstOrNull { it.name == d } } ?: return Result.failure()
        val context = applicationContext
        // In a process started for this tap the graph is built here, and its client a moment after: wait for it.
        val client = withTimeoutOrNull(5_000) { context.graph.client.filterNotNull().first() } ?: return Result.failure()
        val lock = context.graph.settings.notify.value.lock
        val up = withTimeoutOrNull(10_000) { client.state.first { it.link == LinkState.UP } }
        // The agent, to redraw its notification with the outcome: in a process started for this tap, from the
        // first alert set once it is in (read before deciding, as the request leaves the set after).
        val term = context.graph.alerter.termOf(addr)
            ?: if (up != null) withTimeoutOrNull(3_000) { context.graph.alerter.summary.first { it != null } }.let { context.graph.alerter.termOf(addr) } else null
        fun show(said: String) {
            val t = term ?: return
            // The same notification with what happened, Open only, and without sounding again.
            val note = NoteTexts.agent(t, AlertSetRules.kindOf(t), emptyList(), answerFromNotification = false, at = System.currentTimeMillis())
            AgentNotifications.show(context, note.copy(text = said), lock, silent = true)
        }
        if (up == null) {
            show(context.getString(R.string.notify_not_sent, context.getString(R.string.link_down, "")))
            return Result.failure()
        }
        val result = try {
            val answer = client.decide(addr, request, decision)
            (answer as? HostMessage.SessionAnswered)?.let { AnswerResult.of(it) } ?: AnswerResult.Sent(null)
        } catch (e: RequestException) {
            AnswerResult.of(e)
        }
        show(
            when (result) {
                is AnswerResult.Sent -> context.getString(
                    R.string.okt_sent_answer,
                    result.what ?: context.getString(if (decision == Decision.APPROVE) R.string.notify_approve else R.string.notify_deny),
                )
                AnswerResult.Gone -> context.getString(R.string.okt_request_gone)
                is AnswerResult.Failed -> context.getString(R.string.notify_not_sent, result.why ?: context.getString(R.string.okt_answer_failed))
            },
        )
        return Result.success()
    }
}
