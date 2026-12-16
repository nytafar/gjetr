// The waiting card (spec 05, 6.6): it takes the write field's place while the agent waits, at most half
// the height, its content folding rather than scrolling. Phase 2 answers Codex command approvals (Tillat,
// Avslå, "Always allow" with the rule it adds and "Allow for this session" when announced) and trust ("Trust the folder"); Claude's question, permission and
// plan are shown with "Open terminal". "Open terminal" is always there (U119). The card shows what was
// sent and goes away on the host's proof (a new pending), not on the tap. It folds to a strip (U123).
package no.nyta.gjetrlive.phone.session

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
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
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.core.AnswerableNow
import no.nyta.gjetrlive.core.PendingRequest
import no.nyta.gjetrlive.core.RequestException
import no.nyta.gjetrlive.core.Sessions
import no.nyta.gjetrlive.core.WaitingAnswer
import no.nyta.gjetrlive.phone.R

private val WAITING = androidx.compose.ui.graphics.Color(0xFFE8710A)

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun WaitingCard(
    memory: SessionMemory,
    sessionKey: String,
    session: Sessions.Session,
    pending: PendingRequest,
    maxHeight: Dp,
    onOpenTerminal: () -> Unit,
    onPlan: (String) -> Unit,
) {
    val scope = rememberCoroutineScope()
    var folded by rememberSaveable(pending.id) { mutableStateOf(false) }
    var sending by rememberSaveable(pending.id) { mutableStateOf(false) }
    var sent by rememberSaveable(pending.id) { mutableStateOf<String?>(null) }
    var error by rememberSaveable(pending.id) { mutableStateOf<String?>(null) }
    val gone = stringResource(R.string.okt_request_gone)
    val failed = stringResource(R.string.okt_answer_failed)

    fun answer(a: WaitingAnswer, label: String) {
        if (sending) return
        sending = true
        error = null
        scope.launch {
            val result = try {
                AnswerResult.of(session.answer(pending.id, a))
            } catch (e: CancellationException) {
                throw e
            } catch (e: RequestException) {
                AnswerResult.of(e)
            } finally {
                sending = false
            }
            // "Sent" only for an answer that went; gone and failures say so instead.
            when (result) {
                is AnswerResult.Sent -> sent = result.what ?: label
                AnswerResult.Gone -> error = gone
                is AnswerResult.Failed -> error = result.why?.let { "$failed: $it" } ?: failed
            }
        }
    }

    Surface(
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        shape = MaterialTheme.shapes.medium,
        tonalElevation = 2.dp,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp).semantics { liveRegion = LiveRegionMode.Polite },
    ) {
        if (folded) {
            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable { folded = false }.padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    stringResource(R.string.okt_waiting_strip, WaitingCards.summary(pending)) + " ▴",
                    color = WAITING,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
            return@Surface
        }
        Column(Modifier.heightIn(max = maxHeight).padding(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.okt_waiting), color = WAITING, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                TextButton(onClick = { folded = true }) { Text(stringResource(R.string.okt_fold) + " ▾") }
            }
            // No scrolling inside the card (no scroll trap): a long plan folds to 20 lines and opens in a sheet.
            Column(Modifier.weight(1f, fill = false)) {
                CardBody(memory, sessionKey, pending, onPlan)
            }
            val why = pending.answerable.why
            when (pending.answerable.now) {
                AnswerableNow.YES -> Unit
                AnswerableNow.LATER -> Text(why ?: stringResource(R.string.okt_answer_in_terminal), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                AnswerableNow.TERMINAL -> Text(why ?: stringResource(R.string.okt_answer_only_terminal), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            (pending as? PendingRequest.CodexCommand)?.let { c -> WaitingCards.codexState(c)?.let { Text(it, style = MaterialTheme.typography.bodySmall) } }
            if (sending) Text(stringResource(R.string.okt_sending_answer), style = MaterialTheme.typography.bodySmall)
            sent?.let { Text(stringResource(R.string.okt_sent_answer, it), style = MaterialTheme.typography.bodySmall) }
            error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 8.dp)) {
                for (a in WaitingCards.actions(pending)) {
                    val answer = when {
                        a.trust -> WaitingAnswer.Trust
                        a.decision != null -> WaitingAnswer.Codex(a.decision)
                        else -> null
                    } ?: continue
                    val label = actionLabel(a)
                    if (a.primary) Button(onClick = { answer(answer, label) }, enabled = !sending) { Text(label) }
                    else OutlinedButton(onClick = { answer(answer, label) }, enabled = !sending) { Text(label) }
                }
                TextButton(onClick = onOpenTerminal) { Text(stringResource(R.string.okt_open_terminal)) }
            }
        }
    }
}

