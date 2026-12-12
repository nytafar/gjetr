package no.nyta.gjetrlive.phone.session

import kotlinx.coroutines.runBlocking
import no.nyta.gjetrlive.core.Answerable
import no.nyta.gjetrlive.core.AnswerOutcome
import no.nyta.gjetrlive.core.HostMessage
import no.nyta.gjetrlive.core.RequestException
import no.nyta.gjetrlive.core.AnswerableNow
import no.nyta.gjetrlive.core.CodexDecision
import no.nyta.gjetrlive.core.CodexRequestState
import no.nyta.gjetrlive.core.Earlier
import no.nyta.gjetrlive.core.GroupState
import no.nyta.gjetrlive.core.Item
import no.nyta.gjetrlive.core.Opt
import no.nyta.gjetrlive.core.PendingRequest
import no.nyta.gjetrlive.core.Picker
import no.nyta.gjetrlive.core.PromptWhen
import no.nyta.gjetrlive.core.SessionAgent
import no.nyta.gjetrlive.core.SessionInfo
import no.nyta.gjetrlive.core.SessionView
import no.nyta.gjetrlive.core.Term
import no.nyta.gjetrlive.core.TermAttention
import no.nyta.gjetrlive.core.TodoEntry
import no.nyta.gjetrlive.core.TodoStatus
import no.nyta.gjetrlive.core.ToolCall
import no.nyta.gjetrlive.core.ToolKind
import no.nyta.gjetrlive.core.ToolStatus
import no.nyta.gjetrlive.core.Turn
import no.nyta.gjetrlive.core.TurnPrompt
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionLogicTest {
    private val picker = Picker(Opt.Null, options = emptyList(), scopes = emptyList(), enabled = false)
    private val info = SessionInfo(SessionAgent.CODEX, cwd = "/x", model = picker, effort = Opt.Null, mode = picker)

    private fun view(vararg turns: Turn, earlier: Earlier = Earlier.Count(0), pending: PendingRequest? = null, agent: SessionAgent = SessionAgent.CODEX) =
        SessionView("codex:t", "t1", agent, 1, info, turns.toList(), earlier, pending, emptyList(), null)

    private fun turn(id: String, vararg items: Item, prompt: String? = "hei") =
        Turn(id, 1, prompt?.let { Opt.Some(TurnPrompt(it)) } ?: Opt.Null, items.toList(), live = false)

    private val call = ToolCall("c1", ToolKind.COMMAND, "shell", "ls", ToolStatus.DONE)
    private fun tools(key: String, state: GroupState) = Item.Tools(key, state, mapOf(ToolKind.COMMAND to 1), failed = 0, calls = listOf(call), more = 3)
    private fun todo(key: String) = Item.Todo(key, items = listOf(TodoEntry("a", TodoStatus.COMPLETED), TodoEntry("b", TodoStatus.IN_PROGRESS), TodoEntry("c", TodoStatus.PENDING)))

    @Test
    fun `running groups open with their calls, settled ones fold, the reader's choice wins`() {
        val v = view(turn("a", tools("g1", GroupState.SETTLED), tools("g2", GroupState.RUNNING)))
        val rows = SessionRows.build(v, emptyMap())
        assertEquals(
            listOf("Header", "Prompt", "Entry", "Entry", "Call", "More", "Foot"),
            rows.map { it::class.simpleName },
        )
        val opened = SessionRows.build(v, mapOf("a/g1" to true, "a/g2" to false))
        assertEquals(listOf("Header", "Prompt", "Entry", "Call", "More", "Entry", "Foot"), opened.map { it::class.simpleName })
        assertEquals(rows.size, rows.map { it.key }.toSet().size)
    }

    @Test
    fun `only the newest to-do is open, empty thinking is not drawn, load earlier shows when more`() {
        val v = view(turn("a", todo("t1")), turn("b", todo("t2"), Item.Thinking("th", Opt.Null)), earlier = Earlier.Count(4))
        val rows = SessionRows.build(v, emptyMap())
        val entries = rows.filterIsInstance<SessionRow.Entry>()
        assertEquals(listOf("t1" to false, "t2" to true), entries.map { it.item.key to it.open })
        assertEquals(SessionRow.LoadEarlier(4), rows[1])
        assertFalse(SessionRows.build(view(turn("a")), emptyMap()).any { it is SessionRow.LoadEarlier })
    }

    @Test
    fun `words`() {
        assertEquals("Leste 3 filer, kjørte 1 kommando", Words.groupSentence(mapOf(ToolKind.COMMAND to 1, ToolKind.READ to 3)))
        assertEquals("1 m 18 s", Words.duration(78_000))
        assertEquals("2 t 5 m", Words.duration(7_500_000))
        assertEquals("23k / 1M · 2 %", Words.context(23_400, 1_000_000))
        assertEquals("950", Words.context(950, null))
        assertEquals("Tittel", Words.firstLine("\n  Tittel  \nresten"))
        assertEquals("Overskrift\nfet og kode og lenke", Words.plain("## Overskrift\n**fet** og `kode` og [lenke](https://x.no)"))
        assertNull(Words.failed(0))
    }

    @Test
    fun `folds`() {
        val long = (1..40).joinToString("\n") { "l$it" }
        val tail = Fold.tail(long)
        assertEquals(20, tail.hidden)
        assertTrue(tail.text.startsWith("l21"))
        val head = Fold.head(long)
        assertTrue(head.text.startsWith("l1\n"))
        assertEquals(0, Fold.tail("kort").hidden)
        assertEquals(100, Fold.prompt("x".repeat(1000)).hidden)
    }

    @Test
    fun `diffs split per file with counts`() {
        val d = "diff --git a/x.kt b/x.kt\n--- a/x.kt\n+++ b/x.kt\n@@\n-a\n+b\n+c\ndiff --git a/y.kt b/y.kt\n--- /dev/null\n+++ b/y.kt\n+ny\n"
        val files = Diffs.split(d)
        assertEquals(listOf("x.kt" to (2 to 1), "y.kt" to (1 to 0)), files.map { it.name to (it.added to it.removed) })
    }

    private fun term(a: TermAttention) = Term(addr = "t1", machine = "m", isAgent = true, cwd = "/", attention = a, turn = 1, pinned = false)

    @Test
    fun `the write field follows the agent`() {
        assertEquals(SendMode.START, Composer.of(term(TermAttention.IDLE), view(), true).mode)
        val v = view(turn("a"))
        assertEquals(PromptWhen.NOW, Composer.of(term(TermAttention.IDLE), v, true).whenTo)
        assertEquals(PromptWhen.STEER, Composer.of(term(TermAttention.WORKING), v, true).whenTo)
        assertTrue(Composer.of(term(TermAttention.WORKING), v, true).canStop)
        assertEquals(SendMode.BLOCKED, Composer.of(term(TermAttention.BLOCKED), v, true).mode)
        assertEquals(SendMode.OFF, Composer.of(term(TermAttention.IDLE), v, false).mode)
    }

    @Test
    fun `codex approval buttons, accept for session only when offered`() {
        val yes = Answerable(AnswerableNow.YES, voice = true)
        val cmd = PendingRequest.CodexCommand("r", yes, "npm test", "/x", decisions = listOf(CodexDecision.ACCEPT, CodexDecision.DECLINE), state = CodexRequestState.OPEN)
        assertEquals(listOf(CodexDecision.ACCEPT, CodexDecision.DECLINE), WaitingCards.actions(cmd).map { it.decision })
        val all = cmd.copy(decisions = CodexDecision.entries)
        assertEquals(4, WaitingCards.actions(all).size)
        // No decline offered (an untested Codex): Avslå is cancel. Nothing offered: no button for it.
        val cancelOnly = cmd.copy(decisions = listOf(CodexDecision.ACCEPT, CodexDecision.CANCEL))
        assertEquals(listOf(CodexDecision.ACCEPT, CodexDecision.CANCEL), WaitingCards.actions(cancelOnly).map { it.decision })
        assertEquals(listOf(CodexDecision.ACCEPT), WaitingCards.actions(cmd.copy(decisions = listOf(CodexDecision.ACCEPT))).map { it.decision })
        // Codex 0.174 (recorded): accept, the exec policy amendment, cancel; the host adds decline.
        val real = cmd.copy(decisions = listOf(CodexDecision.ACCEPT, CodexDecision.ACCEPT_ALWAYS, CodexDecision.DECLINE), amendment = "/usr/bin/bash -lc 'npm test'")
        assertEquals(listOf("Tillat", "Tillat alltid", "Avslå"), WaitingCards.actions(real).map { it.label })
        assertEquals(emptyList<CardAction>(), WaitingCards.actions(cmd.copy(answerable = Answerable(AnswerableNow.TERMINAL, voice = false))))
        assertEquals("kjør npm test", WaitingCards.summary(cmd))
    }

    @Test
    fun `an answer is «Sendt» only when the host sent it`() {
        val answered = { ok: Boolean, outcome: AnswerOutcome?, error: String? -> HostMessage.SessionAnswered("r", ok, sent = "Tillat (accept)".takeIf { ok }, outcome = outcome, error = error) }
        assertEquals(AnswerResult.Sent("Tillat (accept)"), AnswerResult.of(answered(true, AnswerOutcome.SENT, null)))
        assertEquals(AnswerResult.Gone, AnswerResult.of(answered(false, AnswerOutcome.GONE, "Allerede besvart")))
        assertEquals(AnswerResult.Failed("Lenka falt"), AnswerResult.of(answered(false, AnswerOutcome.UNCERTAIN, "Lenka falt")))
        assertEquals(AnswerResult.Failed("refused"), AnswerResult.of(answered(false, AnswerOutcome.REFUSED, null)))
        assertEquals(AnswerResult.Gone, AnswerResult.of(RequestException("request-gone", "Allerede besvart")))
        assertEquals(AnswerResult.Failed("Lenka til Codex er nede"), AnswerResult.of(RequestException("unavailable", "Lenka til Codex er nede")))
        assertEquals(AnswerResult.Failed("tap-required"), AnswerResult.of(RequestException("tap-required", "")))
    }

    @Test
    fun `the to-do chip shows the newest list`() {
        val s = currentTodo(view(turn("a", todo("t1"))))!!
        assertEquals(1 to 3, s.done to s.total)
        assertEquals("b", s.current)
    }

    @Test
    fun `markdown is parsed off the caller's thread and once per text`() = runBlocking {
        val threads = mutableSetOf<String>()
        val cache = MarkdownCache(parse = { md ->
            threads += Thread.currentThread().name
            com.mikepenz.markdown.model.parseMarkdown(md)
        })
        val caller = Thread.currentThread().name
        cache.fill("s", listOf("a" to "# A", "b" to "B"))
        cache.fill("s", listOf("a" to "# A"))
        assertEquals(2, cache.parses)
        assertFalse(caller in threads)
        assertNotEquals(null, cache.get(cache.key("s", "a", "# A")))
    }
}
