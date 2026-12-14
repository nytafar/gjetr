// Whether an alert is sent (design 07 §3c, F3b): the bell, a timed mute, what the settings send, which agents,
// and what is held back. What takes a notification away always passes. Held back is dropped, not kept for
// later: the agents panel and the permanent notification still show what waits.
package no.nyta.gjetrlive.phone.notify

/** What the gate looks at besides the alert. [minuteOfDay] is the local time (0 until 1440). */
data class GateInput(
    val prefs: NotifyPrefs,
    val bell: Boolean,
    val muteUntil: Long?,
    val now: Long,
    val minuteOfDay: Int,
    val inCall: Boolean,
    /** The terminal in the middle with the app in front and the screen on. */
    val looking: String?,
)

object AlertGate {
    /** Whether notifications are off now: the bell, or a mute that has not run out. */
    fun silenced(bell: Boolean, muteUntil: Long?, now: Long): Boolean = !bell || (muteUntil != null && muteUntil > now)

    fun allows(alert: Alert, g: GateInput): Boolean {
        val kind = when (alert) {
            is Alert.Clear, is Alert.ClearDone, is Alert.MachineBack -> return true
            is Alert.Agent -> alert.kind
            is Alert.Done -> AlertKind.DONE
            is Alert.MachineDown -> AlertKind.MACHINE
        }
        if (silenced(g.bell, g.muteUntil, g.now)) return false
        val p = g.prefs
        val sent = when (kind) {
            AlertKind.PERMISSION -> p.permission
            AlertKind.QUESTION -> p.question
            AlertKind.ERROR -> p.error
            AlertKind.DONE -> p.done
            AlertKind.MACHINE -> p.machineDown
        }
        if (!sent) return false
        val term = (alert as? Alert.Agent)?.term ?: (alert as? Alert.Done)?.term
        if (term != null) {
            if (term.parent != null && !p.workers) return false
            if (term.addr == g.looking && !p.onScreen) return false
        }
        if (g.inCall && p.inCall) return false
        if (p.quiet && NotifyPrefs.quietAt(g.minuteOfDay)) {
            val needs = kind == AlertKind.PERMISSION || kind == AlertKind.QUESTION
            if (!(needs && p.quietNeeds)) return false
        }
        return true
    }
}
