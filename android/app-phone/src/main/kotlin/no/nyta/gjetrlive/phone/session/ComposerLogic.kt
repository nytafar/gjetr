// What the write field's button does, and what the waiting card can offer (spec 05, 6.6-6.7, U97),
// as pure functions with tests.
package no.nyta.gjetrlive.phone.session

import no.nyta.gjetrlive.core.AnswerableNow
import no.nyta.gjetrlive.core.CodexDecision
import no.nyta.gjetrlive.core.Earlier
import no.nyta.gjetrlive.core.Item
import no.nyta.gjetrlive.core.PendingRequest
import no.nyta.gjetrlive.core.PromptWhen
import no.nyta.gjetrlive.core.SessionAgent
import no.nyta.gjetrlive.core.SessionView
import no.nyta.gjetrlive.core.Term
import no.nyta.gjetrlive.core.TermAttention
import no.nyta.gjetrlive.core.TodoStatus

enum class SendMode {
    /** idle/done: «Send» (`now`). */
    SEND,
    /** working: "Steer" (`steer`), taken in at the next step. */
    STEER,
    /** Managed Codex before its first message: «Start» (`now`). */
    START,
    /** The waiting card hides the field. */
    BLOCKED,
    /** Nothing to send to; [Composer.why] says why. */
    OFF,
}

data class Composer(val mode: SendMode, val why: String? = null) {
    val whenTo: PromptWhen? get() = when (mode) {
        SendMode.SEND, SendMode.START -> PromptWhen.NOW
        SendMode.STEER -> PromptWhen.STEER
        else -> null
    }

    /** Stop stands beside the button while the agent works. */
    val canStop: Boolean get() = mode == SendMode.STEER

    companion object {
        fun of(term: Term?, view: SessionView?, linkUp: Boolean): Composer = when {
            !linkUp -> Composer(SendMode.OFF, "Not connected to the host")
            view == null -> Composer(SendMode.OFF, "The session is not open")
            view.pending != null -> Composer(SendMode.BLOCKED)
            term == null -> Composer(SendMode.OFF, "The agent is gone")
            term.attention == TermAttention.BLOCKED -> Composer(SendMode.BLOCKED)
            view.agent == SessionAgent.CODEX && view.turns.isEmpty() && view.earlier == Earlier.Count(0) -> Composer(SendMode.START)
            term.attention == TermAttention.WORKING -> Composer(SendMode.STEER)
            else -> Composer(SendMode.SEND)
        }
    }
}

/** What became of an answer (card or notification), from the host's reply (spec 05, 4.3, 4.8). */
sealed interface AnswerResult {
    /** It went to the agent; [what] says what in words ("Allow (accept)"), when the host said. */
    data class Sent(val what: String?) : AnswerResult
    /** Someone answered first, or the request is no longer the one waiting: already answered. */
    data object Gone : AnswerResult
    /** Not sent; [why] is the host's reason, when it gave one. */
    data class Failed(val why: String?) : AnswerResult

    companion object {
        /** `session.answered`: sent only when ok; `gone` is already answered; anything else failed. */
        fun of(m: no.nyta.gjetrlive.core.HostMessage.SessionAnswered): AnswerResult = when {
            m.outcome == no.nyta.gjetrlive.core.AnswerOutcome.GONE -> Gone
            m.ok -> Sent(m.sent)
            else -> Failed(m.error ?: m.outcome?.name?.lowercase())
        }

        /** An `error` reply: `request-gone` is already answered; the rest failed with the host's message. */
        fun of(e: no.nyta.gjetrlive.core.RequestException): AnswerResult =
            if (e.code == "request-gone") Gone else Failed(e.message?.takeIf { it.isNotBlank() } ?: e.code)
    }
}

/** A button on the waiting card. */
data class CardAction(val label: String, val decision: CodexDecision? = null, val trust: Boolean = false, val primary: Boolean = false)

object WaitingCards {
    /**
     * The answer buttons for [p] in phase 2: Codex command approvals, each only when the request's `decisions`
     * has it (Allow, Always allow, Allow for this session, and one Deny: `decline`, or `cancel` when that is the
     * only no) and trust (Trust the folder). Empty when the card only shows.
     */
    fun actions(p: PendingRequest): List<CardAction> {
        if (p.answerable.now != AnswerableNow.YES) return emptyList()
        return when (p) {
            is PendingRequest.CodexCommand -> buildList {
                if (CodexDecision.ACCEPT in p.decisions) add(CardAction("Allow", CodexDecision.ACCEPT, primary = true))
                if (CodexDecision.ACCEPT_ALWAYS in p.decisions) add(CardAction("Always allow", CodexDecision.ACCEPT_ALWAYS))
                if (CodexDecision.ACCEPT_FOR_SESSION in p.decisions) add(CardAction("Allow for this session", CodexDecision.ACCEPT_FOR_SESSION))
                when {
                    CodexDecision.DECLINE in p.decisions -> add(CardAction("Deny", CodexDecision.DECLINE))
                    CodexDecision.CANCEL in p.decisions -> add(CardAction("Deny and stop", CodexDecision.CANCEL))
                }
            }
            is PendingRequest.Trust -> listOf(CardAction("Trust the folder", trust = true, primary = true))
            else -> emptyList()
        }
    }

    /** One line for the folded strip (U123) and the notification: "Waiting for you: …". */
    fun summary(p: PendingRequest): String = when (p) {
        is PendingRequest.CodexCommand -> "run ${p.command.lineSequence().firstOrNull().orEmpty()}"
        is PendingRequest.Trust -> "trust ${p.folder}"
        is PendingRequest.Question -> p.questions.firstOrNull()?.question ?: "Claude asks you something"
        is PendingRequest.Permission -> "${p.tool}: ${p.title}"
        is PendingRequest.Plan -> "approve the plan"
        is PendingRequest.Other -> p.msg ?: p.label
    }

    /** What the Codex card says about where its answer is (U70). */
    fun codexState(p: PendingRequest.CodexCommand): String? = when (p.state) {
        no.nyta.gjetrlive.core.CodexRequestState.OPEN -> null
        no.nyta.gjetrlive.core.CodexRequestState.SENT -> "Sent, waiting for Codex"
        no.nyta.gjetrlive.core.CodexRequestState.UNCERTAIN -> "Checking…"
        no.nyta.gjetrlive.core.CodexRequestState.CARRIED -> "Answered elsewhere"
    }
}

/** The to-do chip over the field (U46): the newest list, «3/5» and the current item. */
data class TodoSummary(val done: Int, val total: Int, val current: String?, val list: Item.Todo)

fun currentTodo(view: SessionView?): TodoSummary? {
    val todo = view?.turns?.asReversed()?.firstNotNullOfOrNull { t -> t.items.lastOrNull { it is Item.Todo } as Item.Todo? } ?: return null
    if (todo.items.isEmpty()) return null
    val done = todo.items.count { it.status == TodoStatus.COMPLETED }
    val current = todo.items.firstOrNull { it.status == TodoStatus.IN_PROGRESS }?.text ?: todo.items.firstOrNull { it.status == TodoStatus.PENDING }?.text
    return TodoSummary(done, todo.items.size, current, todo)
}
