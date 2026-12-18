package no.nyta.gjetrlive.phone

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import kotlinx.coroutines.channels.Channel
import kotlinx.serialization.Serializable
import no.nyta.gjetrlive.core.Protocol
import no.nyta.gjetrlive.core.Protocol3
import no.nyta.gjetrlive.core.Subs3

@Serializable
private data class WorkspaceLine(val addr: String, val lineId: String? = null)

@Serializable
private data class WorkspaceLines(val terms: List<WorkspaceLine> = emptyList(), val removed: List<String> = emptyList())

/** Subs3 already handles ordering and resync. Only terminal addresses and their lines are needed here. */
internal fun workspaceLines(previous: Map<String, String>, message: Subs3.Message): Map<String, String> {
    if (message.t == "sub.end") return emptyMap()
    val body = runCatching { Protocol.json.decodeFromString<WorkspaceLines>(message.body) }.getOrNull()
        ?: return emptyMap()
    return buildMap {
        if (message.t == "sub.patch") putAll(previous)
        for (term in body.terms) {
            if (term.lineId == null) remove(term.addr) else put(term.addr, term.lineId)
        }
        for (addr in body.removed) remove(addr)
    }
}

@Composable
internal fun rememberWorkspaceLines(subs: Subs3, enabled: Boolean): Map<String, String> {
    val lines by produceState(emptyMap<String, String>(), subs, enabled) {
        value = emptyMap()
        if (!enabled) return@produceState
        // The panels share this subscription. Use a queue to accept its whole replay and then its live patches.
        val messages = Channel<Subs3.Message>(Channel.UNLIMITED)
        val release = subs.subscribe(Protocol3.WHAT_WORKSPACE) { messages.trySend(it) }
        try {
            for (message in messages) value = workspaceLines(value, message)
        } finally {
            release()
            messages.cancel()
        }
    }
    return if (enabled) lines else emptyMap()
}
