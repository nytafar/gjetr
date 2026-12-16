// Usage in the permanent notification (design 10; the gallery's "permanent notification" in usage.js). Folded, the
// row under the system's head is each account in use as its tightest window (label, window, figure and a bar),
// the tightest first; opened, an account per line with 5h and 7d. Pure, so it is tested on the JVM; ConnectionService
// draws it.
package no.nyta.gjetrlive.phone.notify

import android.content.Context
import no.nyta.gjetrlive.core.AccountView
import no.nyta.gjetrlive.core.AccountViewState
import no.nyta.gjetrlive.core.UsageAge
import no.nyta.gjetrlive.core.UsageView

/** When the notification shows usage: never, whenever it shows, or only while a window is at 75 % or more. */
enum class UsageNoteChoice {
    OFF, ALWAYS, NEAR;

    companion object {
        val DEFAULT = ALWAYS
    }
}

/**
 * The choice as the user made it. The app's preferences do not hold it yet (Settings → Usage will), so this is
 * the default until they do: the one place to read it from.
 */
@Suppress("UNUSED_PARAMETER")
fun usageNoteChoice(context: Context): UsageNoteChoice = UsageNoteChoice.DEFAULT

/** What the notification draws. [old]: no link, or a picture over two hours old; drawn in the faint ink. */
data class NoteUsage(
    /** The accounts in use, tightest first, at most [FOLDED]. */
    val folded: List<AccountView>,
    /** The accounts in use in the host's order, at most [OPENED]. */
    val opened: List<AccountView>,
    val old: Boolean,
    val readAt: String?,
)

object NoteUsageModel {
    const val FOLDED = 3
    const val OPENED = 5

    /** Tightest first: an account at its limit, then by the window closest to it (the gallery's `rank`). */
    private fun rank(a: AccountView): Int =
        (if (a.state == AccountViewState.BLOCKED) 1000 else 0) + (if (a.state == AccountViewState.RELOGIN) -1 else (a.tight?.percent ?: -1))

    /** Null when nothing is to be said: [choice] is off, nothing is in use, or (near) every window is under 75 %. */
    fun of(view: UsageView, choice: UsageNoteChoice, linkUp: Boolean): NoteUsage? {
        if (choice == UsageNoteChoice.OFF) return null
        val inUse = view.accounts.filter { it.inUse }
        if (inUse.isEmpty()) return null
        if (choice == UsageNoteChoice.NEAR && inUse.none { a -> a.level.hot || a.windows.any { it.level.hot } }) return null
        return NoteUsage(
            folded = inUse.sortedByDescending(::rank).take(FOLDED),
            opened = inUse.take(OPENED),
            old = !linkUp || view.age == UsageAge.OLD,
            readAt = view.readAt,
        )
    }
}
