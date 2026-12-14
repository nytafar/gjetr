// What an agent's notification says and offers (design 07 §3c, the gallery's notifications page), pure so it
// is tested on the JVM; AgentNotifications turns it into Android's. The title says who and what in one line,
// the text is what the agent itself said, and the header line is machine · space. English, as the app is.
//
// Actions are only what the host can take today: Allow and Deny on a decidable request (a Codex command), and
// Open. The gallery's Reply (a question), Retry (an error) and Mark seen (done) have no host support yet; see
// design 07 §3c, F3b.
package no.nyta.gjetrlive.phone.notify

import no.nyta.gjetrlive.core.AgentList
import no.nyta.gjetrlive.core.Machine
import no.nyta.gjetrlive.core.RequestKind
import no.nyta.gjetrlive.core.Space
import no.nyta.gjetrlive.core.Term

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

    /** machine · space (the space's name, else where the host says it is). */
    fun where(t: Term, spaces: List<Space>): String {
        val space = t.spaceId?.let { id -> spaces.firstOrNull { it.id == id }?.name?.takeIf { it.isNotBlank() } }
            ?: t.where?.substringBefore(" / ")?.takeIf { it.isNotBlank() }
        return listOfNotNull(t.machine.takeIf { it.isNotBlank() }, space).joinToString(" · ")
    }

    /** The title: who and what, in one line. */
    fun title(t: Term, kind: AlertKind): String {
        val name = AgentList.displayName(t)
        return when (kind) {
            AlertKind.QUESTION -> "$name asks"
            AlertKind.ERROR -> "$name stopped"
            AlertKind.DONE -> "$name is done"
            AlertKind.MACHINE -> "$name is unreachable"
            AlertKind.PERMISSION -> when (t.request?.kind) {
                null -> "$name needs you"
                RequestKind.PLAN -> "$name has a plan for you"
                RequestKind.TRUST -> "$name asks to trust a folder"
                else -> "$name needs permission"
            }
        }
    }

    fun agent(t: Term, kind: AlertKind, spaces: List<Space>, answerFromNotification: Boolean, at: Long): Note {
        val said = (t.request?.summary ?: t.status?.msg)?.trim()?.takeIf { it.isNotEmpty() }
        val state = if (kind == AlertKind.ERROR) NoteState.ERROR else NoteState.BLOCKED
        val decide = kind == AlertKind.PERMISSION && answerFromNotification && t.request?.decidable == true
        return Note(
            tag = agentTag(t.addr),
            kind = kind,
            state = state,
            title = title(t, kind),
            text = said ?: if (kind == AlertKind.ERROR) "Stopped on an error" else "Waiting for you",
            where = where(t, spaces),
            hiddenText = if (kind == AlertKind.ERROR) "Unlock to see what happened" else "Unlock to see what it asks",
            actions = if (decide) listOf(NoteAction.ALLOW, NoteAction.DENY, NoteAction.OPEN) else listOf(NoteAction.OPEN),
            sortKey = sortKey(if (kind == AlertKind.ERROR) 2 else 1, at),
            addr = t.addr,
            agent = t.agent,
            lineId = t.lineId,
            requestId = t.request?.id?.takeIf { decide },
        )
    }

    fun machine(m: Machine, at: Long): Note = Note(
        tag = machineTag(m.name),
        kind = AlertKind.MACHINE,
        state = NoteState.ERROR,
        title = "${m.name} is unreachable",
        text = m.why?.trim()?.takeIf { it.isNotEmpty() } ?: "Its agents are out of reach until it is back",
        where = m.name,
        hiddenText = "Its agents are out of reach until it is back",
        actions = emptyList(),
        sortKey = sortKey(2, at),
        addr = null,
        agent = null,
    )

    fun doneEntry(t: Term, spaces: List<Space>, line: String?, at: Long) =
        DoneEntry(t.addr, AgentList.displayName(t), where(t, spaces), line?.trim()?.takeIf { it.isNotEmpty() } ?: t.status?.msg?.trim()?.takeIf { it.isNotEmpty() }, t.agent, at, t.lineId)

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

/** The agents in the done notification, newest first. One per agent; one done notification for all of them. */
class DoneDigest {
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
