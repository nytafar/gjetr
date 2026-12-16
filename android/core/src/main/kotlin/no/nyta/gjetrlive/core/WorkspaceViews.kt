// What the phone's two drawers list (spec 04, ch. 2), computed from ClientState so it is tested on the
// JVM and the watch could use it. The agent order is the Gjetr plugin's (`STATUS_ORDER`,
// views/rowModel.ts:44-51: blocked, done, working, idle) with its "recent" within a group; the tree is
// machines → spaces → tabs → terminals in the document's order, then "Outside spaces".
package no.nyta.gjetrlive.core

import java.time.OffsetDateTime

/** One row of the agent drawer: a terminal, or a line when the host sends no workspace (or CoS). */
data class AgentRow(
    val key: String,
    val title: String,
    val where: String?,
    val machine: String?,
    /** Null: offline (a line the host reports offline). */
    val attention: TermAttention?,
    /** The status message, shown short when the agent waits. */
    val msg: String?,
    val pinned: Boolean,
    val isCos: Boolean,
    val addr: String?,
    val lineId: String?,
    val agent: String?,
    val changedAtMs: Long?,
    /** Unheard results (lines only). */
    val unheard: Int = 0,
)

object AgentList {
    private fun rank(a: TermAttention?): Int = when (a) {
        TermAttention.BLOCKED -> 0
        TermAttention.DONE -> 1
        TermAttention.WORKING -> 2
        TermAttention.IDLE -> 3
        null -> 4
    }

    fun isoMs(iso: String?): Long? = iso?.let { runCatching { OffsetDateTime.parse(it).toInstant().toEpochMilli() }.getOrNull() }

    /** What to call a terminal: its name, else its title, else the folder's last part, else the address. */
    fun displayName(t: Term): String =
        t.name?.takeIf { it.isNotBlank() }
            ?: t.title?.takeIf { it.isNotBlank() }
            ?: t.cwd.trimEnd('/').substringAfterLast('/').takeIf { it.isNotBlank() }
            ?: t.addr

    fun row(t: Term): AgentRow = AgentRow(
        key = "term:" + t.addr,
        title = displayName(t),
        where = t.where,
        machine = t.machine,
        attention = t.attention,
        msg = t.status?.msg?.takeIf { it.isNotBlank() },
        pinned = t.pinned,
        isCos = false,
        addr = t.addr,
        lineId = t.lineId,
        agent = t.agent,
        changedAtMs = isoMs(t.statusAt),
    )

    fun row(line: LineInfo): AgentRow = AgentRow(
        key = "line:" + line.id,
        title = line.title,
        where = line.where ?: line.subtitle,
        machine = line.machine,
        attention = when (LineOrder.effectiveActivity(line)) {
            LineActivity.WAITING -> TermAttention.BLOCKED
            LineActivity.WORKING -> TermAttention.WORKING
            LineActivity.DONE -> TermAttention.DONE
            LineActivity.IDLE -> TermAttention.IDLE
            null -> null
        },
        msg = null,
        pinned = LineOrder.isPinned(line),
        isCos = line.kind == LineKind.COS,
        addr = null,
        lineId = line.id,
        agent = line.agent,
        changedAtMs = LineOrder.changedAtMs(line),
        unheard = line.unheard,
    )

    private val order: Comparator<AgentRow> = compareBy<AgentRow> { rank(it.attention) }
        .then(compareByDescending(nullsFirst()) { it.changedAtMs })
        .thenBy { it.title.lowercase() }
        .thenBy { it.key }

    /**
     * CoS first (the pinned CoS lines in host order), then pinned agents, then the rest by attention and
     * newest change. Agents only, not shells. Without a workspace, the host's session lines stand in.
     */
    fun rows(state: ClientState): List<AgentRow> {
        val cos = state.lines.filter { it.kind == LineKind.COS }.sortedByDescending { LineOrder.isPinned(it) }.map(::row)
        val ws = state.workspace
        val agents = if (ws != null) ws.terms.filter { it.isAgent }.map(::row)
        else state.lines.filter { it.kind != LineKind.COS }.map(::row)
        val (pinned, rest) = agents.partition { it.pinned }
        return cos + pinned.sortedWith(order) + rest.sortedWith(order)
    }

    /** How many agents wait for the user ("2 waiting"). */
    fun waiting(rows: List<AgentRow>): Int = rows.count { !it.isCos && it.attention == TermAttention.BLOCKED }
}

/** A tab with its terminals, and the label to show ('' → its 1-based position). */
data class TreeTab(val id: String, val label: String, val terms: List<Term>)

data class TreeSpace(val id: String, val name: String, val folder: String, val tabs: List<TreeTab>)

/** Terminals no tab has, on one machine, by folder. */
data class OutsideMachine(val machine: String, val folders: List<Pair<String, List<Term>>>)

data class WorkspaceTree(val machines: List<Machine>, val spaces: List<TreeSpace>, val outside: List<OutsideMachine>)

object WorkspaceTrees {
    /** The tree for [view], with only [machine]'s terminals when set (empty tabs and spaces then go). */
    fun build(view: WorkspaceView, machine: String? = null): WorkspaceTree {
        val byAddr = view.terms.associateBy { it.addr }
        fun shown(t: Term) = machine == null || t.machine == machine
        val placed = HashSet<String>()
        val spaces = view.spaces.map { space ->
            val tabs = space.tabs.mapIndexed { i, tab ->
                val terms = tab.terminals.mapNotNull { byAddr[it] }
                placed += terms.map { it.addr }
                TreeTab(tab.id, tab.name.ifBlank { (i + 1).toString() }, terms.filter(::shown))
            }.filter { machine == null || it.terms.isNotEmpty() }
            TreeSpace(space.id, space.name, space.folder, tabs)
        }.filter { machine == null || it.tabs.isNotEmpty() }
        val loose = view.terms.filter { it.addr !in placed && shown(it) }
        val machineOrder = view.machines.map { it.name }
        val outside = loose.groupBy { it.machine }
            .toList()
            .sortedWith(compareBy<Pair<String, List<Term>>> { (m, _) -> machineOrder.indexOf(m).let { if (it < 0) Int.MAX_VALUE else it } }.thenBy { it.first })
            .map { (m, terms) ->
                OutsideMachine(
                    m,
                    terms.groupBy { it.cwd }.toList().sortedBy { it.first }
                        .map { (folder, ts) -> folder to ts.sortedWith(compareBy({ AgentList.displayName(it).lowercase() }, { it.addr })) },
                )
            }
        return WorkspaceTree(view.machines, spaces, outside)
    }

    /** The machine chips after "All": the workspace's machines in its order. */
    fun machineNames(view: WorkspaceView): List<String> =
        (view.machines.map { it.name } + view.terms.map { it.machine }).distinct()
}
