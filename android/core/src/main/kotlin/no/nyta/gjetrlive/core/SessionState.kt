// The phone's copy of one the native view (spec 05, 4.6): a `session.snapshot` replaces it, a `session.patch` applies
// only when its rev is exactly one past ours (otherwise the client sends `session.open` again), and a
// `session.page` adds older turns. Pure, so it is tested without a link and against fixtures/session.
//
// Held turns: the host patches every turn on its side (100), the phone holds a window (20 + pages).
// A patch for a turn the phone doesn't hold is ignored, except a whole turn newer than any held one,
// which is a new turn. `removed` always applies.
package no.nyta.gjetrlive.core

/** What the phone knows of a session at [rev]. [turns] are oldest first. */
data class SessionView(
    val sessionKey: String,
    val addr: String,
    val agent: SessionAgent,
    val rev: Int,
    val info: SessionInfo,
    val turns: List<Turn>,
    val earlier: Earlier,
    val pending: PendingRequest?,
    val rows: List<PromptRow>,
    val problem: String?,
) {
    fun turn(id: String): Turn? = turns.firstOrNull { it.id == id }

    /** The session as one `session.snapshot` (no reqId): what a client that joins late is sent first. */
    fun toSnapshot(): HostMessage.SessionSnapshot = HostMessage.SessionSnapshot(
        sessionKey = sessionKey,
        addr = addr,
        agent = agent,
        rev = rev,
        info = info,
        turns = turns,
        earlier = earlier,
        pending = Opt.of(pending),
        rows = rows,
        problem = problem,
    )

    companion object {
        fun of(m: HostMessage.SessionSnapshot) = SessionView(
            sessionKey = m.sessionKey,
            addr = m.addr,
            agent = m.agent,
            rev = m.rev,
            info = m.info,
            turns = m.turns.sortedBy { it.n },
            earlier = m.earlier,
            pending = m.pending.orNull,
            rows = m.rows,
            problem = m.problem,
        )
    }
}

object SessionReducer {
    /** [view] with [patch] applied, or null when the patch doesn't follow [view]'s rev (send `session.open`). */
    fun patched(view: SessionView, patch: HostMessage.SessionPatch): SessionView? {
        if (patch.sessionKey != view.sessionKey || patch.rev != view.rev + 1) return null
        var turns = view.turns
        patch.turns?.forEach { turns = applyTurn(turns, it) }
        patch.removed?.takeIf { it.isNotEmpty() }?.toSet()?.let { gone -> turns = turns.filter { it.id !in gone } }
        return view.copy(
            rev = patch.rev,
            turns = turns,
            info = patch.info ?: view.info,
            pending = if (patch.pending.present) patch.pending.orNull else view.pending,
            rows = patch.rows ?: view.rows,
            earlier = patch.earlier ?: view.earlier,
            problem = if (patch.problem.present) patch.problem.orNull else view.problem,
        )
    }

    /** Older turns from `session.page` in front of the held ones. */
    fun paged(view: SessionView, page: HostMessage.SessionPage): SessionView {
        if (page.sessionKey != view.sessionKey) return view
        val held = view.turns.mapTo(HashSet()) { it.id }
        return view.copy(turns = (page.turns.filter { it.id !in held } + view.turns).sortedBy { it.n }, earlier = page.earlier)
    }

    internal fun applyTurn(turns: List<Turn>, p: TurnPatch): List<Turn> = when (p) {
        is TurnPatch.Full -> {
            val i = turns.indexOfFirst { it.id == p.full.id }
            when {
                i >= 0 -> turns.toMutableList().also { it[i] = p.full }.sortedBy { it.n }
                turns.isEmpty() || p.full.n > turns.maxOf { it.n } -> turns + p.full
                else -> turns // an older turn the phone doesn't hold
            }
        }
        is TurnPatch.Edit -> {
            val i = turns.indexOfFirst { it.id == p.id }
            if (i < 0) turns else turns.toMutableList().also { it[i] = edit(it[i], p) }.sortedBy { it.n }
        }
    }

    internal fun edit(turn: Turn, p: TurnPatch.Edit): Turn {
        var items = turn.items
        p.drop?.takeIf { it.isNotEmpty() }?.toSet()?.let { gone -> items = items.filter { it.key !in gone } }
        p.set?.forEach { item ->
            val i = items.indexOfFirst { it.key == item.key }
            items = if (i >= 0) items.toMutableList().also { it[i] = item } else items + item
        }
        p.order?.let { order ->
            val byKey = items.associateBy { it.key }
            val listed = order.toSet()
            items = order.mapNotNull { byKey[it] } + items.filter { it.key !in listed }
        }
        val head = p.head?.applyTo(turn) ?: turn
        return head.copy(items = items)
    }
}
