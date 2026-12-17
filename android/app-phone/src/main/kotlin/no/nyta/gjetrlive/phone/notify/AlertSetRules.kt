// Agent notifications from protocol 3's alert set (design 11, section 6), pure so it is tested on the JVM.
// The host says what is true now, each alert with an id made from what it is about; the phone notifies on
// ids it has not handled before and takes notifications away for ids that went. AlertGate still says
// whether one is sent, and NoteTexts draws it, so an alert becomes the Alert those take.
//
// - Handled, not shown: an id the gate held back (quiet hours, looking at it) is not sent later when the
//   gate lifts, as v1's rules did not either. The handled ids are kept on disk, so a new link or a new
//   process does not notify again what was handled.
// - An alert that changes under its id (a permission that becomes decidable, a new summary) is drawn again,
//   silently, if its notification is still there.
// - A done alert leaves the set after DONE_KEEP_MS by itself. That does not take the agent out of the done
//   notification: only leaving it sooner (seen, or a new turn) does.
package no.nyta.gjetrlive.phone.notify

import java.time.Instant
import no.nyta.gjetrlive.core.Alert3
import no.nyta.gjetrlive.core.AlertsBody
import no.nyta.gjetrlive.core.Machine
import no.nyta.gjetrlive.core.MachineState
import no.nyta.gjetrlive.core.RequestKind
import no.nyta.gjetrlive.core.Term
import no.nyta.gjetrlive.core.TermAttention
import no.nyta.gjetrlive.core.TermRequest
import no.nyta.gjetrlive.core.TermStatus

object AlertSetRules {
    /** As the host's `DONE_KEEP_MS` (apps/host/src/v3/alerts.ts). */
    const val DONE_KEEP_MS = 10 * 60_000L

    /** Less than this before DONE_KEEP_MS, a done alert that went was left (not aged out). */
    private const val AGE_MARGIN_MS = 60_000L

    /** What to do, and the ids handled now for the first time. */
    data class Step(val alerts: List<Alert>, val handled: List<String>)

    private val AGENT_KINDS = setOf("permission", "question", "error")

    fun changes(before: AlertsBody?, after: AlertsBody, handled: Set<String>, now: Long): Step {
        val out = mutableListOf<Alert>()
        val newly = mutableListOf<String>()
        val was = before?.alerts.orEmpty().filter { it.usable }
        val now3 = after.alerts.filter { it.usable }
        val ids = now3.mapTo(HashSet()) { it.id }
        val agentsNow = now3.filter { it.kind in AGENT_KINDS }.mapTo(HashSet()) { it.addr }
        val doneNow = now3.filter { it.kind == "done" }.mapTo(HashSet()) { it.addr }
        for (a in was) {
            if (a.id in ids) continue
            when (a.kind) {
                in AGENT_KINDS -> if (a.addr !in agentsNow) out += Alert.Clear(a.addr!!)
                "done" -> if (a.addr !in doneNow && !agedOut(a, now)) out += Alert.ClearDone(a.addr!!)
                "machine-down" -> out += Alert.MachineBack(a.machine!!)
            }
        }
        val prev = was.associateBy { it.id }
        for (a in now3) {
            if (a.id !in handled) {
                out += alertOf(a)
                newly += a.id
            } else if (a.kind in AGENT_KINDS && prev[a.id]?.let { termOf(it).copy(statusAt = null) != termOf(a).copy(statusAt = null) } == true) {
                out += (alertOf(a) as Alert.Agent).copy(redraw = true)
            }
        }
        return Step(out, newly)
    }

    /** The kind of a waiting agent's notification, from its request and status. */
    fun kindOf(t: Term): AlertKind = when {
        t.status?.state == "error" -> AlertKind.ERROR
        t.request?.kind == RequestKind.QUESTION -> AlertKind.QUESTION
        else -> AlertKind.PERMISSION
    }

    fun agedOut(a: Alert3, now: Long): Boolean {
        val at = runCatching { Instant.parse(a.at).toEpochMilli() }.getOrNull() ?: return true
        return now - at >= DONE_KEEP_MS - AGE_MARGIN_MS
    }

    fun alertOf(a: Alert3): Alert = when (a.kind) {
        "permission" -> Alert.Agent(termOf(a), AlertKind.PERMISSION)
        "question" -> Alert.Agent(termOf(a), AlertKind.QUESTION)
        "error" -> Alert.Agent(termOf(a), AlertKind.ERROR)
        "done" -> Alert.Done(termOf(a))
        else -> Alert.MachineDown(Machine(a.machine!!, MachineState.UNREACHABLE, a.why))
    }

    /**
     * The agent an alert is about, as NoteTexts and AlertGate read one: its name, where, machine, line and
     * parent; the request for a permission or question; hc's error message; a done answer's line as the
     * status message (NoteTexts.doneEntry falls back to it).
     */
    fun termOf(a: Alert3): Term = Term(
        addr = a.addr!!,
        machine = a.machine.orEmpty(),
        name = a.name,
        agent = a.agent,
        isAgent = true,
        cwd = "",
        where = a.where,
        parent = a.parent,
        status = when (a.kind) {
            "error" -> TermStatus("error", msg = a.message)
            "done" -> TermStatus("done", msg = a.last)
            else -> TermStatus("blocked")
        },
        attention = if (a.kind == "done") TermAttention.DONE else TermAttention.BLOCKED,
        turn = a.turnId?.toIntOrNull()?.coerceAtLeast(0) ?: 0,
        pinned = false,
        statusAt = a.at.takeIf { it.isNotEmpty() },
        lineId = a.lineId,
        request = a.request?.let { r -> TermRequest(r.id, kindOf(r.kind), r.summary.orEmpty(), r.decidable) },
    )

    private fun kindOf(kind: String): RequestKind = when (kind) {
        "question" -> RequestKind.QUESTION
        "permission" -> RequestKind.PERMISSION
        "plan" -> RequestKind.PLAN
        "trust" -> RequestKind.TRUST
        "codex-command" -> RequestKind.CODEX_COMMAND
        else -> RequestKind.OTHER
    }
}
