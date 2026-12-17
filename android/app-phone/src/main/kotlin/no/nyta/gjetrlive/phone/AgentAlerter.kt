// Agent notifications from the host's alert set (protocol 3, design 11 section 6) while the client lives
// (design 07 §3c, F3b): the rules say what changed (notify/AlertSetRules), the gate says whether it is sent
// (notify/AlertGate), and AgentNotifications draws it. Runs in PhoneGraph for each client, so it works in
// both interfaces and, with the background connection on, while the app is closed.
package no.nyta.gjetrlive.phone

import android.app.Application
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import java.time.LocalTime
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.core.AlertSummary
import no.nyta.gjetrlive.core.AlertsBody
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.Protocol
import no.nyta.gjetrlive.core.Protocol3
import no.nyta.gjetrlive.core.Space
import no.nyta.gjetrlive.core.Subs3
import no.nyta.gjetrlive.core.Term
import no.nyta.gjetrlive.phone.notify.Alert
import no.nyta.gjetrlive.phone.notify.AlertGate
import no.nyta.gjetrlive.phone.notify.AlertSetRules
import no.nyta.gjetrlive.phone.notify.DoneDigest
import no.nyta.gjetrlive.phone.notify.GateInput
import no.nyta.gjetrlive.phone.notify.NoteTexts

class AgentAlerter(private val app: Application, private val settings: PhoneSettings, private val scope: CoroutineScope) {
    companion object {
        private const val PREFS = "alerts3"
        private const val HANDLED = "handled"
        /** Ids kept on disk: alerts are about one request or turn each, so old ones do not come back. */
        private const val HANDLED_KEPT = 200
        /** After the host ends the subscription (an alert set not ready yet after its start, say), the wait before asking again. */
        private const val RESUBSCRIBE_MS = 5_000L
    }

    private val mutableFinished = MutableSharedFlow<Pair<String, String>>(extraBufferCapacity = 16)

    /** An agent's turn that just ended (address, name), whether or not it is notified: read aloud (design 12) follows it. */
    val finished: SharedFlow<Pair<String, String>> = mutableFinished.asSharedFlow()

    /** The agents in the done notification; emptied when it is swiped away (DoneDismissReceiver). */
    val digest = DoneDigest()

    private val mutableSummary = MutableStateFlow<AlertSummary?>(null)

    /** The last set's summary while a link is up (the status notification's counts and machines). */
    val summary: StateFlow<AlertSummary?> = mutableSummary.asStateFlow()

    /** The last alert set; it outlives each link, so what went meanwhile is taken away when it is back. */
    @Volatile private var last: AlertsBody? = null

    private val prefs by lazy { app.getSharedPreferences(PREFS, Context.MODE_PRIVATE) }
    private val handled: LinkedHashSet<String> by lazy {
        LinkedHashSet(prefs.getString(HANDLED, null)?.split('\n')?.filter { it.isNotEmpty() }.orEmpty())
    }

    /** The agent an alert of the last set is about (for the notification's own update after Allow/Deny). */
    fun termOf(addr: String): Term? = last?.alerts?.firstOrNull { it.usable && it.addr == addr && it.kind != "done" }?.let(AlertSetRules::termOf)

    /** Suspends while [client] lives. */
    suspend fun run(client: CallClient, subs: Subs3) {
        // A set, or null when the host ended the subscription: then it is asked for again after a moment.
        val events = Channel<AlertsBody?>(Channel.UNLIMITED)
        var release = follow(subs, events)
        try {
            for (set in events) {
                if (set == null) {
                    release()
                    delay(RESUBSCRIBE_MS)
                    release = follow(subs, events)
                    continue
                }
                val s = client.state.value
                val now = System.currentTimeMillis()
                val gate = GateInput(
                    prefs = settings.notify.value,
                    bell = settings.ui.value.notifications,
                    muteUntil = settings.muteUntil.value,
                    now = now,
                    minuteOfDay = LocalTime.now().let { it.hour * 60 + it.minute },
                    inCall = s.call != null,
                    looking = client.looking.value,
                )
                val step = AlertSetRules.changes(last, set, handled, now)
                last = set
                mutableSummary.value = set.summary
                // The alert says where already (machine · space), so the spaces are not needed.
                for (a in step.alerts) handle(emptyList(), a, AlertGate.allows(a, gate))
                if (step.handled.isNotEmpty()) remember(step.handled)
            }
        } finally {
            mutableSummary.value = null
            release()
        }
    }

    private fun follow(subs: Subs3, events: Channel<AlertsBody?>): () -> Unit = subs.subscribe(Protocol3.WHAT_ALERTS) { m ->
        when (m.t) {
            "sub.snap" -> runCatching { Protocol.json.decodeFromString(AlertsBody.serializer(), m.body) }.onSuccess { events.trySend(it) }
            "sub.end" -> events.trySend(null)
        }
    }

    private fun remember(ids: List<String>) {
        handled += ids
        while (handled.size > HANDLED_KEPT) handled.remove(handled.first())
        prefs.edit().putString(HANDLED, handled.joinToString("\n")).apply()
    }

    private fun handle(spaces: List<Space>, alert: Alert, allowed: Boolean) {
        val prefs = settings.notify.value
        val now = System.currentTimeMillis()
        when (alert) {
            is Alert.Agent -> {
                val tag = NoteTexts.agentTag(alert.term.addr)
                // Not sent: take away an older one for this agent, which no longer says what it waits for.
                if (alert.redraw) {
                    if (AgentNotifications.isShown(app, tag)) AgentNotifications.show(app, NoteTexts.agent(alert.term, alert.kind, spaces, prefs.actions, now), prefs.lock, silent = true)
                    return
                }
                if (!allowed) return AgentNotifications.cancel(app, tag)
                AgentNotifications.show(app, NoteTexts.agent(alert.term, alert.kind, spaces, prefs.actions, now), prefs.lock)
            }
            is Alert.Done -> {
                mutableFinished.tryEmit(alert.term.addr to no.nyta.gjetrlive.core.AgentList.displayName(alert.term))
                if (!allowed) return
                // The answer's first line comes with the done alert (`last`, as the term's status message).
                digest.add(NoteTexts.doneEntry(alert.term, spaces, null, now))
                AgentNotifications.showDone(app, NoteTexts.done(digest.entries), settings.notify.value.lock)
            }
            is Alert.MachineDown -> if (allowed) AgentNotifications.show(app, NoteTexts.machine(alert.machine, now), prefs.lock)
            is Alert.Clear -> AgentNotifications.cancel(app, NoteTexts.agentTag(alert.addr))
            is Alert.ClearDone -> if (digest.remove(alert.addr)) AgentNotifications.showDone(app, NoteTexts.done(digest.entries), prefs.lock)
            is Alert.MachineBack -> AgentNotifications.cancel(app, NoteTexts.machineTag(alert.name))
        }
    }
}

/** The done notification was swiped away: what it listed is not news any more. */
class DoneDismissReceiver : BroadcastReceiver() {
    companion object {
        const val ACTION = "no.nyta.gjetrlive.DONE_DISMISSED"
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == ACTION) context.graph.alerter.digest.clear()
    }
}
