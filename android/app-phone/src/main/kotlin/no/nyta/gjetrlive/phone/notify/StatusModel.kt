// The permanent notification of the background connection (design 07 §3c, the gallery's "The permanent one"),
// pure so it is tested on the JVM; ConnectionService draws it. One line as it normally sits (the header:
// "Connected · 4 need you", and Call CoS as a round green phone); opened, the counts, the machines and the
// actions. Its own states for a link that is down, muted, notifications off, and a call, when it becomes the
// call's notification (CallService draws that one). With usage shown (design 10, NoteUsage.kt) the folded row is
// usage and what waits is said in the header.
package no.nyta.gjetrlive.phone.notify

import no.nyta.gjetrlive.phone.UsageNoteMode
import no.nyta.gjetrlive.core.LinkState
import no.nyta.gjetrlive.core.MachineState
import no.nyta.gjetrlive.core.TermAttention
import no.nyta.gjetrlive.core.UsageView
import no.nyta.gjetrlive.core.WorkspaceView

enum class StatusState { CONNECTING, CONNECTED, LINK_DOWN, MUTED, OFF, CALL }

enum class StatusAction { MUTE_HOUR, UNMUTE, TURN_ON, DISCONNECT, RETRY }

data class StatusView(
    val state: StatusState,
    /** The header line after the app's name; the whole notification while it is one line. */
    val header: String,
    val title: String,
    val text: String,
    val actions: List<StatusAction>,
    /** The round Call CoS button. */
    val call: Boolean,
    /** Since when the link has been down (the header's time), or null. */
    val downSince: Long? = null,
    /** Usage (design 10), drawn in the folded row and under the title opened; null when there is none to show. */
    val usage: NoteUsage? = null,
)

data class StatusInput(
    val link: LinkState,
    val host: String?,
    val workspace: WorkspaceView?,
    val hasCos: Boolean,
    val onCall: Boolean,
    val bell: Boolean,
    val muteUntil: Long?,
    val now: Long,
    /** When the link was last up, or null if it has not been since the service started. */
    val lastUp: Long?,
    /** The usage shelf's view (design 10), and when the notification shows it. */
    val usage: UsageView = UsageView.EMPTY,
    val usageChoice: UsageNoteMode = UsageNoteMode.ALWAYS,
)

object StatusModel {
    const val MUTE_MS = 60 * 60 * 1000L

    /** [time] formats a wall-clock time as the phone does ("14:20"). */
    fun of(i: StatusInput, time: (Long) -> String): StatusView {
        val v = status(i, time)
        if (v.state == StatusState.CALL) return v
        val usage = NoteUsageModel.of(i.usage, i.usageChoice, linkUp = i.link == LinkState.UP) ?: return v
        // Usage takes the folded row, so what waits moves up into the head (connected says it already).
        val needs = counts(i.workspace)
        val waits = if (needs.needs > 0 && (v.state == StatusState.MUTED || v.state == StatusState.OFF)) "${v.header} · ${needs.needsText()}" else v.header
        // An old picture, or no link: when it was read.
        val header = if (usage.old && usage.readAt != null) "$waits · read ${usage.readAt}" else waits
        return v.copy(usage = usage, header = header)
    }

    private fun status(i: StatusInput, time: (Long) -> String): StatusView {
        val host = i.host?.takeIf { it.isNotBlank() } ?: "the host"
        if (i.onCall) return StatusView(StatusState.CALL, "On a call", "", "", emptyList(), call = false)
        if (i.link != LinkState.UP) {
            if (i.lastUp == null) {
                return StatusView(StatusState.CONNECTING, "Connecting…", "Connecting to $host", "", listOf(StatusAction.DISCONNECT), call = false)
            }
            return StatusView(
                StatusState.LINK_DOWN, "Reconnecting…", "No link to $host",
                "Last heard at ${time(i.lastUp)}. Trying again.",
                listOf(StatusAction.RETRY, StatusAction.DISCONNECT), call = false, downSince = i.lastUp,
            )
        }
        val c = counts(i.workspace)
        val title = c.title()
        val machines = machines(i.workspace, host)
        val muted = i.muteUntil != null && i.muteUntil > i.now
        return when {
            !i.bell -> StatusView(StatusState.OFF, "Notifications off", title, "Nothing is sent. The bell turns them on.", listOf(StatusAction.TURN_ON, StatusAction.DISCONNECT), i.hasCos)
            muted -> StatusView(StatusState.MUTED, "Muted until ${time(i.muteUntil!!)}", title, "Nothing is sent until then", listOf(StatusAction.UNMUTE, StatusAction.DISCONNECT), i.hasCos)
            else -> StatusView(
                StatusState.CONNECTED,
                if (c.needs > 0) "Connected · ${c.needsText()}" else "Connected",
                title, machines, listOf(StatusAction.MUTE_HOUR, StatusAction.DISCONNECT), i.hasCos,
            )
        }
    }

    data class Counts(val needs: Int, val done: Int, val working: Int) {
        fun needsText() = if (needs == 1) "1 needs you" else "$needs need you"

        /** "4 need you · 5 done · 6 working"; "All quiet · 6 working" when nothing waits. */
        fun title(): String {
            val rest = listOfNotNull(done.takeIf { it > 0 }?.let { "$it done" }, working.takeIf { it > 0 }?.let { "$it working" })
            return if (needs == 0 && done == 0) (listOf("All quiet") + rest).joinToString(" · ") else (listOfNotNull(needs.takeIf { it > 0 }?.let { needsText() }) + rest).joinToString(" · ")
        }
    }

    fun counts(ws: WorkspaceView?): Counts {
        val agents = ws?.terms.orEmpty().filter { it.isAgent }
        return Counts(
            needs = agents.count { it.attention == TermAttention.BLOCKED },
            done = agents.count { it.attention == TermAttention.DONE },
            working = agents.count { it.attention == TermAttention.WORKING },
        )
    }

    /** "xl and mac connected · vps unreachable"; without a workspace, the host. */
    fun machines(ws: WorkspaceView?, host: String): String {
        val all = ws?.machines.orEmpty()
        if (all.isEmpty()) return "$host connected"
        val up = all.filter { it.state != MachineState.UNREACHABLE }.map { it.name }
        val down = all.filter { it.state == MachineState.UNREACHABLE }.map { it.name }
        fun names(n: List<String>) = if (n.size > 3) "${n.size} machines" else NoteTexts.join(n)
        return listOfNotNull(
            up.takeIf { it.isNotEmpty() }?.let { "${names(it)} connected" },
            down.takeIf { it.isNotEmpty() }?.let { "${names(it)} unreachable" },
        ).joinToString(" · ")
    }
}
