// Under the list (spec 05, 6.1, 6.7): the to-do chip, the prompt rows, the write field (or the waiting
// card) and the session bar.
//
// The field follows Ovis: Return is a newline on touch (ImeAction.Default), Send sends, Ctrl+Enter sends on
// a physical keyboard, the Send button never takes focus so the keyboard stays up, and the field is at
// most a third of the visible height with its text scrolling inside. The button follows the agent's
// status: Send, Styr (steer) while it works, Start for managed Codex before its first message, off with
// the reason otherwise; «Stopp» stands beside it while the agent works.
package no.nyta.gjetrlive.phone.session

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.core.ContextUse
import no.nyta.gjetrlive.core.Picker
import no.nyta.gjetrlive.core.PromptRow
import no.nyta.gjetrlive.core.PromptRowState
import no.nyta.gjetrlive.core.QueueAction
import no.nyta.gjetrlive.core.RequestException
import no.nyta.gjetrlive.core.SessionInfo
import no.nyta.gjetrlive.core.SessionUi
import no.nyta.gjetrlive.core.Sessions
import no.nyta.gjetrlive.core.SettingName
import no.nyta.gjetrlive.phone.R

private val AMBER = Color(0xFFF9A825)

/** «☑ 3/5 · gjeldende punkt ▸»: opens the list in a sheet (U46). */
@Composable
fun TodoChip(todo: TodoSummary, onOpen: () -> Unit) {
    AssistChip(
        onClick = onOpen,
        label = {
            Text(
                "☑ ${todo.done}/${todo.total}" + (todo.current?.let { " · $it" } ?: "") + " ▸",
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        },
        modifier = Modifier.padding(horizontal = 8.dp),
    )
}

/**
 * The rows for prompts that haven't landed (U98, U71, U111): the host's rows, and this phone's own until
 * the host acks them. «Prøv igjen» / «Send likevel» on unconfirmed and failed rows.
 */
@Composable
fun PromptRows(session: Sessions.Session, ui: SessionUi, rows: List<PromptRow>) {
    val scope = rememberCoroutineScope()
    var error by remember { mutableStateOf<String?>(null) }
    val hostIds = rows.mapTo(HashSet()) { it.promptId }
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp)) {
        for (l in ui.local.filter { it.promptId !in hostIds }) {
            RowLine(
                if (l.error == null) stringResource(R.string.okt_row_sending) else stringResource(R.string.okt_row_failed, l.error!!),
                l.text,
                error = l.error != null,
            ) {
                if (l.error != null) {
                    TextButton(onClick = { scope.launch { session.retryLocal(l.promptId) } }) { Text(stringResource(R.string.okt_retry)) }
                    TextButton(onClick = { session.discardLocal(l.promptId) }) { Text(stringResource(R.string.okt_discard)) }
                }
            }
        }
        for (r in rows) {
            val label = when (r.state) {
                PromptRowState.SENDING -> stringResource(R.string.okt_row_sending)
                PromptRowState.SENT -> stringResource(R.string.okt_row_sent)
                PromptRowState.UNCONFIRMED -> stringResource(R.string.okt_row_unconfirmed)
                PromptRowState.FAILED -> stringResource(R.string.okt_row_failed, r.error ?: "")
                PromptRowState.QUEUED -> stringResource(R.string.okt_row_queued)
                PromptRowState.IN_AGENT -> stringResource(R.string.okt_row_in_agent)
            } + (r.by?.let { if (it == "voice") " · " + stringResource(R.string.okt_spoken) else " · $it" } ?: "")
            RowLine(label, r.text, error = r.state == PromptRowState.FAILED) {
                if (r.state == PromptRowState.UNCONFIRMED || r.state == PromptRowState.FAILED) {
                    fun act(a: QueueAction) = scope.launch {
                        try {
                            session.rowAction(r.promptId, a)
                            error = null
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: RequestException) {
                            error = e.message ?: e.code
                        }
                    }
                    TextButton(onClick = { act(QueueAction.RETRY) }) { Text(stringResource(R.string.okt_retry)) }
                    if (r.state == PromptRowState.UNCONFIRMED) TextButton(onClick = { act(QueueAction.SEND_ANYWAY) }) { Text(stringResource(R.string.okt_send_anyway)) }
                }
            }
        }
        error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
    }
}

@Composable
private fun RowLine(label: String, text: String, error: Boolean, actions: @Composable () -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = 40.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(label, style = MaterialTheme.typography.labelSmall, color = if (error) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant)
            Text(text, style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        actions()
    }
}

