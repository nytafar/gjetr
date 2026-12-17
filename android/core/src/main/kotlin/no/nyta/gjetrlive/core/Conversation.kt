// What the phone itself still reads of the session model (spec 05, 4.3-4.4): the agent kind, a pending
// request and the answers to it, and a terminal's waiting request. The turns, the session info and the
// prompt rows are the pages' (protocol 3 hands them the session unopened). Written by hand from
// packages/conversation (zod, the source of truth); fixtures/protocol checks it.
@file:OptIn(ExperimentalSerializationApi::class)

package no.nyta.gjetrlive.core

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonClassDiscriminator

private fun requireMax(name: String, value: String, max: Int) = require(value.length <= max) { "$name must be at most $max characters" }
private fun requireMaxSize(name: String, list: Collection<*>, max: Int) = require(list.size <= max) { "$name must have at most $max entries" }
private fun requireNonNegative(name: String, value: Long?) = value?.let { require(it >= 0) { "$name must be >= 0" } }

/** How much of a long text was left out. */
@Serializable
data class Cut(@Serializable(with = StrictInt::class) val omitted: Int) {
    init { require(omitted > 0) { "omitted must be > 0" } }
}

// ---------- session info (4.2) ----------

@Serializable
enum class SessionAgent {
    @SerialName("claude-code") CLAUDE_CODE,
    @SerialName("codex") CODEX;

    val wire: String get() = serializer().descriptor.getElementName(ordinal)
}

// ---------- pending request and answers (4.3) ----------

@Serializable
enum class AnswerableNow {
    /** Answerable from here now. */
    @SerialName("yes") YES,
    /** Only in the terminal, never from here. */
    @SerialName("terminal") TERMINAL,
    /** Answers come in phase 3. */
    @SerialName("later") LATER,
}

@Serializable
data class Answerable(
    val now: AnswerableNow,
    val why: String? = null,
    /** False when "Require a tap to approve" is on. */
    @Serializable(with = StrictBoolean::class) val voice: Boolean,
)

@Serializable
data class QuestionOption(
    val label: String,
    val description: String? = null,
    @Serializable(with = StrictBoolean::class) val recommended: Boolean? = null,
)

@Serializable
data class PendingQuestion(
    val header: String? = null,
    val question: String,
    @Serializable(with = StrictBoolean::class) val multiSelect: Boolean,
    val options: List<QuestionOption>,
)

@Serializable
enum class PermitOption { @SerialName("allow") ALLOW, @SerialName("allow-always") ALLOW_ALWAYS, @SerialName("deny") DENY }

@Serializable
data class PermissionOption(val id: PermitOption, val label: String)

/**
 * A command approval's answer. ACCEPT_ALWAYS: "Always allow", Codex's exec policy amendment (the card's
 * `amendment`). DECLINE: no, the turn goes on; CANCEL: no, and the turn stops.
 */
@Serializable
enum class CodexDecision {
    @SerialName("accept") ACCEPT,
    @SerialName("acceptForSession") ACCEPT_FOR_SESSION,
    @SerialName("acceptWithExecpolicyAmendment") ACCEPT_ALWAYS,
    @SerialName("decline") DECLINE,
    @SerialName("cancel") CANCEL,
}

@Serializable
enum class CodexRequestState { @SerialName("open") OPEN, @SerialName("sent") SENT, @SerialName("uncertain") UNCERTAIN, @SerialName("carried") CARRIED }

/** What the agent waits for (the waiting card). [id] is stable while the request is the same. */
@Serializable
@JsonClassDiscriminator("kind")
sealed interface PendingRequest {
    val id: String
    val answerable: Answerable

    @Serializable @SerialName("question")
    data class Question(
        override val id: String,
        override val answerable: Answerable,
        val questions: List<PendingQuestion>,
        @Serializable(with = StrictBoolean::class) val allowOther: Boolean,
    ) : PendingRequest {
        init { requireId("id", id) }
    }

    @Serializable @SerialName("permission")
    data class Permission(
        override val id: String,
        override val answerable: Answerable,
        val tool: String,
        val title: String,
        val command: String? = null,
        val path: String? = null,
        val body: String? = null,
        val bodyCut: Cut? = null,
        val reason: String? = null,
        val options: List<PermissionOption>,
    ) : PendingRequest {
        init { requireId("id", id) }
    }

    @Serializable @SerialName("plan")
    data class Plan(
        override val id: String,
        override val answerable: Answerable,
        val md: String,
        val cut: Cut? = null,
        val slug: String? = null,
    ) : PendingRequest {
        init { requireId("id", id) }
    }

    @Serializable @SerialName("trust")
    data class Trust(override val id: String, override val answerable: Answerable, val folder: String) : PendingRequest {
        init { requireId("id", id) }
    }

    @Serializable @SerialName("codex-command")
    data class CodexCommand(
        override val id: String,
        override val answerable: Answerable,
        val command: String,
        val cwd: String,
        val reason: String? = null,
        val decisions: List<CodexDecision>,
        /** What "Always allow" allows from now on: the command prefix Codex adds to its policy. */
        val amendment: String? = null,
        val state: CodexRequestState,
    ) : PendingRequest {
        init { requireId("id", id) }
    }

    @Serializable @SerialName("other")
    data class Other(
        override val id: String,
        override val answerable: Answerable,
        val label: String,
        val msg: String? = null,
    ) : PendingRequest {
        init { requireId("id", id) }
    }
}

@Serializable
data class ChosenAnswer(val chosen: List<String>, val other: String? = null)

@Serializable
enum class PlanDecision { @SerialName("approve") APPROVE, @SerialName("approve-auto") APPROVE_AUTO, @SerialName("revise") REVISE }

/** An answer to a [PendingRequest] (`session.answer`). */
@Serializable
@JsonClassDiscriminator("t")
sealed interface WaitingAnswer {
    @Serializable @SerialName("choose")
    data class Choose(val answers: List<ChosenAnswer>) : WaitingAnswer

    @Serializable @SerialName("permit")
    data class Permit(val option: PermitOption, val feedback: String? = null) : WaitingAnswer

    @Serializable @SerialName("plan")
    data class Plan(val decision: PlanDecision, val feedback: String? = null) : WaitingAnswer

    @Serializable @SerialName("trust")
    data object Trust : WaitingAnswer

    @Serializable @SerialName("codex")
    data class Codex(val decision: CodexDecision) : WaitingAnswer

    @Serializable @SerialName("dismiss")
    data object Dismiss : WaitingAnswer
}

// ---------- prompt rows (4.4) ----------

/** `Term.request`: the waiting request in short, for the agent list and the notification (spec 05, 4.8). */
@Serializable
data class TermRequest(
    val id: String,
    val kind: RequestKind,
    val summary: String,
    @Serializable(with = StrictBoolean::class) val decidable: Boolean,
) {
    init { requireId("id", id) }
}

@Serializable
enum class RequestKind {
    @SerialName("question") QUESTION,
    @SerialName("permission") PERMISSION,
    @SerialName("plan") PLAN,
    @SerialName("trust") TRUST,
    @SerialName("codex-command") CODEX_COMMAND,
    @SerialName("other") OTHER,
}