@Composable
private fun actionLabel(a: CardAction): String = when {
    a.trust -> stringResource(R.string.okt_trust)
    a.decision == no.nyta.gjetrlive.core.CodexDecision.ACCEPT -> stringResource(R.string.okt_allow)
    a.decision == no.nyta.gjetrlive.core.CodexDecision.ACCEPT_FOR_SESSION -> stringResource(R.string.okt_allow_session)
    a.decision == no.nyta.gjetrlive.core.CodexDecision.ACCEPT_ALWAYS -> stringResource(R.string.okt_allow_always)
    a.decision == no.nyta.gjetrlive.core.CodexDecision.DECLINE -> stringResource(R.string.okt_deny)
    a.decision == no.nyta.gjetrlive.core.CodexDecision.CANCEL -> stringResource(R.string.okt_deny_stop)
    else -> a.label
}

@Composable
private fun CardBody(memory: SessionMemory, sessionKey: String, p: PendingRequest, onPlan: (String) -> Unit) {
    val small = MaterialTheme.typography.bodySmall
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    when (p) {
        is PendingRequest.CodexCommand -> {
            Text(stringResource(R.string.okt_codex_runs), style = small, color = muted)
            MonoText(p.command)
            Text(p.cwd, style = small, color = muted, fontFamily = FontFamily.Monospace)
            p.reason?.let { Text(it, style = small) }
            p.amendment?.let {
                Text(stringResource(R.string.okt_allow_always_adds), style = small, color = muted)
                MonoText(it)
            }
        }
        is PendingRequest.Trust -> {
            Text(stringResource(R.string.okt_trust_question), style = MaterialTheme.typography.bodyMedium)
            Text(p.folder, fontFamily = FontFamily.Monospace, style = small)
        }
        is PendingRequest.Question -> for (q in p.questions) {
            q.header?.let { Text(it, style = MaterialTheme.typography.labelSmall, color = muted) }
            Text(q.question, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
            if (q.multiSelect) Text(stringResource(R.string.okt_multi_select), style = small, color = muted)
            for (o in q.options) {
                Column(Modifier.padding(vertical = 4.dp)) {
                    Row {
                        Text("○ " + o.label, style = MaterialTheme.typography.bodyMedium)
                        if (o.recommended == true) Text("  " + stringResource(R.string.okt_recommended), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
                    }
                    o.description?.let { Text(it, style = small, color = muted, modifier = Modifier.padding(start = 16.dp)) }
                }
            }
            if (p.allowOther) Text(stringResource(R.string.okt_or_own_answer), style = small, color = muted)
        }
        is PendingRequest.Permission -> {
            Text(p.tool, style = MaterialTheme.typography.labelMedium)
            Text(p.title, style = MaterialTheme.typography.bodyMedium)
            p.command?.let { MonoText(it) }
            p.path?.let { Text(it, fontFamily = FontFamily.Monospace, style = small) }
            p.body?.let { MonoText(it) }
            p.reason?.let { Text(it, style = small, color = muted) }
            if (p.options.isNotEmpty()) Text(p.options.joinToString(" · ") { it.label }, style = small, color = muted)
        }
        is PendingRequest.Plan -> {
            val cut = Fold.head(p.md, long = 20, shown = 20)
            MdBlock(memory, sessionKey, "pending/${p.id}", if (cut.hidden > 0) cut.text else p.md)
            if (cut.hidden > 0) TextButton(onClick = { onPlan(p.md) }) { Text(stringResource(R.string.okt_show_whole_plan)) }
        }
        is PendingRequest.Other -> {
            Text(p.label, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
            p.msg?.let { Text(it, style = small) }
        }
    }
}
