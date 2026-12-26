// Agent notifications from protocol 3's alert set (design 11, section 6; design 07 §3c, F3b), without Android in
// it so it is tested on the JVM. The host says what is true now, each alert with an id made from what it is
// about; the phone notifies on ids it has not handled before and takes notifications away for ids that went.
// AlertGate says whether one is sent, NoteTexts what it says, and the [Shade] draws it.
//
// - Handled, not shown: an id the gate held back (quiet hours, looking at it) is not sent later when the
//   gate lifts, as v1's rules did not either. The handled ids are kept on disk, so a new link or a new
//   process does not notify again what was handled.
// - An alert that changes under its id (a permission that becomes decidable, a new summary) is drawn again,
//   silently, if its notification is still there.
// - A new alert the gate holds back takes the agent's older notification away: that one no longer says what
//   the agent waits for.
// - A finished turn is told of ([finished]) whether or not it is notified.
// - A done alert leaves the set after DONE_KEEP_MS by itself. That does not take the agent out of the done
//   notification: only leaving it sooner (seen, or a new turn) does.
package no.nyta.gjetrlive.phone.notify

import java.time.Instant
import no.nyta.gjetrlive.core.Alert3
import no.nyta.gjetrlive.core.AlertsBody

/** The kinds the settings name and Android lists as channels. */
enum class AlertKind {
    PERMISSION, QUESTION, ERROR, DONE, MACHINE;

    /** An agent that waits for the user; its alerts share one notification. */
    val waits: Boolean get() = this == PERMISSION || this == QUESTION || this == ERROR

    companion object {
        /** Of a usable alert (Alert3.usable): the one place that reads the wire's word. */
        fun of(a: Alert3): AlertKind = when (a.kind) {
            "permission" -> PERMISSION
            "question" -> QUESTION
            "error" -> ERROR
            "done" -> DONE
            else -> MACHINE
        }
    }
}

/** Where the notifications are drawn (AgentNotifications on Android). */
interface Shade {
    fun isShown(tag: String): Boolean

    /** [silent]: an update that should not sound again. */
    fun show(note: Note, silent: Boolean)

    fun cancel(tag: String)

    /** The one notification for everything that finished, or null for none. */
    fun showDone(done: DoneNote?)
}

/**
 * [loadHandled] and [saveHandled] keep the handled ids on disk, oldest first; they are read at the first set.
 * [finished] gets the address and name of an agent whose turn ended.
 */