/** The write field with its button (and «Stopp»). [onSend] gets the trimmed text; the draft is the caller's. */
@Composable
fun PromptBox(
    draft: String,
    onDraft: (String) -> Unit,
    composer: Composer,
    maxHeight: Dp,
    busy: Boolean,
    error: String?,
    onSend: (String) -> Unit,
    onStop: () -> Unit,
) {
    val canSend = composer.whenTo != null && draft.isNotBlank() && !busy
    fun send() {
        if (canSend) onSend(draft.trim())
    }
    Column(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp)) {
        error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
        if (composer.mode == SendMode.OFF) composer.why?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        Row(verticalAlignment = Alignment.Bottom) {
            OutlinedTextField(
                value = draft,
                onValueChange = onDraft,
                modifier = Modifier.weight(1f).heightIn(max = maxHeight).onPreviewKeyEvent {
                    if (it.type == KeyEventType.KeyDown && it.key == Key.Enter && it.isCtrlPressed) {
                        send()
                        true
                    } else false
                },
                placeholder = { Text(stringResource(if (composer.mode == SendMode.STEER) R.string.okt_hint_steer else R.string.okt_hint)) },
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Default),
                enabled = composer.mode != SendMode.OFF,
            )
            Spacer(Modifier.width(6.dp))
            Column(horizontalAlignment = Alignment.End) {
                if (composer.canStop) {
                    OutlinedButton(onClick = onStop, modifier = Modifier.focusProperties { canFocus = false }) { Text(stringResource(R.string.okt_stop)) }
                }
                Button(onClick = ::send, enabled = canSend, modifier = Modifier.focusProperties { canFocus = false }) {
                    Text(
                        stringResource(
                            when (composer.mode) {
                                SendMode.STEER -> R.string.okt_steer_button
                                SendMode.START -> R.string.okt_start_button
                                else -> R.string.send
                            },
                        ),
                    )
                }
            }
        }
        if (composer.mode == SendMode.STEER) Text(stringResource(R.string.okt_steer_help), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/**
 * The session bar under the field (U80): model, effort (hidden when the model has none) and mode, each
 * showing its value; the context reading on the right. A value shows as changed only when `info` says so
 * (U91). Disabled while the waiting card hides the field (U81).
 */
@Composable
fun SessionBar(
    info: SessionInfo,
    enabled: Boolean,
    onSet: suspend (SettingName, String) -> Unit,
    onContext: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    var error by remember { mutableStateOf<String?>(null) }
    var confirm by remember { mutableStateOf<Triple<SettingName, String, String>?>(null) }
    fun set(name: SettingName, id: String) = scope.launch {
        try {
            onSet(name, id)
            error = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: RequestException) {
            error = e.message ?: e.code
        }
    }
    Column(Modifier.fillMaxWidth().padding(horizontal = 8.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
            PickerButton(info.model, enabled, Modifier.weight(1f, fill = false)) { id -> pick(info.model, SettingName.MODEL, id, ::set) { confirm = it } }
            info.effort.orNull?.let { p -> PickerButton(p, enabled, Modifier.weight(1f, fill = false)) { id -> pick(p, SettingName.EFFORT, id, ::set) { confirm = it } } }
            PickerButton(info.mode, enabled, Modifier.weight(1f, fill = false)) { id -> pick(info.mode, SettingName.MODE, id, ::set) { confirm = it } }
            Spacer(Modifier.weight(0.01f))
            info.context?.let { ContextReading(it, onContext) }
        }
        error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.labelSmall) }
    }
    confirm?.let { (name, id, text) ->
        AlertDialog(
            onDismissRequest = { confirm = null },
            text = { Text(text) },
            confirmButton = { TextButton(onClick = { confirm = null; set(name, id) }) { Text(stringResource(R.string.okt_confirm)) } },
            dismissButton = { TextButton(onClick = { confirm = null }) { Text(stringResource(R.string.cancel)) } },
        )
    }
}

private fun pick(p: Picker, name: SettingName, id: String, set: (SettingName, String) -> Unit, ask: (Triple<SettingName, String, String>) -> Unit) {
    val text = p.confirm?.get(id)
    if (text != null) ask(Triple(name, id, text)) else set(name, id)
}

@Composable
private fun PickerButton(p: Picker, barEnabled: Boolean, modifier: Modifier, onPick: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    val label = p.current.orNull?.label ?: "–"
    Box(modifier) {
        TextButton(onClick = { open = true }, enabled = barEnabled) {
            Text("$label ▾", maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.labelMedium)
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            if (!p.enabled) {
                DropdownMenuItem(text = { Text(p.why ?: stringResource(R.string.okt_picker_off)) }, onClick = { open = false }, enabled = false)
            }
            for (o in p.options) {
                DropdownMenuItem(
                    text = {
                        Column {
                            Text((if (o.id == p.current.orNull?.id) "● " else "") + o.label)
                            o.description?.let { Text(it, style = MaterialTheme.typography.labelSmall) }
                        }
                    },
                    onClick = { open = false; onPick(o.id) },
                    enabled = p.enabled && o.id != p.current.orNull?.id,
                )
            }
        }
    }
}

/** «23k / 1M · 2 %» with a thin bar when the window is known (U83), amber at [ContextUse.warn] (U85). */
@Composable
private fun ContextReading(c: ContextUse, onClick: () -> Unit) {
    val color = if (c.warn) AMBER else MaterialTheme.colorScheme.onSurfaceVariant
    Column(Modifier.heightIn(min = 48.dp).clickable(onClick = onClick).padding(horizontal = 6.dp), verticalArrangement = Arrangement.Center) {
        Text(Words.context(c.used, c.window), style = MaterialTheme.typography.labelSmall, color = color, maxLines = 1)
        c.window?.takeIf { it > 0 }?.let { w ->
            Spacer(Modifier.height(2.dp))
            LinearProgressIndicator(progress = { (c.used.toFloat() / w).coerceIn(0f, 1f) }, color = color, modifier = Modifier.width(56.dp).height(2.dp))
        }
    }
}
