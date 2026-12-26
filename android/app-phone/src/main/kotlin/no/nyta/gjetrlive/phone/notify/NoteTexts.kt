// What an agent's notification says and offers (design 07 §3c, the gallery's notifications page), pure so it
// is tested on the JVM; AgentNotifications turns it into Android's. The title says who and what in one line,
// the text is what the agent itself said, and the header line is machine · space. English, as the app is.
//
// Actions are only what the host can take today: Allow and Deny on a decidable request (a Codex command), and
// Open. The gallery's Reply (a question), Retry (an error) and Mark seen (done) have no host support yet; see
// design 07 §3c, F3b.
package no.nyta.gjetrlive.phone.notify

import no.nyta.gjetrlive.core.Alert3

/** The state a notification is tinted by (the small icon, the large icon's ring). */
enum class NoteState { BLOCKED, ERROR, DONE }

enum class NoteAction { ALLOW, DENY, OPEN }

/** One agent's (or a machine's) notification. [sortKey] orders the shade: newest need first, then errors, then done. */
data class Note(
    val tag: String,
    val kind: AlertKind,
    val state: NoteState,
    val title: String,
    val text: String,
    val where: String,
    /** What the lock screen shows with «Hide what it asks». */
    val hiddenText: String,
    val actions: List<NoteAction>,
    val sortKey: String,
    /** The agent the notification opens, and whose mark is the large icon. */
    val addr: String?,
    val agent: String?,
    val lineId: String? = null,
    /** The request Allow and Deny answer. */
    val requestId: String? = null,
)

/** An agent in the done notification. */
data class DoneEntry(val addr: String, val name: String, val where: String, val line: String?, val agent: String?, val at: Long, val lineId: String? = null)

/** The one done notification: a single agent in full, or several as one entry that one swipe clears. */
data class DoneNote(
    val title: String,
    val text: String,
    val where: String,
    /** One line per agent when there are several (the expanded view). */
    val lines: List<String>,
    /** The agent it opens: only when there is one. */
    val addr: String?,
    val agent: String?,
    val hiddenText: String,
    val sortKey: String,
    val lineId: String? = null,
)

object NoteTexts {
    const val DONE_TAG = "done"

    fun agentTag(addr: String) = "agent:$addr"
    fun machineTag(name: String) = "machine:$name"

    /** What to call the agent: its name, else its address. */
    fun name(a: Alert3): String = a.name?.takeIf { it.isNotBlank() } ?: a.addr.orEmpty()

    /** machine · space (the first part of where the host says it is). */
    private fun where(a: Alert3): String =
        listOfNotNull(a.machine?.takeIf { it.isNotBlank() }, a.where?.substringBefore(" / ")?.takeIf { it.isNotBlank() }).joinToString(" · ")

    /** A waiting agent's title: who and what, in one line. */
    private fun title(a: Alert3, kind: AlertKind): String {
        val name = name(a)
        return when (kind) {
            AlertKind.QUESTION -> "$name asks"
            AlertKind.ERROR -> "$name stopped"
            else -> when (a.request?.kind) {
                null -> "$name needs you"
                "plan" -> "$name has a plan for you"
                "trust" -> "$name asks to trust a folder"
                else -> "$name needs permission"
            }
        }
    }

    /** A waiting agent's: a permission, a question or an error. */
    fun agent(a: Alert3, answerFromNotification: Boolean, at: Long): Note {
        val kind = AlertKind.of(a)
        val error = kind == AlertKind.ERROR
        val said = (if (error) a.message else a.request?.summary)?.trim()?.takeIf { it.isNotEmpty() }
        val decide = kind == AlertKind.PERMISSION && answerFromNotification && a.request?.decidable == true
        return Note(
            tag = agentTag(a.addr!!),
            kind = kind,
            state = if (error) NoteState.ERROR else NoteState.BLOCKED,
            title = title(a, kind),
            text = said ?: if (error) "Stopped on an error" else "Waiting for you",
            where = where(a),
            hiddenText = if (error) "Unlock to see what happened" else "Unlock to see what it asks",
            actions = if (decide) listOf(NoteAction.ALLOW, NoteAction.DENY, NoteAction.OPEN) else listOf(NoteAction.OPEN),
            sortKey = sortKey(if (error) 2 else 1, at),
            addr = a.addr,
            agent = a.agent,
            lineId = a.lineId,
            requestId = a.request?.id?.takeIf { decide },
        )
    }

    fun machine(a: Alert3, at: Long): Note = Note(
        tag = machineTag(a.machine!!),
        kind = AlertKind.MACHINE,
        state = NoteState.ERROR,
        title = "${a.machine} is unreachable",
        text = a.why?.trim()?.takeIf { it.isNotEmpty() } ?: "Its agents are out of reach until it is back",
        where = a.machine!!,
        hiddenText = "Its agents are out of reach until it is back",
        actions = emptyList(),
        sortKey = sortKey(2, at),
        addr = null,
        agent = null,
    )

    /** Its line is the answer's first (`last`). */
    fun doneEntry(a: Alert3, at: Long) = DoneEntry(a.addr!!, name(a), where(a), a.last?.trim()?.takeIf { it.isNotEmpty() }, a.agent, at, a.lineId)

    /** The done notification for [entries] (newest first), or null for none. */
    fun done(entries: List<DoneEntry>): DoneNote? {
        val first = entries.firstOrNull() ?: return null
        if (entries.size == 1) {
            return DoneNote(
                title = "${first.name} is done",
                text = first.line ?: "Finished its turn",
                where = first.where,
                lines = emptyList(),
                addr = first.addr,
                agent = first.agent,
                hiddenText = "Finished its turn",
                sortKey = sortKey(3, first.at),
                lineId = first.lineId,
            )
        }
        val names = entries.map { it.name }
        val title = if (names.size == 2) "${names[0]} and ${names[1]}" else "${names[0]}, ${names[1]} and ${names.size - 2} more"
        return DoneNote(
            title = title,
            text = entries.joinToString(" · ") { it.name },
            where = "${entries.size} done",
            lines = entries.map { e -> e.line?.let { "${e.name}: $it" } ?: e.name },
            addr = null,
            agent = null,
            hiddenText = "${entries.size} agents finished",
            sortKey = sortKey(3, first.at),
        )
    }

    /** Lower [rank] first; within a rank, newer first. */
    fun sortKey(rank: Int, at: Long): String = "$rank" + (9_999_999_999_999L - at.coerceIn(0L, 9_999_999_999_999L)).toString().padStart(13, '0')

    /** "a", "a and b", "a, b and c". */
    fun join(names: List<String>): String = when (names.size) {
        0 -> ""
        1 -> names[0]
        else -> names.dropLast(1).joinToString(", ") + " and " + names.last()
    }
}