class AlertNotes(
    private val shade: Shade,
    private val clock: () -> Long,
    loadHandled: () -> List<String>,
    private val saveHandled: (List<String>) -> Unit,
    private val finished: (addr: String, name: String) -> Unit,
) {
    companion object {
        /** As the host's `DONE_KEEP_MS` (apps/host/src/v3/alerts.ts). */
        const val DONE_KEEP_MS = 10 * 60_000L

        /** Less than this before DONE_KEEP_MS, a done alert that went was left (not aged out). */
        private const val AGE_MARGIN_MS = 60_000L

        /** Ids kept on disk: alerts are about one request or turn each, so old ones do not come back. */
        const val HANDLED_KEPT = 200
    }

    private val handled by lazy { LinkedHashSet(loadHandled()) }

    /** The agents in the done notification. */
    private val digest = DoneDigest()

    /** The last alert set; it outlives each link, so what went meanwhile is taken away when it is back. */
    @Volatile private var last: AlertsBody? = null

    /** The host's alert set as it is now: draws what is new or changed, and takes away what went. */
    fun next(set: AlertsBody, gate: GateInput) {
        val was = last?.alerts.orEmpty().filter { it.usable }
        val now = set.alerts.filter { it.usable }
        last = set
        takeAway(was, now, gate.now)
        val before = was.associateBy { it.id }
        val new = now.filter { it.id !in handled }
        for (a in now) {
            if (a.id !in handled) notify(a, gate) else if (AlertKind.of(a).waits && a.changedFrom(before[a.id])) redraw(a, gate)
        }
        if (new.isEmpty()) return
        handled += new.map { it.id }
        while (handled.size > HANDLED_KEPT) handled.remove(handled.first())
        saveHandled(handled.toList())
    }

    /** The done notification was swiped away: what it listed is not news any more. */
    fun doneDismissed() = digest.clear()

    /** What [addr] waits for in the last set, for [answered]. */
    fun waiting(addr: String): Alert3? = last?.alerts?.firstOrNull { it.usable && it.addr == addr && AlertKind.of(it).waits }

    /** The notification of [a] once more, with what came of the answer given from it, Open only, and without sounding again. */
    fun answered(a: Alert3, said: String) = shade.show(NoteTexts.agent(a, answerFromNotification = false, at = clock()).copy(text = said), silent = true)

    private fun takeAway(was: List<Alert3>, now: List<Alert3>, at: Long) {
        val ids = now.mapTo(HashSet()) { it.id }
        val waiting = now.filter { AlertKind.of(it).waits }.mapTo(HashSet()) { it.addr }
        val done = now.filter { AlertKind.of(it) == AlertKind.DONE }.mapTo(HashSet()) { it.addr }
        for (a in was) {
            if (a.id in ids) continue
            when (AlertKind.of(a)) {
                // Another alert for the same agent replaces its notification.
                AlertKind.PERMISSION, AlertKind.QUESTION, AlertKind.ERROR -> if (a.addr !in waiting) shade.cancel(NoteTexts.agentTag(a.addr!!))
                AlertKind.DONE -> if (a.addr !in done && !agedOut(a, at) && digest.remove(a.addr!!)) shade.showDone(NoteTexts.done(digest.entries))
                AlertKind.MACHINE -> shade.cancel(NoteTexts.machineTag(a.machine!!))
            }
        }
    }

    private fun notify(a: Alert3, gate: GateInput) {
        val allowed = AlertGate.allows(a, gate)
        when (AlertKind.of(a)) {
            AlertKind.PERMISSION, AlertKind.QUESTION, AlertKind.ERROR ->
                if (allowed) shade.show(NoteTexts.agent(a, gate.prefs.actions, clock()), silent = false) else shade.cancel(NoteTexts.agentTag(a.addr!!))
            AlertKind.DONE -> {
                finished(a.addr!!, NoteTexts.name(a))
                if (!allowed) return
                digest.add(NoteTexts.doneEntry(a, clock()))
                shade.showDone(NoteTexts.done(digest.entries))
            }
            AlertKind.MACHINE -> if (allowed) shade.show(NoteTexts.machine(a, clock()), silent = false)
        }
    }

    private fun redraw(a: Alert3, gate: GateInput) {
        if (shade.isShown(NoteTexts.agentTag(a.addr!!))) shade.show(NoteTexts.agent(a, gate.prefs.actions, clock()), silent = true)
    }

    private fun agedOut(a: Alert3, now: Long): Boolean {
        val at = runCatching { Instant.parse(a.at).toEpochMilli() }.getOrNull() ?: return true
        return now - at >= DONE_KEEP_MS - AGE_MARGIN_MS
    }

    /** Whether it says something else than [before] under the same id; its time alone does not count. */
    private fun Alert3.changedFrom(before: Alert3?) = before != null && before.copy(at = "") != copy(at = "")
}

/** The agents in the done notification, newest first, one entry per agent. Swiped away on another thread than it is filled. */
private class DoneDigest {
    var entries: List<DoneEntry> = emptyList()
        private set

    @Synchronized
    fun add(e: DoneEntry) {
        entries = listOf(e) + entries.filter { it.addr != e.addr }
    }

    /** True when [addr] was in it. */
    @Synchronized
    fun remove(addr: String): Boolean {
        val before = entries.size
        entries = entries.filter { it.addr != addr }
        return entries.size != before
    }

    @Synchronized
    fun clear() {
        entries = emptyList()
    }
}
