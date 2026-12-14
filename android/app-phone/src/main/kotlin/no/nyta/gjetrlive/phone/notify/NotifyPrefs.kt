// What is sent as a notification (design 07 §3c, F3b): the gallery's Settings → Notifications page, with its
// defaults, except the background connection, which is off until a phone has confirmed it. Each value has
// the name the settings page uses for it (apps/ui settings.js), like UiPrefs; the bell itself is
// UiPrefs.notifications, and a timed mute (Mute 1 h) is PhoneSettings.muteUntil.
package no.nyta.gjetrlive.phone.notify

/** The lock screen: everything, or who needs you and not what for. */
enum class LockMode(val wire: String) { ALL("all"), HIDE("hide") }

data class NotifyPrefs(
    val permission: Boolean = true,
    val question: Boolean = true,
    val error: Boolean = true,
    val done: Boolean = true,
    val machineDown: Boolean = true,
    /** Agents started by another agent; off: their parent reports for them. */
    val workers: Boolean = false,
    /** The agent in the middle with the app in front; off: nothing for what you are looking at. */
    val onScreen: Boolean = false,
    /** Hold back during a call: CoS tells you instead. */
    val inCall: Boolean = true,
    /** Quiet hours, [QUIET_FROM] to [QUIET_TO]. */
    val quiet: Boolean = false,
    /** Permissions and questions ignore quiet hours. */
    val quietNeeds: Boolean = true,
    /** Allow and Deny from the notification (behind the unlock). */
    val actions: Boolean = true,
    val lock: LockMode = LockMode.ALL,
    /** Stay connected in the background (ConnectionService). */
    val background: Boolean = false,
) {
    companion object {
        /** Quiet hours, as minutes of the day: 23:00 to 07:00. The gallery draws them fixed. */
        const val QUIET_FROM = 23 * 60
        const val QUIET_TO = 7 * 60

        val NAMES = setOf(
            "permission", "question", "error", "done", "machineDown", "workers", "onScreen", "inCall", "quiet", "quietNeeds",
            "actions", "lock", "background",
        )

        /** Whether [minuteOfDay] (0 until 1440) is inside quiet hours. */
        fun quietAt(minuteOfDay: Int): Boolean = minuteOfDay >= QUIET_FROM || minuteOfDay < QUIET_TO
    }

    /** These prefs with [name] set to [value] (the page's spelling), or null for a name or value that is not one. */
    fun with(name: String, value: String): NotifyPrefs? {
        if (name == "lock") return LockMode.entries.firstOrNull { it.wire == value }?.let { copy(lock = it) }
        val on = value.toBooleanStrictOrNull() ?: return null
        return when (name) {
            "permission" -> copy(permission = on)
            "question" -> copy(question = on)
            "error" -> copy(error = on)
            "done" -> copy(done = on)
            "machineDown" -> copy(machineDown = on)
            "workers" -> copy(workers = on)
            "onScreen" -> copy(onScreen = on)
            "inCall" -> copy(inCall = on)
            "quiet" -> copy(quiet = on)
            "quietNeeds" -> copy(quietNeeds = on)
            "actions" -> copy(actions = on)
            "background" -> copy(background = on)
            else -> null
        }
    }

    /** Each value by its page name, as [with] reads it back. */
    fun wires(): Map<String, String> = mapOf(
        "permission" to permission.toString(),
        "question" to question.toString(),
        "error" to error.toString(),
        "done" to done.toString(),
        "machineDown" to machineDown.toString(),
        "workers" to workers.toString(),
        "onScreen" to onScreen.toString(),
        "inCall" to inCall.toString(),
        "quiet" to quiet.toString(),
        "quietNeeds" to quietNeeds.toString(),
        "actions" to actions.toString(),
        "lock" to lock.wire,
        "background" to background.toString(),
    )
}
