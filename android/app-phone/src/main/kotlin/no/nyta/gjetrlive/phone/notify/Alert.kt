// What an agent or machine notification is. The set of them comes from the host's alert set (AlertSetRules);
// AlertGate says whether one is sent, NoteTexts what it says.
package no.nyta.gjetrlive.phone.notify

import no.nyta.gjetrlive.core.Machine
import no.nyta.gjetrlive.core.MachineState
import no.nyta.gjetrlive.core.RequestKind
import no.nyta.gjetrlive.core.Term
import no.nyta.gjetrlive.core.TermAttention

/** The kinds the settings name and Android lists as channels. */
enum class AlertKind { PERMISSION, QUESTION, ERROR, DONE, MACHINE }

sealed interface Alert {
    /** A blocked agent: permission, question or error. [redraw]: an alert shown before that changed; drawn again silently, only if its notification is still there. */
    data class Agent(val term: Term, val kind: AlertKind, val redraw: Boolean = false) : Alert

    data class Done(val term: Term) : Alert

    data class MachineDown(val machine: Machine) : Alert

    /** Take [addr]'s permission, question or error notification away. */
    data class Clear(val addr: String) : Alert

    /** Take [addr] out of the done notification. */
    data class ClearDone(val addr: String) : Alert

    data class MachineBack(val name: String) : Alert
}
