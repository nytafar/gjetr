// «＋ Ny agent» (spec 04, ch. 2 and fase 2; spec 05, 3.1 and 11.1): machine, folder (known `cwd`s and
// the space folders), then the agent. «Codex» is managed Codex with Økt (`term.start {agent: 'codex'}`).
// «Codex (vanlig terminal)» has no wire value of its own in the spec; it is sent as a shell that runs
// `codex` (a guess until the host contract says otherwise).
package no.nyta.gjetrlive.phone

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.SuggestionChip
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.ClientMessage
import no.nyta.gjetrlive.core.HostMessage
import no.nyta.gjetrlive.core.MachineState
import no.nyta.gjetrlive.core.RequestException
import no.nyta.gjetrlive.core.Space
import no.nyta.gjetrlive.core.StartAgent
import no.nyta.gjetrlive.core.WorkspaceTrees
import no.nyta.gjetrlive.core.WorkspaceView

enum class NewAgentKind { CODEX, CODEX_PLAIN, CLAUDE, SHELL }

/** An open «＋ Ny agent», from a space or from the drawer's foot. */
data class NewAgentAsk(val space: Space?)

object NewAgent {
    /** The folders to offer on [machine]: the space folders first, then the agents' and shells' cwds. */
    fun folders(view: WorkspaceView?, machine: String?): List<String> {
        if (view == null) return emptyList()
        val spaces = view.spaces.map { it.folder }
        val cwds = view.terms.filter { machine == null || it.machine == machine }.map { it.cwd }
        return (spaces + cwds).filter { it.isNotBlank() }.distinct()
    }

    /** The `term.start` for the reader's choices. */
    fun message(reqId: String, machine: String?, cwd: String, kind: NewAgentKind, space: Space?, name: String?): ClientMessage.TermStart {
        val n = name?.trim()?.takeIf { it.isNotEmpty() }
        return when (kind) {
            NewAgentKind.CODEX -> ClientMessage.TermStart(reqId, machine, cwd, StartAgent.CODEX, space?.id, n)
            NewAgentKind.CLAUDE -> ClientMessage.TermStart(reqId, machine, cwd, StartAgent.CLAUDE, space?.id, n)
            NewAgentKind.SHELL -> ClientMessage.TermStart(reqId, machine, cwd, StartAgent.SHELL, space?.id, n)
            NewAgentKind.CODEX_PLAIN -> ClientMessage.TermStart(reqId, machine, cwd, StartAgent.SHELL, space?.id, n ?: "Codex", prompt = "codex")
        }
    }
}

/** The dialog. [space] is set when it was opened from a space (its folder and id are the defaults). */
@Composable
fun NewAgentDialog(client: CallClient, view: WorkspaceView?, space: Space?, preferredMachine: String?, onStarted: (HostMessage.TermStarted) -> Unit, onDismiss: () -> Unit) {
    val scope = rememberCoroutineScope()
    val machines = view?.let { WorkspaceTrees.machineNames(it) }.orEmpty()
    var machine by remember { mutableStateOf(preferredMachine ?: machines.firstOrNull()) }
    var folder by remember { mutableStateOf(space?.folder ?: "") }
    var kind by remember { mutableStateOf(NewAgentKind.CODEX) }
    var name by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val down = view?.machines?.firstOrNull { it.name == machine }?.state == MachineState.UNREACHABLE
    AlertDialog(
        onDismissRequest = { if (!busy) onDismiss() },
        title = { Text(stringResource(R.string.new_agent)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (machines.size > 1) {
                    Text(stringResource(R.string.new_agent_machine), style = MaterialTheme.typography.labelLarge)
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        items(machines) { m -> FilterChip(selected = m == machine, onClick = { machine = m }, label = { Text(m) }) }
                    }
                }
                OutlinedTextField(
                    value = folder,
                    onValueChange = { folder = it; error = null },
                    label = { Text(stringResource(R.string.new_agent_folder)) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                val suggestions = NewAgent.folders(view, machine).filter { it != folder }.take(8)
                if (suggestions.isNotEmpty()) {
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        items(suggestions) { f ->
                            SuggestionChip(onClick = { folder = f }, label = { Text(f.substringAfterLast('/').ifEmpty { f }, maxLines = 1, overflow = TextOverflow.Ellipsis) })
                        }
                    }
                }
                Text(stringResource(R.string.new_agent_kind), style = MaterialTheme.typography.labelLarge)
                for (k in NewAgentKind.entries) {
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 48.dp).selectable(selected = k == kind, role = Role.RadioButton, onClick = { kind = k }),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        RadioButton(selected = k == kind, onClick = null)
                        Column(Modifier.padding(start = 8.dp)) {
                            Text(stringResource(kindLabel(k)))
                            kindHelp(k)?.let { Text(stringResource(it), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                        }
                    }
                }
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it },
                    label = { Text(stringResource(R.string.new_agent_name)) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                if (down) Text(stringResource(R.string.new_agent_machine_down), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
            }
        },
        confirmButton = {
            TextButton(
                enabled = !busy && folder.isNotBlank() && !down,
                onClick = {
                    busy = true
                    error = null
                    scope.launch {
                        try {
                            val started = client.startTerm({ id -> NewAgent.message(id, machine, folder.trim(), kind, space, name) })
                            onStarted(started)
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: RequestException) {
                            error = e.message ?: e.code
                        } finally {
                            busy = false
                        }
                    }
                },
            ) { Text(stringResource(if (busy) R.string.new_agent_starting else R.string.new_agent_start)) }
        },
        dismissButton = { TextButton(onClick = onDismiss, enabled = !busy) { Text(stringResource(R.string.cancel)) } },
    )
}

private fun kindLabel(k: NewAgentKind) = when (k) {
    NewAgentKind.CODEX -> R.string.new_agent_codex
    NewAgentKind.CODEX_PLAIN -> R.string.new_agent_codex_plain
    NewAgentKind.CLAUDE -> R.string.new_agent_claude
    NewAgentKind.SHELL -> R.string.shell
}

private fun kindHelp(k: NewAgentKind) = when (k) {
    NewAgentKind.CODEX -> R.string.new_agent_codex_help
    NewAgentKind.CODEX_PLAIN -> R.string.new_agent_codex_plain_help
    else -> null
}

@Suppress("unused")
private fun Modifier.tap(onClick: () -> Unit) = clickable(onClick = onClick)
