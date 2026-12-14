// When an agent's notification shows, changes or goes (design 07 §3c, F3b; before that spec 04 ch. 3 and spec
// 05 4.8), pure so it is tested on the JVM. Rules say what happened; AlertGate says whether it is sent.
//
// - A permission, a question or an error notifies when the agent becomes blocked, when the request changes
//   (another id, or decidable now), or when a block turns into an error or back. Leaving blocked takes it away.
// - Done notifies after a turn (working or blocked → done), not after «Mark unread» (idle → done). Leaving
//   done (seen, or a new turn) takes the agent out of the done notification.
// - A machine notifies when it becomes unreachable, and its notification goes when it is back.
// - The first workspace is the baseline, not news. After a reconnect the rules compare with the workspace
//   before the link went, so what happened meanwhile arrives when it is back.
package no.nyta.gjetrlive.phone.notify

import no.nyta.gjetrlive.core.Machine
import no.nyta.gjetrlive.core.MachineState
import no.nyta.gjetrlive.core.RequestKind
import no.nyta.gjetrlive.core.Term
import no.nyta.gjetrlive.core.TermAttention

/** The kinds the settings name and Android lists as channels. */
enum class AlertKind { PERMISSION, QUESTION, ERROR, DONE, MACHINE }

sealed interface Alert {
    /** A blocked agent: permission, question or error. */
    data class Agent(val term: Term, val kind: AlertKind) : Alert

    data class Done(val term: Term) : Alert

    data class MachineDown(val machine: Machine) : Alert

    /** Take [addr]'s permission, question or error notification away. */
    data class Clear(val addr: String) : Alert

    /** Take [addr] out of the done notification. */
    data class ClearDone(val addr: String) : Alert

    data class MachineBack(val name: String) : Alert
}

object AlertRules {
    /** What a blocked agent's notification is: an error the agent reported, a question, or a permission. */
    fun kindOf(t: Term): AlertKind = when {
        t.status?.state == "error" -> AlertKind.ERROR
        t.request?.kind == RequestKind.QUESTION -> AlertKind.QUESTION
        else -> AlertKind.PERMISSION
    }

    /** What changed from [before] to [after] (agents and machines); null [before] is the baseline. */
    fun changes(before: Snapshot?, after: Snapshot): List<Alert> {
        if (before == null) return emptyList()
        val out = mutableListOf<Alert>()
        val old = before.terms.associateBy { it.addr }
        for (t in after.terms) {
            if (!t.isAgent) continue
            val prev = old[t.addr]
            val was = prev?.attention
            when (t.attention) {
                TermAttention.BLOCKED -> {
                    val changed = prev != null && was == TermAttention.BLOCKED && (
                        prev.request?.id != t.request?.id ||
                            prev.request?.decidable != t.request?.decidable ||
                            kindOf(prev) != kindOf(t)
                        )
                    if (was != TermAttention.BLOCKED || changed) out += Alert.Agent(t, kindOf(t))
                    if (was == TermAttention.DONE) out += Alert.ClearDone(t.addr)
                }
                TermAttention.DONE -> {
                    if (was == TermAttention.BLOCKED) out += Alert.Clear(t.addr)
                    if (was == TermAttention.WORKING || was == TermAttention.BLOCKED) out += Alert.Done(t)
                }
                else -> {
                    if (was == TermAttention.BLOCKED) out += Alert.Clear(t.addr)
                    if (was == TermAttention.DONE) out += Alert.ClearDone(t.addr)
                }
            }
        }
        val now = after.terms.mapTo(HashSet()) { it.addr }
        for (t in before.terms) {
            if (t.addr in now) continue
            if (t.attention == TermAttention.BLOCKED) out += Alert.Clear(t.addr)
            if (t.attention == TermAttention.DONE) out += Alert.ClearDone(t.addr)
        }
        val machines = before.machines.associateBy { it.name }
        for (m in after.machines) {
            val was = machines[m.name]?.state ?: continue
            if (m.state == MachineState.UNREACHABLE && was != MachineState.UNREACHABLE) out += Alert.MachineDown(m)
            if (m.state != MachineState.UNREACHABLE && was == MachineState.UNREACHABLE) out += Alert.MachineBack(m.name)
        }
        return out
    }

    /** The part of the workspace the rules compare. */
    data class Snapshot(val terms: List<Term>, val machines: List<Machine>)
}
