// Turns the host's workspace into agent notifications while the client lives (design 07 §3c, F3b): the rules
// say what happened (notify/AlertRules), the gate says whether it is sent (notify/AlertGate), and
// AgentNotifications draws it. Runs in PhoneGraph for each client, so it works in both interfaces and, with
// the background connection on, while the app is closed.
package no.nyta.gjetrlive.phone

import android.app.Application
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import java.time.LocalTime
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.WorkspaceView
import no.nyta.gjetrlive.phone.notify.Alert
import no.nyta.gjetrlive.phone.notify.AlertGate
import no.nyta.gjetrlive.phone.notify.AlertRules
import no.nyta.gjetrlive.phone.notify.DoneDigest
import no.nyta.gjetrlive.phone.notify.GateInput
import no.nyta.gjetrlive.phone.notify.NoteTexts

class AgentAlerter(private val app: Application, private val settings: PhoneSettings, private val scope: CoroutineScope) {
    /** The agents in the done notification; emptied when it is swiped away (DoneDismissReceiver). */
    val digest = DoneDigest()

    /** Suspends while [client] lives. */
    suspend fun run(client: CallClient) {
        var before: AlertRules.Snapshot? = null
        combine(client.state, client.looking) { s, looking -> Triple(s.workspace, s.call != null, looking) }
            .distinctUntilChanged()
            .collect { (ws, inCall, looking) ->
                if (ws == null) return@collect // a reconnect: compare with what was there before the link went
                val snap = AlertRules.Snapshot(ws.terms, ws.machines)
                val gate = GateInput(
                    prefs = settings.notify.value,
                    bell = settings.ui.value.notifications,
                    muteUntil = settings.muteUntil.value,
                    now = System.currentTimeMillis(),
                    minuteOfDay = LocalTime.now().let { it.hour * 60 + it.minute },
                    inCall = inCall,
                    looking = looking,
                )
                for (a in AlertRules.changes(before, snap)) handle(client, ws, a, AlertGate.allows(a, gate))
                before = snap
            }
    }

    private fun handle(client: CallClient, ws: WorkspaceView, alert: Alert, allowed: Boolean) {
        val prefs = settings.notify.value
        val now = System.currentTimeMillis()
        when (alert) {
            is Alert.Agent -> {
                val tag = NoteTexts.agentTag(alert.term.addr)
                // Not sent: take away an older one for this agent, which no longer says what it waits for.
                if (!allowed) return AgentNotifications.cancel(app, tag)
                AgentNotifications.show(app, NoteTexts.agent(alert.term, alert.kind, ws.spaces, prefs.actions, now), prefs.lock)
            }
            is Alert.Done -> {
                if (!allowed) return
                scope.launch {
                    // The answer's first line, read through the native view when the agent has one (one turn).
                    val line = if (alert.term.session != null) runCatching { AgentNotifications.answerLine(client.sessions.peek(alert.term.addr)) }.getOrNull() else null
                    digest.add(NoteTexts.doneEntry(alert.term, ws.spaces, line, now))
                    AgentNotifications.showDone(app, NoteTexts.done(digest.entries), settings.notify.value.lock)
                }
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
