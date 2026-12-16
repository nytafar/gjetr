// Made-up pictures of usage, the gallery's (usageKit.js): live at 14:02, the same afternoon in trouble, and an old
// picture with no link. The picker's preview draws the live one; the tests and the offscreen renders draw all three.
package no.nyta.gjetrlive.widget

import no.nyta.gjetrlive.core.AccountView
import no.nyta.gjetrlive.core.AccountViewState
import no.nyta.gjetrlive.core.CreditsView
import no.nyta.gjetrlive.core.NoteKind
import no.nyta.gjetrlive.core.PaceView
import no.nyta.gjetrlive.core.UsageAge
import no.nyta.gjetrlive.core.UsageLevel
import no.nyta.gjetrlive.core.UsageNote
import no.nyta.gjetrlive.core.UsageView
import no.nyta.gjetrlive.core.WindowView

object UsageSamples {
    private fun level(p: Int?) = when {
        p == null -> UsageLevel.UNKNOWN
        p >= 100 -> UsageLevel.FULL
        p >= 90 -> UsageLevel.CRITICAL
        p >= 75 -> UsageLevel.WARN
        else -> UsageLevel.OK
    }

    private fun win(code: String, percent: Int?, reset: String?, short: String? = reset, at: Double? = null, rolled: String? = null, stale: Boolean = false) = WindowView(
        id = code, code = code, scoped = code != "5h" && code != "7d", percent = percent, level = level(percent),
        reset = reset, resetShort = short, rolled = rolled, stale = stale,
        pace = if (percent != null && at != null) PaceView(at, percent > at * 100 + 10) else null,
    )

    private fun acc(
        id: String, provider: String, label: String, plan: String, running: Int, isDefault: Boolean, windows: List<WindowView>,
        state: AccountViewState = AccountViewState.OK, usableAt: String? = null, credits: String? = null, extra: List<UsageNote> = emptyList(),
    ): AccountView {
        val blocked = state == AccountViewState.BLOCKED
        val notes = buildList {
            if (blocked) add(UsageNote(NoteKind.STATE, UsageLevel.FULL, 1, text = "At the limit · usable $usableAt"))
            if (state == AccountViewState.RELOGIN) add(UsageNote(NoteKind.STATE, UsageLevel.WARN, 1, text = "Needs login on desktop"))
            for (w in windows) {
                if (w.level.hot && w.reset != null && !(blocked && w.level == UsageLevel.FULL)) {
                    add(UsageNote(if (w.scoped) NoteKind.RESET_SCOPED else NoteKind.RESET, w.level, 1, only = 1, text = "${w.code} resets ${w.reset}"))
                }
                if (w.pace?.ahead == true) add(UsageNote(NoteKind.PACE, UsageLevel.OK, 3, text = "${w.code} ahead of pace"))
            }
            if (credits != null) add(UsageNote(NoteKind.CREDITS, UsageLevel.OK, 3, text = credits))
            addAll(extra)
        }
        return AccountView(
            id = id, provider = provider, label = label, plan = plan, running = running, isDefault = isDefault,
            inUse = running > 0 || isDefault, state = state, usableAt = usableAt, blockedBy = if (blocked) "limit" else null,
            level = if (blocked) UsageLevel.FULL else windows.fold(UsageLevel.OK) { m, w -> maxOf(m, w.level) },
            tight = windows.filter { it.percent != null }.maxByOrNull { it.percent!! } ?: windows.firstOrNull(),
            windows = windows, credits = credits?.let { CreditsView(null, it.substringBefore(' '), null, null) }, failing = null, notes = notes,
        )
    }

    private fun live(old: Boolean = false): List<AccountView> = listOf(
        acc("a1", "claude", "work", "Team", 2, false, listOf(
            if (old) win("5h", null, null, rolled = "11:20") else win("5h", 91, "15:10"),
            win("7d", 48, "Fri 09:00", "Fri", at = 0.58),
        )),
        acc("a2", "claude", "private", "Max 5x", 3, true, listOf(
            if (old) win("5h", null, null, rolled = "12:40") else win("5h", 62, "17:30"),
            win("7d", 71, "Thu 21:00", "Thu", at = 0.44),
            win("Fable", 10, "Thu 21:00", "Thu"),
        )),
        acc("a3", "claude", "spare", "Pro", 0, false, listOf(win("5h", 100, "16:40"), win("7d", 34, "Sun 12:00", "Sun", at = 0.7)), AccountViewState.BLOCKED, usableAt = "16:40"),
        acc("b1", "codex", "private", "Plus", 1, true, listOf(
            if (old) win("5h", null, null, rolled = "13:10") else win("5h", 17, "18:45"),
            win("7d", 3, "Mon 08:00", "Mon", at = 0.15),
        ), credits = "412 credits"),
        acc("b2", "codex", "work", "Team", 0, false, listOf(win("5h", null, null, rolled = "09:30"), win("7d", 22, "Wed 10:00", "Wed", at = 0.86, stale = true)), AccountViewState.RELOGIN),
    )

    private fun view(accounts: List<AccountView>, age: UsageAge = UsageAge.FRESH, readAt: String = "14:01") =
        UsageView(readAt = readAt, age = age, host = "desktop", total = accounts.size, accounts = accounts, problems = emptyList())

    /** 14:02, read 14:01: work is at 91 % of its 5h window, private is ahead of pace on the week. */
    val LIVE: UsageView = view(live())

    /** Later the same afternoon: work at its 5h limit, private past 75 % with Fable at 86 %, Codex needs a login. */
    val TROUBLE: UsageView = view(live().map { a ->
        when (a.id) {
            "a1" -> acc("a1", "claude", "work", "Team", 2, false, listOf(win("5h", 100, "15:10"), win("7d", 52, "Fri 09:00", "Fri", at = 0.58)), AccountViewState.BLOCKED, usableAt = "15:10")
            "a2" -> acc("a2", "claude", "private", "Max 5x", 3, true, listOf(win("5h", 78, "17:30"), win("7d", 74, "Thu 21:00", "Thu", at = 0.45), win("Fable", 86, "Thu 21:00", "Thu")))
            "b1" -> acc("b1", "codex", "private", "Plus", 0, true, listOf(win("5h", null, null, rolled = "13:10"), win("7d", 3, "Mon 08:00", "Mon", at = 0.15, stale = true)), AccountViewState.RELOGIN, credits = "412 credits")
            else -> a
        }
    })

    /** The picture saved at 09:14 and drawn at 14:02 with no link: every 5h window has reset since. */
    val OLD: UsageView = view(live(old = true), UsageAge.OLD, "09:14")

    val ALL = mapOf("live" to LIVE, "trouble" to TROUBLE, "old" to OLD)
}
