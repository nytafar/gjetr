// Agent notifications (spec 04, ch. 3 «Varsler» and §6; spec 05, 4.8 and 11.7). Two channels, «Venter på
// deg» (high) and «Ferdig» (low), one notification per terminal address (tag) that the next replaces.
// Actions: Åpne and Ring; with «Krev trykk for godkjenning» on and a decidable request also Godkjenn and
// Avslå, which go to DecideReceiver → DecideWorker → `term.decide` over the link. «Ferdig» shows the
// answer's first line with private visibility: the lock screen shows only the agent and «Ferdig».
// Notifications come only while the link is up (no push when the app is killed, 04 §11).
package no.nyta.gjetrlive.phone

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull
import no.nyta.gjetrlive.core.AgentList
import no.nyta.gjetrlive.core.Decision
import no.nyta.gjetrlive.core.HostMessage
import no.nyta.gjetrlive.core.Item
import no.nyta.gjetrlive.core.LinkState
import no.nyta.gjetrlive.core.RequestException
import no.nyta.gjetrlive.core.SessionView
import no.nyta.gjetrlive.core.Term
import no.nyta.gjetrlive.core.TextPhase
import no.nyta.gjetrlive.phone.session.AnswerResult
import no.nyta.gjetrlive.phone.session.Words

object AgentNotifications {
    const val WAITING_CHANNEL = "gjetr_agent_waiting"
    const val DONE_CHANNEL = "gjetr_agent_done"
    private const val ID = 10

    fun ensureChannels(context: Context) {
        val nm = context.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(WAITING_CHANNEL, context.getString(R.string.channel_waiting), NotificationManager.IMPORTANCE_HIGH))
        nm.createNotificationChannel(NotificationChannel(DONE_CHANNEL, context.getString(R.string.channel_done), NotificationManager.IMPORTANCE_LOW))
    }

    private fun allowed(context: Context) = Build.VERSION.SDK_INT < 33 ||
        ContextCompat.checkSelfPermission(context, android.Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    private fun show(context: Context, addr: String, n: android.app.Notification) {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        NotificationManagerCompat.from(context).notify(tag(addr), ID, n)
    }

    private fun tag(addr: String) = "agent:$addr"

    private fun open(context: Context, term: Term): PendingIntent = PendingIntent.getActivity(
        context, ("open:" + term.addr).hashCode(), MainActivity.openTerm(context, term.addr, term.lineId),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun ring(context: Context, term: Term): PendingIntent? = term.lineId?.let { line ->
        PendingIntent.getActivity(
            context, ("ring:" + term.addr).hashCode(), MainActivity.dialLine(context, line),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    private fun decide(context: Context, term: Term, requestId: String, decision: Decision): PendingIntent = PendingIntent.getBroadcast(
        context, ("decide:" + term.addr + decision.name).hashCode(),
        DecideReceiver.intent(context, term.addr, requestId, decision),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun base(context: Context, channel: String, term: Term) = NotificationCompat.Builder(context, channel)
        .setSmallIcon(no.nyta.gjetrlive.call.R.drawable.gjetr_ic_call)
        .setContentTitle(AgentList.displayName(term))
        .setContentIntent(open(context, term))
        .setAutoCancel(true)
        .also { b -> ring(context, term)?.let { b.addAction(0, context.getString(R.string.call), it) } }

    /** «Venter på deg»: the request in short (or hc's msg); Godkjenn/Avslå when [decideButtons]. */
    fun waiting(context: Context, term: Term, decideButtons: Boolean, note: String? = null) {
        if (!allowed(context)) return
        val what = term.request?.summary ?: term.status?.msg
        val text = listOfNotNull(note, what).joinToString(" · ").ifBlank { context.getString(R.string.activity_waiting) }
        val b = base(context, WAITING_CHANNEL, term)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setSubText(context.getString(R.string.activity_waiting))
        val request = term.request
        if (decideButtons && request != null && note == null) {
            b.addAction(0, context.getString(R.string.notify_approve), decide(context, term, request.id, Decision.APPROVE))
            b.addAction(0, context.getString(R.string.notify_deny), decide(context, term, request.id, Decision.DENY))
        }
        show(context, term.addr, b.build())
    }

    /** «Ferdig» with the answer's first line; the lock screen shows only the agent and «Ferdig». */
    fun done(context: Context, term: Term, firstLine: String?) {
        if (!allowed(context)) return
        val done = context.getString(R.string.attention_done)
        val public = NotificationCompat.Builder(context, DONE_CHANNEL)
            .setSmallIcon(no.nyta.gjetrlive.call.R.drawable.gjetr_ic_call)
            .setContentTitle(AgentList.displayName(term))
            .setContentText(done)
            .build()
        val b = base(context, DONE_CHANNEL, term)
            .setContentText(firstLine?.takeIf { it.isNotBlank() } ?: done)
            .setSubText(done)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(public)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
        show(context, term.addr, b.build())
    }

    fun clear(context: Context, addr: String) = NotificationManagerCompat.from(context).cancel(tag(addr), ID)

    /** The first line of the last answer in [view]: Codex's `final` text, or Claude's last text. */
    fun answerLine(view: SessionView?): String? {
        val turn = view?.turns?.lastOrNull() ?: return null
        val texts = turn.items.filterIsInstance<Item.Text>()
        val answer = texts.lastOrNull { it.phase == TextPhase.FINAL } ?: texts.lastOrNull() ?: return null
        return Words.firstLine(Words.plain(answer.md)).takeIf { it.isNotBlank() }
    }
}

/** Godkjenn/Avslå from a notification: hands the decision to WorkManager (spec 05, 4.8). */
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
        val client = context.graph.client.value ?: return Result.failure()
        val term = client.state.value.workspace?.term(addr)
        val up = withTimeoutOrNull(10_000) { client.state.first { it.link == LinkState.UP } }
        fun show(note: String) {
            term?.let { AgentNotifications.waiting(context, it, decideButtons = false, note = note) }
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
