// A row's actions in the new frame (F3a): what a long press on a row in either panel offers, the same as the
// Classic agent drawer's menu: open, pin or unpin, mark unread, call, interrupt while it works, and stop
// (after asking). The panel pages only say which row; the actions run here, on the app's link.
package no.nyta.gjetrlive.phone.frame

import android.widget.Toast
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.core.AgentList
import no.nyta.gjetrlive.core.AgentRow
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.core.LinkState
import no.nyta.gjetrlive.core.StopHow
import no.nyta.gjetrlive.core.TermAttention
import no.nyta.gjetrlive.phone.R

/** The row behind a panel's key (`term:<addr>` or `line:<id>`), as the Classic drawer has it. */
fun rowOf(key: String, state: ClientState): AgentRow? = when {
    key.startsWith("term:") -> state.workspace?.term(key.removePrefix("term:"))?.let(AgentList::row)
    key.startsWith("line:") -> state.lines.firstOrNull { it.id == key.removePrefix("line:") }?.let(AgentList::row)
    else -> null
}

@Composable
fun AgentActions(client: CallClient, state: ClientState, row: AgentRow, onOpen: () -> Unit, onDial: () -> Unit, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var confirmStop by remember { mutableStateOf(false) }
    val notSaved = stringResource(R.string.mark_error, "%s")
    val up = state.link == LinkState.UP
    fun run(action: suspend () -> Unit) {
        onDismiss()
        scope.launch {
            try {
                action()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Toast.makeText(context, notSaved.replace("%s", e.message ?: e.toString()), Toast.LENGTH_LONG).show()
            }
        }
    }
    if (confirmStop) {
        AlertDialog(
            onDismissRequest = { confirmStop = false; onDismiss() },
            title = { Text(stringResource(R.string.stop_agent_title, row.title)) },
            text = { Text(stringResource(R.string.stop_agent_text)) },
            confirmButton = { TextButton(onClick = { confirmStop = false; row.addr?.let { a -> run { client.stopTerm(a, StopHow.KILL) } } }) { Text(stringResource(R.string.stop_agent)) } },
            dismissButton = { TextButton(onClick = { confirmStop = false; onDismiss() }) { Text(stringResource(R.string.cancel)) } },
        )
        return
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(row.title) },
        text = {
            Column(Modifier.fillMaxWidth()) {
                Action(stringResource(R.string.open)) { onDismiss(); onOpen() }
                val addr = row.addr
                if (addr != null) {
                    Action(stringResource(if (row.pinned) R.string.unpin else R.string.pin), up) { run { client.markTerm(addr, pinned = !row.pinned) } }
                    Action(stringResource(R.string.mark_unread), up) { run { client.markTerm(addr, unread = true) } }
                }
                if (row.lineId != null) Action(stringResource(R.string.call), up) { onDismiss(); onDial() }
                if (addr != null && !row.isCos) {
                    if (row.attention == TermAttention.WORKING) Action(stringResource(R.string.interrupt), up) { run { client.stopTerm(addr, StopHow.INTERRUPT) } }
                    Action(stringResource(R.string.stop_agent), up) { confirmStop = true }
                }
            }
        },
        confirmButton = {},
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) } },
    )
}

@Composable
private fun Action(label: String, enabled: Boolean = true, onClick: () -> Unit) {
    TextButton(onClick = onClick, enabled = enabled, modifier = Modifier.fillMaxWidth()) { Text(label, modifier = Modifier.fillMaxWidth()) }
}
