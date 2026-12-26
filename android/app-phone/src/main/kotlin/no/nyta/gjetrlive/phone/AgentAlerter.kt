// Agent notifications from the host's alert set (protocol 3, design 11 section 6) while the client lives
// (design 07 §3c, F3b): notify/AlertNotes decides what each set changes, and AgentNotifications draws it.
// Runs in PhoneGraph for each client, so it works in both interfaces and, with the background connection on,
// while the app is closed.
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
import no.nyta.gjetrlive.core.Alert3
import no.nyta.gjetrlive.core.AlertSummary
import no.nyta.gjetrlive.core.AlertsBody
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.Protocol
import no.nyta.gjetrlive.core.Protocol3
import no.nyta.gjetrlive.core.Subs3
import no.nyta.gjetrlive.phone.notify.AlertNotes
import no.nyta.gjetrlive.phone.notify.DoneNote
import no.nyta.gjetrlive.phone.notify.GateInput
import no.nyta.gjetrlive.phone.notify.Note
import no.nyta.gjetrlive.phone.notify.Shade

class AgentAlerter(private val app: Application, private val settings: PhoneSettings, private val scope: CoroutineScope) {
    companion object {
        private const val PREFS = "alerts3"
        private const val HANDLED = "handled"
        /** After the host ends the subscription (an alert set not ready yet after its start, say), the wait before asking again. */
        private const val RESUBSCRIBE_MS = 5_000L
    }

    private val mutableFinished = MutableSharedFlow<Pair<String, String>>(extraBufferCapacity = 16)

    /** An agent's turn that just ended (address, name), whether or not it is notified: read aloud (design 12) follows it. */
    val finished: SharedFlow<Pair<String, String>> = mutableFinished.asSharedFlow()

    private val mutableSummary = MutableStateFlow<AlertSummary?>(null)

    /** The last set's summary while a link is up (the status notification's counts and machines). */
    val summary: StateFlow<AlertSummary?> = mutableSummary.asStateFlow()

    private val prefs by lazy { app.getSharedPreferences(PREFS, Context.MODE_PRIVATE) }

    private val notes = AlertNotes(
        shade = object : Shade {
            private val lock get() = settings.notify.value.lock
            override fun isShown(tag: String) = AgentNotifications.isShown(app, tag)
            override fun show(note: Note, silent: Boolean) = AgentNotifications.show(app, note, lock, silent)
            override fun cancel(tag: String) = AgentNotifications.cancel(app, tag)
            override fun showDone(done: DoneNote?) = AgentNotifications.showDone(app, done, lock)
        },
        clock = System::currentTimeMillis,
        loadHandled = { prefs.getString(HANDLED, null)?.split('\n')?.filter { it.isNotEmpty() }.orEmpty() },
        saveHandled = { prefs.edit().putString(HANDLED, it.joinToString("\n")).apply() },
        finished = { addr, name -> mutableFinished.tryEmit(addr to name) },
    )

    /** The done notification was swiped away (DoneDismissReceiver). */
    fun doneDismissed() = notes.doneDismissed()

    /** What [addr] waits for in the last set, and its notification with what came of answering it (DecideWorker). */
    fun waiting(addr: String): Alert3? = notes.waiting(addr)
    fun answered(alert: Alert3, said: String) = notes.answered(alert, said)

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
                val gate = GateInput(
                    prefs = settings.notify.value,
                    bell = settings.ui.value.notifications,
                    muteUntil = settings.muteUntil.value,
                    now = System.currentTimeMillis(),
                    minuteOfDay = LocalTime.now().let { it.hour * 60 + it.minute },
                    inCall = s.call != null,
                    looking = client.looking.value,
                )
                notes.next(set, gate)
                // After the set is taken in: DecideWorker waits for this to ask what an agent waits for.
                mutableSummary.value = set.summary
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
}

/** The done notification was swiped away: what it listed is not news any more. */
class DoneDismissReceiver : BroadcastReceiver() {
    companion object {
        const val ACTION = "no.nyta.gjetrlive.DONE_DISMISSED"
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == ACTION) context.graph.alerter.doneDismissed()
    }
}
