// The rows of the native view list (spec 05, 6.4): SessionHeader, PromptBlock, one composable per item type,
// CallRow under an open group, and TurnFoot. Every touch target is at least 48 dp (O10); status glyphs
// carry words for TalkBack.
package no.nyta.gjetrlive.phone.session

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.core.Item
import no.nyta.gjetrlive.core.NoticeTone
import no.nyta.gjetrlive.core.PlanOutcome
import no.nyta.gjetrlive.core.SessionAgent
import no.nyta.gjetrlive.core.SessionInfo
import no.nyta.gjetrlive.core.TodoStatus
import no.nyta.gjetrlive.core.ToolCall
import no.nyta.gjetrlive.core.ToolKind
import no.nyta.gjetrlive.core.ToolStatus
import no.nyta.gjetrlive.core.Turn
import no.nyta.gjetrlive.core.TurnOutcome
import no.nyta.gjetrlive.phone.R

private val FAILED = Color(0xFFC62828)
private val RECAP = Color(0x1F8E24AA)

/** What a long press copies (U56): the source text, as Markdown or as plain text. */
data class CopyRequest(val md: String, val plainOnly: Boolean = false)

/** The first row (U78): agent and version, "model · effort", folder with ~ and branch. It scrolls away. */
@Composable
fun SessionHeader(info: SessionInfo, home: String?) {
    val agent = when (info.agent) {
        SessionAgent.CLAUDE_CODE -> "Claude Code"
        SessionAgent.CODEX -> "Codex"
    }
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp)) {
        Text(listOfNotNull(agent, info.agentVersion).joinToString(" "), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
        info.title?.takeIf { it.isNotBlank() }?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
        val model = listOfNotNull(info.model.current.orNull?.label, info.effort.orNull?.current?.orNull?.label).joinToString(" · ")
        if (model.isNotEmpty()) Text(model, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        val folder = home?.let { h -> if (info.cwd == h || info.cwd.startsWith("$h/")) "~" + info.cwd.removePrefix(h) else null } ?: info.cwd
        Text(listOfNotNull(folder, info.branch).joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** The prompt as plain text, folded past 12 lines or 900 characters (O4), with marks for spoken and mode. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun PromptBlock(turn: Turn, onCopy: (CopyRequest) -> Unit) {
    val prompt = turn.prompt.orNull ?: return
    Surface(
        color = MaterialTheme.colorScheme.secondaryContainer,
        shape = RoundedCornerShape(12.dp),
        modifier = Modifier.fillMaxWidth().padding(start = 40.dp, end = 12.dp, top = 12.dp, bottom = 4.dp),
    ) {
        Column(
            Modifier.combinedClickable(onClick = {}, onLongClick = { onCopy(CopyRequest(prompt.text, plainOnly = true)) }).padding(12.dp),
        ) {
            val marks = listOfNotNull(
                stringResource(R.string.okt_spoken).takeIf { prompt.spoken == true },
                prompt.mode?.takeIf { it.isNotBlank() },
                prompt.images?.takeIf { it > 0 }?.let { pluralStringResource(R.plurals.okt_images, it, it) },
            )
            if (marks.isNotEmpty()) Text(marks.joinToString(" · "), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSecondaryContainer)
            FoldedPlain(prompt.text, prompt.cut?.omitted)
        }
    }
}

/** Plain text folded at 12 lines or 900 characters, "Show all" only where the fold hides something. */
@Composable
private fun FoldedPlain(text: String, cutOnHost: Int?) {
    var all by rememberSaveable(text) { mutableStateOf(false) }
    var overflow by rememberSaveable(text) { mutableStateOf(false) }
    val cut = Fold.prompt(text)
    Text(
        if (all) text else cut.text,
        style = MaterialTheme.typography.bodyMedium,
        maxLines = if (all) Int.MAX_VALUE else Fold.PROMPT_LINES,
        overflow = TextOverflow.Ellipsis,
        onTextLayout = { if (!all) overflow = it.hasVisualOverflow },
    )
    if (cut.hidden > 0 || overflow || all) {
        TextButton(onClick = { all = !all }) { Text(stringResource(if (all) R.string.okt_show_less else R.string.okt_show_whole)) }
    }
    cutOnHost?.let { Text(stringResource(R.string.okt_cut_on_host, it), style = MaterialTheme.typography.labelSmall) }
}

/** One item row. [open] is the fold (computed or the reader's); [toggle] flips it. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun ItemRow(
    memory: SessionMemory,
    session: String,
    turn: Turn,
    item: Item,
    open: Boolean,
    toggle: () -> Unit,
    onCopy: (CopyRequest) -> Unit,
    onTodo: (Item.Todo) -> Unit,
) {
    val key = foldKey(turn, item)
    val pad = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 2.dp)
    when (item) {
        is Item.Text -> Column(pad.combinedClickable(onClick = {}, onLongClick = { onCopy(CopyRequest(item.md)) })) {
            MdBlock(memory, session, key, item.md)
            item.cut?.let { CutNote(it.omitted) }
        }
        is Item.Thinking -> {
            val md = item.md.orNull ?: return
            Column(pad) {
                FoldHeader(
                    (stringResource(R.string.okt_thought) + (item.seconds?.let { " (" + Words.duration((it * 1000).toLong()) + ")" } ?: "")),
                    open, toggle, muted = true,
                )
                if (open) MdBlock(memory, session, key, md, muted = true)
            }
        }
        is Item.Tools -> ToolGroupHeader(item, open, toggle)
        is Item.Change -> ChangeRow(item)
        is Item.Sources -> SourcesRow(item)
        is Item.Steer -> Column(
            Modifier.fillMaxWidth().padding(start = 40.dp, end = 12.dp, top = 4.dp, bottom = 4.dp)
                .background(MaterialTheme.colorScheme.secondaryContainer.copy(alpha = 0.5f), RoundedCornerShape(10.dp))
                .combinedClickable(onClick = {}, onLongClick = { onCopy(CopyRequest(item.text, plainOnly = true)) })
                .padding(10.dp),
        ) {
            Text(stringResource(if (item.spoken == true) R.string.okt_steer_spoken else R.string.okt_steer), style = MaterialTheme.typography.labelSmall)
            FoldedPlain(item.text, item.cut?.omitted)
        }
        is Item.Notice -> Text(
            item.text,
            style = MaterialTheme.typography.bodySmall,
            color = if (item.tone == NoticeTone.WARN) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = pad.then(if (item.tone == NoticeTone.RECAP) Modifier.background(RECAP, RoundedCornerShape(8.dp)).padding(8.dp) else Modifier.padding(vertical = 4.dp)),
        )
        is Item.Compaction -> Column(pad) {
            val label = buildString {
                append(stringResource(R.string.okt_compacted))
                val parts = listOfNotNull(
                    item.trigger?.let { if (it == no.nyta.gjetrlive.core.CompactionTrigger.AUTO) "auto" else "manuelt" },
                    if (item.preTokens != null && item.postTokens != null) Words.tokens(item.preTokens!!) + " → " + Words.tokens(item.postTokens!!) else null,
                )
                if (parts.isNotEmpty()) append(" (" + parts.joinToString(", ") + ")")
            }
            HorizontalDivider()
            FoldHeader(label, open, toggle, muted = true)
            if (open) {
                val md = item.md.orNull
                if (md.isNullOrBlank()) Text(stringResource(R.string.okt_no_summary), style = MaterialTheme.typography.bodySmall)
                else MdBlock(memory, session, key, md, muted = true)
            }
            HorizontalDivider()
        }
        is Item.Shell -> Column(pad) {
            FoldHeader("! " + item.command, open, toggle, mono = true)
            if (open) {
                val out = listOfNotNull(item.stdout.orNull, item.stderr.takeIf { it.isNotBlank() }).joinToString("\n")
                FoldedOutput(out, item.cut?.omitted)
            }
        }
        is Item.Todo -> Column(pad) {
            val done = item.items.count { it.status == TodoStatus.COMPLETED }
            FoldHeader(stringResource(R.string.okt_todo, done, item.items.size), open, toggle)
            if (open) TodoList(item)
            if (open) TextButton(onClick = { onTodo(item) }) { Text(stringResource(R.string.okt_todo_open)) }
        }
        is Item.Asked -> AskedBlock(item, pad)
        is Item.Plan -> Column(pad) {
            Text(
                stringResource(R.string.okt_plan) + " · " + when (item.outcome) {
                    PlanOutcome.APPROVED -> stringResource(R.string.okt_plan_approved)
                    PlanOutcome.REJECTED -> stringResource(R.string.okt_plan_rejected)
                    PlanOutcome.PENDING -> stringResource(R.string.okt_plan_pending)
                },
                style = MaterialTheme.typography.labelMedium,
            )
            PlanText(memory, session, key, item.md)
            item.feedback?.let { Text(stringResource(R.string.okt_feedback, it), style = MaterialTheme.typography.bodySmall) }
        }
        is Item.Diff -> Column(pad) {
            FoldHeader(pluralStringResource(R.plurals.okt_diff, item.files.size, item.files.size), open, toggle)
            if (open) DiffBlock(item.unified, item.cut?.omitted)
        }
        is Item.Image -> Text(stringResource(R.string.okt_image, item.mediaType.substringAfter('/').uppercase()), style = MaterialTheme.typography.bodySmall, modifier = pad.padding(vertical = 8.dp))
    }
}

/** A plan in Markdown, folded past 20 lines. */
@Composable
fun PlanText(memory: SessionMemory, session: String, key: String, md: String) {
    var all by rememberSaveable(md) { mutableStateOf(false) }
    val cut = Fold.head(md, long = 20, shown = 20)
    MdBlock(memory, session, key + if (all || cut.hidden == 0) "" else "#head", if (all || cut.hidden == 0) md else cut.text)
    if (cut.hidden > 0) TextButton(onClick = { all = !all }) { Text(stringResource(if (all) R.string.okt_show_less else R.string.okt_show_whole_plan)) }
}

@Composable
private fun CutNote(omitted: Int) {
    Text(stringResource(R.string.okt_cut_on_host, omitted), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
fun FoldHeader(label: String, open: Boolean, toggle: () -> Unit, muted: Boolean = false, mono: Boolean = false) {
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(onClick = toggle), verticalAlignment = Alignment.CenterVertically) {
        Text(
            (if (open) "▾ " else "▸ ") + label,
            style = MaterialTheme.typography.bodyMedium,
            fontFamily = if (mono) FontFamily.Monospace else null,
            color = if (muted) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/** The group line (U37, U40): state · sentence · "N failed" in red, never cut. */
@Composable
private fun ToolGroupHeader(item: Item.Tools, open: Boolean, toggle: () -> Unit) {
    val failed = Words.failed(item.failed)
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(onClick = toggle).padding(horizontal = 12.dp)
            .then(if (item.state != no.nyta.gjetrlive.core.GroupState.SETTLED) Modifier.semantics { liveRegion = LiveRegionMode.Polite } else Modifier),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            (if (open) "▾ " else "▸ ") + Words.groupState(item.state, item.durationMs) + " · " + Words.groupSentence(item.counts),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
        )
        failed?.let { Text(" · $it", color = FAILED, style = MaterialTheme.typography.bodyMedium, maxLines = 1, softWrap = false) }
    }
}

private fun kindGlyph(kind: ToolKind) = when (kind) {
    ToolKind.READ -> "≡"
    ToolKind.SEARCH -> "⌕"
    ToolKind.EDIT -> "✎"
    ToolKind.WRITE -> "✚"
    ToolKind.COMMAND -> "$"
    ToolKind.WEB -> "⊕"
    ToolKind.AGENT -> "◎"
    ToolKind.TODO -> "☑"
    ToolKind.QUESTION -> "?"
    ToolKind.MCP -> "⚙"
    ToolKind.OTHER -> "•"
}

@Composable
private fun statusWord(s: ToolStatus): Pair<String, String> = when (s) {
    ToolStatus.DONE -> "✓" to stringResource(R.string.okt_status_done)
    ToolStatus.ERROR -> "✗" to stringResource(R.string.okt_status_error)
    ToolStatus.DECLINED -> "⊘" to stringResource(R.string.okt_status_declined)
    ToolStatus.UNKNOWN -> "?" to stringResource(R.string.okt_status_unknown)
    ToolStatus.LOST -> "∅" to stringResource(R.string.okt_status_lost)
    ToolStatus.RUNNING, ToolStatus.PENDING -> "⏳" to stringResource(R.string.okt_status_running)
}

/** One call under an open group (U43, U44): glyph, title, status and exit code; "Show output" for the tail. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun CallRow(memory: SessionMemory, session: String, turn: Turn, call: ToolCall, onCopy: (CopyRequest) -> Unit) {
    var output by rememberSaveable(turn.id, call.id) { mutableStateOf(false) }
    var raw by rememberSaveable(turn.id, call.id) { mutableStateOf(false) }
    val (glyph, word) = statusWord(call.status)
    Column(Modifier.fillMaxWidth().padding(start = 28.dp, end = 12.dp)) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 48.dp)
                .combinedClickable(
                    onClick = { if (call.output != null) output = !output else if (call.raw != null) raw = !raw },
                    onLongClick = { onCopy(CopyRequest(call.output ?: call.title, plainOnly = true)) },
                ),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(kindGlyph(call.kind), fontFamily = FontFamily.Monospace, modifier = Modifier.widthIn(min = 20.dp))
            Spacer(Modifier.width(6.dp))
            Text(call.title.ifBlank { call.name }, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            call.exitCode?.takeIf { it != 0 }?.let { Text(" $it ", style = MaterialTheme.typography.labelSmall, color = FAILED) }
            Text(glyph, color = if (call.status == ToolStatus.ERROR) FAILED else Color.Unspecified, modifier = Modifier.semantics { contentDescription = word })
        }
        if (call.output != null) {
            TextButton(onClick = { output = !output }) { Text(stringResource(if (output) R.string.okt_hide_output else R.string.okt_show_output)) }
            if (output) FoldedOutput(call.output!!, call.outputCut?.omitted)
        }
        if (raw && call.raw != null) MonoText(call.raw!!)
        call.subagent?.let { sub ->
            Column(Modifier.padding(start = 26.dp, bottom = 4.dp)) {
                Text(
                    listOfNotNull(sub.label, sub.latest, stringResource(R.string.okt_subagent_calls, sub.calls)).joinToString(" · "),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                sub.reportMd?.let { MdBlock(memory, session, "${turn.id}/${call.id}/report", it) }
            }
        }
    }
}

/** "Created/Edited/Deleted `path`" +N −M; a tap copies the path (U39). */
@Composable
private fun ChangeRow(item: Item.Change) {
    val context = LocalContext.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    val copied = stringResource(R.string.okt_path_copied)
    val (glyph, word) = statusWord(item.status)
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable { scope.launch { copy(clipboard, context, item.path, toast = copied) } }.padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(Words.changeVerb(item.op) + " ", style = MaterialTheme.typography.bodyMedium)
        Text(item.path, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.MiddleEllipsis, modifier = Modifier.weight(1f))
        item.added?.let { Text(" +$it", color = Color(0xFF2E7D32), style = MaterialTheme.typography.labelMedium) }
        item.removed?.let { Text(" −$it", color = FAILED, style = MaterialTheme.typography.labelMedium) }
        if (item.status != ToolStatus.DONE) Text(" $glyph", modifier = Modifier.semantics { contentDescription = word })
    }
}

/** "Sources (3)" with links that open in Custom Tabs. */
@Composable
private fun SourcesRow(item: Item.Sources) {
    var open by rememberSaveable(item.key) { mutableStateOf(false) }
    val links = rememberLinkHandler()
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp)) {
        FoldHeader(stringResource(R.string.okt_sources, item.links.size) + (item.query?.let { " · $it" } ?: ""), open, { open = !open })
        if (open) for (l in item.links) {
            Text(
                l.title?.takeIf { it.isNotBlank() } ?: l.url,
                color = MaterialTheme.colorScheme.primary,
                textDecoration = TextDecoration.Underline,
                style = MaterialTheme.typography.bodySmall,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable { links.openUri(l.url) }.padding(vertical = 12.dp),
            )
        }
    }
}

@Composable
fun TodoList(todo: Item.Todo) {
    todo.explanation?.takeIf { it.isNotBlank() }?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
    for (e in todo.items) {
        val (box, word) = when (e.status) {
            TodoStatus.COMPLETED -> "☑" to stringResource(R.string.okt_todo_done)
            TodoStatus.IN_PROGRESS -> "◐" to stringResource(R.string.okt_todo_doing)
            TodoStatus.PENDING -> "☐" to stringResource(R.string.okt_todo_pending)
        }
        Row(Modifier.padding(vertical = 2.dp)) {
            Text(box, modifier = Modifier.semantics { contentDescription = word })
            Spacer(Modifier.width(8.dp))
            Text(
                e.text,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = if (e.status == TodoStatus.IN_PROGRESS) FontWeight.SemiBold else null,
                textDecoration = if (e.status == TodoStatus.COMPLETED) TextDecoration.LineThrough else null,
            )
        }
    }
}

/** An answered question (U115 in the timeline): the chosen answer bold, the rest muted, "Question dismissed". */
@Composable
private fun AskedBlock(item: Item.Asked, modifier: Modifier) {
    Column(modifier.padding(vertical = 4.dp)) {
        if (item.dismissed) Text(stringResource(R.string.okt_question_dismissed), style = MaterialTheme.typography.labelMedium)
        for (q in item.questions) {
            q.header?.let { Text(it, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            Text(q.question, style = MaterialTheme.typography.bodyMedium)
            for (o in q.options) {
                val chosen = o in q.chosen
                Text(
                    (if (chosen) "● " else "○ ") + o,
                    fontWeight = if (chosen) FontWeight.Bold else null,
                    color = if (chosen) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            q.other?.let { Text("● $it", fontWeight = FontWeight.Bold, style = MaterialTheme.typography.bodySmall) }
        }
    }
}

/** The turn foot (U30, U65): worked, time, waited, background agents; "Stopped"; a failure in red. */
@Composable
fun TurnFoot(turn: Turn) {
    val text = Words.foot(turn)
    if (text.isEmpty()) return
    Text(
        text,
        style = MaterialTheme.typography.labelSmall,
        color = if (turn.outcome == TurnOutcome.FAILED) FAILED else MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp)
            .then(if (turn.live) Modifier.semantics { liveRegion = LiveRegionMode.Polite } else Modifier),
    )
}

/** "N more calls" past the 200 the host sends in a group. */
@Composable
fun MoreCalls(n: Int) {
    Text(stringResource(R.string.okt_more_calls, n), style = MaterialTheme.typography.labelSmall, modifier = Modifier.padding(start = 40.dp, top = 4.dp, bottom = 4.dp))
}
