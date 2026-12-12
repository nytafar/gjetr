// The client's copy of the host's workspace (spec 04, 4.2): a full `workspace` replaces it, and a
// `workspace.patch` applies only when its rev is exactly one past ours; otherwise the client asks for
// `workspace.sync` once and waits for the full message. Pure, so it is tested without a link.
package no.nyta.gjetrlive.core

import kotlinx.serialization.Serializable

/** What the client knows of the workspace at [rev]. [terms] keep the host's order; patches append new ones. */
@Serializable
data class WorkspaceView(
    val rev: Int,
    val machines: List<Machine>,
    val spaces: List<Space>,
    val terms: List<Term>,
) {
    fun term(addr: String): Term? = terms.firstOrNull { it.addr == addr }
}

/** The result of [WorkspaceState.apply]: the view now, and whether to send `workspace.sync`. */
data class WorkspaceStep(val view: WorkspaceView?, val sync: Boolean)

/**
 * The workspace reducer. [view] is null until the first full `workspace`. While a sync is asked for,
 * patches are ignored (they would be out of order anyway) and no second sync goes out.
 */
class WorkspaceState {
    var view: WorkspaceView? = null
        private set
    private var syncing = false

    fun apply(message: HostMessage.Workspace): WorkspaceStep {
        view = WorkspaceView(message.rev, message.machines, message.spaces, message.terms)
        syncing = false
        return WorkspaceStep(view, sync = false)
    }

    fun apply(patch: HostMessage.WorkspacePatch): WorkspaceStep {
        val current = view
        if (syncing) return WorkspaceStep(current, sync = false)
        if (current == null || patch.rev != current.rev + 1) {
            syncing = true
            return WorkspaceStep(current, sync = true)
        }
        view = patched(current, patch)
        return WorkspaceStep(view, sync = false)
    }

    /** The link went down: the next full `workspace` starts over; patches until then ask for nothing. */
    fun linkLost() {
        syncing = false
    }

    companion object {
        fun patched(view: WorkspaceView, patch: HostMessage.WorkspacePatch): WorkspaceView {
            var terms = view.terms
            patch.terms?.takeIf { it.isNotEmpty() }?.let { changed ->
                val byAddr = changed.associateBy { it.addr }
                val replaced = terms.map { byAddr[it.addr] ?: it }
                val known = terms.mapTo(HashSet()) { it.addr }
                terms = replaced + changed.filter { it.addr !in known }
            }
            patch.removed?.takeIf { it.isNotEmpty() }?.let { gone ->
                val set = gone.toSet()
                terms = terms.filter { it.addr !in set }
            }
            return WorkspaceView(
                rev = patch.rev,
                machines = patch.machines ?: view.machines,
                spaces = patch.spaces ?: view.spaces,
                terms = terms,
            )
        }
    }
}
