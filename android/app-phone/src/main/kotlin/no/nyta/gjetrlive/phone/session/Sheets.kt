// The sheets the native view opens (spec 05, 6.4): "Contents" (turns and their headings, U49), the copy menu (U56),
// the to-do list (U46), the context details with the usage of the session's account, and the whole plan.
package no.nyta.gjetrlive.phone.session

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.core.AccountView
import no.nyta.gjetrlive.core.Earlier
import no.nyta.gjetrlive.core.Item
import no.nyta.gjetrlive.core.SessionInfo
import no.nyta.gjetrlive.core.SessionView
import no.nyta.gjetrlive.core.UsageLevel
import no.nyta.gjetrlive.phone.R
import no.nyta.gjetrlive.phone.theme.LocalGj

/** One entry of "Contents": a turn (or a heading in it) and the list row to scroll to. */
data class TocEntry(val turnId: String, val rowKey: String, val label: String, val detail: String?, val level: Int)

object Toc {
    /** Turns with their first line and duration, the headings of their texts under them (U49). */
    fun entries(view: SessionView): List<TocEntry> = view.turns.flatMap { t ->
        val first = t.prompt.orNull?.text?.let { Words.firstLine(it, 80) } ?: "Turn ${t.n}"
        val head = TocEntry(t.id, if (t.prompt.orNull != null) "${t.id}/prompt" else "${t.id}/foot", first, t.workedMs?.let(Words::duration), 0)
        val headings = t.items.filterIsInstance<Item.Text>().flatMap { item ->
            item.headings.orEmpty().map { h -> TocEntry(t.id, foldKey(t, item), h.text, null, h.level) }
        }
        listOf(head) + headings
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TocSheet(view: SessionView, onPick: (TocEntry) -> Unit, onDismiss: () -> Unit) {
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Text(stringResource(R.string.okt_contents), style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(horizontal = 16.dp))
        val notLoaded = when (val e = view.earlier) {
            is Earlier.Count -> e.n.takeIf { it > 0 }?.let { pluralStringResource(R.plurals.okt_toc_not_loaded, it, it) }
            Earlier.Unknown -> stringResource(R.string.okt_toc_not_loaded_unknown)
        }
        notLoaded?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 16.dp)) }
        LazyColumn(Modifier.navigationBarsPadding()) {
            items(Toc.entries(view), key = { it.rowKey + "/" + it.label + "/" + it.level }) { e ->
                ListItem(
                    headlineContent = { Text(e.label, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                    supportingContent = e.detail?.let { d -> { Text(d) } },
                    modifier = Modifier.clickable { onPick(e) }.padding(start = (e.level * 12).dp),
                )
            }
        }
    }
}

/** "Copy as Markdown" / "Copy as text" (U56); the prompt only as text. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CopySheet(request: CopyRequest, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    val copied = stringResource(R.string.okt_copied)
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(Modifier.navigationBarsPadding()) {
            if (!request.plainOnly) {
                ListItem(
                    headlineContent = { Text(stringResource(R.string.okt_copy_markdown)) },
                    modifier = Modifier.heightIn(min = 48.dp).clickable { scope.launch { copy(clipboard, context, request.md, toast = copied); onDismiss() } },
                )
            }
            ListItem(
                headlineContent = { Text(stringResource(R.string.okt_copy_text)) },
                modifier = Modifier.heightIn(min = 48.dp).clickable {
                    scope.launch { copy(clipboard, context, if (request.plainOnly) request.md else Words.plain(request.md), toast = copied); onDismiss() }
                },
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TodoSheet(todo: Item.Todo, onDismiss: () -> Unit) {
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(Modifier.padding(horizontal = 16.dp).navigationBarsPadding().verticalScroll(rememberScrollState())) {
            Text(stringResource(R.string.okt_todo_title), style = MaterialTheme.typography.titleMedium)
            TodoList(todo)
        }
    }
}

/**
 * The session's context, and under it the usage of the account it spends from (design 10): [account] is the
 * usage shelf's view of `info.account`. Without one (an older host, or usage not yet here) Codex's own rate
 * limits stand in, as before.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ContextSheet(info: SessionInfo, account: AccountView?, onDismiss: () -> Unit) {
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(Modifier.padding(horizontal = 16.dp).navigationBarsPadding()) {
            Text(stringResource(R.string.okt_context_title), style = MaterialTheme.typography.titleMedium)
            info.context?.let { c ->
                Text(stringResource(R.string.okt_context_used, Words.context(c.used, c.window)))
                c.windowSource?.let { Text(stringResource(R.string.okt_context_source, it.name.lowercase().replace('_', '-')), style = MaterialTheme.typography.bodySmall) }
                c.buffer?.let { Text(stringResource(R.string.okt_context_buffer, Words.tokens(it)), style = MaterialTheme.typography.bodySmall) }
                if (c.window == null) Text(stringResource(R.string.okt_context_no_window), style = MaterialTheme.typography.bodySmall)
            }
            if (account != null) {
                AccountUsage(account)
            } else {
                info.limits?.takeIf { it.isNotEmpty() }?.let { limits ->
                    Text(stringResource(R.string.okt_limits), style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(top = 12.dp))
                    for (l in limits) {
                        Text("${l.name}: ${l.usedPercent.toInt()} %", style = MaterialTheme.typography.bodySmall)
                        LinearProgressIndicator(progress = { (l.usedPercent / 100).toFloat().coerceIn(0f, 1f) }, modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp))
                    }
                }
            }
        }
    }
}

/** An account's windows in words and a bar each, then what the shelf says about it (its state, pace, credits). */
@Composable
private fun AccountUsage(acc: AccountView) {
    val gj = LocalGj.current
    val ink = { level: UsageLevel ->
        when (level) {
            UsageLevel.WARN -> gj.blocked
            UsageLevel.CRITICAL, UsageLevel.FULL -> gj.error
            else -> Color.Unspecified
        }
    }
    Text(stringResource(R.string.okt_account, acc.label), style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(top = 12.dp))
    val who = listOfNotNull(
        "${acc.provider.replaceFirstChar { it.uppercase() }} ${acc.plan}".trim(),
        if (acc.running > 0) stringResource(R.string.okt_account_running, acc.running) else null,
    ).joinToString(" · ")
    Text(who, style = MaterialTheme.typography.bodySmall)
    for (w in acc.windows) {
        // A clock time, never an age; a window whose reset has passed has no figure, only when it reset.
        val line = when {
            w.percent != null && w.reset != null -> "${w.code} ${w.percent} % · " + stringResource(R.string.okt_usage_resets, w.reset!!)
            w.percent != null -> "${w.code} ${w.percent} %"
            w.rolled != null -> "${w.code} – · " + stringResource(R.string.okt_usage_reset, w.rolled!!)
            else -> "${w.code} –"
        }
        val tint = ink(w.level)
        Text(line, style = MaterialTheme.typography.bodySmall, color = tint, modifier = Modifier.padding(top = 6.dp))
        LinearProgressIndicator(
            progress = { ((w.percent ?: 0) / 100f).coerceIn(0f, 1f) },
            color = if (tint == Color.Unspecified) MaterialTheme.colorScheme.primary else tint,
            modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
        )
    }
    for (n in acc.notes.filter { it.only == null }) Text(n.text, style = MaterialTheme.typography.bodySmall, color = ink(n.level))
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PlanSheet(memory: SessionMemory, session: String, md: String, onDismiss: () -> Unit) {
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(Modifier.padding(horizontal = 16.dp).navigationBarsPadding().verticalScroll(rememberScrollState())) {
            MdBlock(memory, session, "plan-sheet", md)
        }
    }
}
