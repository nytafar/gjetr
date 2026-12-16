// The session view model on the wire (spec 05, 4.1-4.4): turns and their items, the session info with
// its pickers, the pending request and the answers to it, and the prompt rows. The host interprets the
// agent's source and sends this finished model; the phone only draws it. Written by hand from
// packages/conversation (zod, the source of truth); fixtures/protocol and fixtures/session check it.
// The model is a closed union (our own contract), so an unknown item type is an error, not a skip.
@file:OptIn(ExperimentalSerializationApi::class)

package no.nyta.gjetrlive.core

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonClassDiscriminator

private fun requireMax(name: String, value: String, max: Int) = require(value.length <= max) { "$name must be at most $max characters" }
private fun requireMaxSize(name: String, list: Collection<*>, max: Int) = require(list.size <= max) { "$name must have at most $max entries" }
private fun requireNonNegative(name: String, value: Long?) = value?.let { require(it >= 0) { "$name must be >= 0" } }

/** Characters the host cut from a text (spec 05, 4.7). */
@Serializable
data class Cut(@Serializable(with = StrictInt::class) val omitted: Int) {
    init { require(omitted > 0) { "omitted must be > 0" } }
}

@Serializable
enum class ToolKind {
    @SerialName("read") READ,
    @SerialName("search") SEARCH,
    @SerialName("edit") EDIT,
    @SerialName("write") WRITE,
    @SerialName("command") COMMAND,
    @SerialName("web") WEB,
    @SerialName("agent") AGENT,
    @SerialName("todo") TODO,
    @SerialName("question") QUESTION,
    @SerialName("mcp") MCP,
    @SerialName("other") OTHER,
}

@Serializable
enum class ToolStatus {
    @SerialName("pending") PENDING,
    @SerialName("running") RUNNING,
    @SerialName("done") DONE,
    @SerialName("error") ERROR,
    @SerialName("declined") DECLINED,
    @SerialName("unknown") UNKNOWN,
    @SerialName("lost") LOST,
}

@Serializable
data class Subagent(
    val label: String,
    @Serializable(with = StrictBoolean::class) val running: Boolean,
    @Serializable(with = StrictInt::class) val calls: Int,
    val latest: String? = null,
    val reportMd: String? = null,
    val reportCut: Cut? = null,
) {
    init { latest?.let { requireMax("latest", it, 160) } }
}

/** One tool call. [output] is a tail of at most 2 KiB; [raw] only on kind `other`. */
@Serializable
data class ToolCall(
    val id: String,
    val kind: ToolKind,
    val name: String,
    val title: String,
    val status: ToolStatus,
    @Serializable(with = StrictInt::class) val exitCode: Int? = null,
    @Serializable(with = StrictLong::class) val durationMs: Long? = null,
    val output: String? = null,
    val outputCut: Cut? = null,
    val raw: String? = null,
    val continues: String? = null,
    val subagent: Subagent? = null,
) {
    init {
        requireId("id", id)
        requireMax("name", name, 200)
        requireMax("title", title, 300)
        continues?.let { requireId("continues", it) }
    }
}

@Serializable
data class Heading(@Serializable(with = StrictInt::class) val level: Int, val text: String) {
    init { require(level in 1..6) { "level must be 1..6" } }
}

@Serializable
enum class TextPhase { @SerialName("commentary") COMMENTARY, @SerialName("final") FINAL }

@Serializable
enum class GroupState { @SerialName("running") RUNNING, @SerialName("waiting") WAITING, @SerialName("settled") SETTLED }

@Serializable
enum class ChangeOp { @SerialName("created") CREATED, @SerialName("edited") EDITED, @SerialName("deleted") DELETED }

@Serializable
data class SourceLink(val url: String, val title: String? = null) {
    init { require(isUrl(url)) { "url must be a URL" } }

    private companion object {
        fun isUrl(s: String): Boolean = runCatching { java.net.URI(s).scheme != null }.getOrDefault(false)
    }
}

@Serializable
enum class NoticeTone { @SerialName("info") INFO, @SerialName("warn") WARN, @SerialName("recap") RECAP }

@Serializable
enum class CompactionTrigger { @SerialName("auto") AUTO, @SerialName("manual") MANUAL }

@Serializable
enum class TodoStatus { @SerialName("pending") PENDING, @SerialName("in_progress") IN_PROGRESS, @SerialName("completed") COMPLETED }

@Serializable
data class TodoEntry(val text: String, val status: TodoStatus)

@Serializable
data class AskedQuestion(
    val header: String? = null,
    val question: String,
    val options: List<String>,
    val chosen: List<String>,
    val other: String? = null,
)

@Serializable
enum class PlanOutcome { @SerialName("approved") APPROVED, @SerialName("rejected") REJECTED, @SerialName("pending") PENDING }

/** One element of a turn. [key] is stable within the turn and never reused (spec 05, U42). */
@Serializable
@JsonClassDiscriminator("t")
sealed interface Item {
    val key: String

    @Serializable @SerialName("text")
    data class Text(
        override val key: String,
        val md: String,
        val cut: Cut? = null,
        val phase: TextPhase? = null,
        val headings: List<Heading>? = null,
    ) : Item {
        init { requireId("key", key) }
    }

    /** [md] null: thinking that exists but is empty (encrypted or summarised away); drawn as nothing. */
    @Serializable @SerialName("thinking")
    data class Thinking(
        override val key: String,
        val md: Opt<String>,
        @Serializable(with = StrictDouble::class) val seconds: Double? = null,
    ) : Item {
        init { requireId("key", key) }
    }

    @Serializable @SerialName("tools")
    data class Tools(
        override val key: String,
        val state: GroupState,
        val counts: Map<ToolKind, @Serializable(with = StrictInt::class) Int>,
        @Serializable(with = StrictInt::class) val failed: Int,
        @Serializable(with = StrictLong::class) val durationMs: Long? = null,
        val calls: List<ToolCall>,
        @Serializable(with = StrictInt::class) val more: Int? = null,
    ) : Item {
        init {
            requireId("key", key)
            requireMaxSize("calls", calls, 200)
        }
    }

    @Serializable @SerialName("change")
    data class Change(
        override val key: String,
        val path: String,
        val op: ChangeOp,
        @Serializable(with = StrictInt::class) val added: Int? = null,
        @Serializable(with = StrictInt::class) val removed: Int? = null,
        val status: ToolStatus,
    ) : Item {
        init { requireId("key", key) }
    }

    @Serializable @SerialName("sources")
    data class Sources(override val key: String, val query: String? = null, val links: List<SourceLink>) : Item {
        init {
            requireId("key", key)
            requireMaxSize("links", links, 20)
        }
    }

    @Serializable @SerialName("steer")
    data class Steer(
        override val key: String,
        val text: String,
        val cut: Cut? = null,
        @Serializable(with = StrictBoolean::class) val spoken: Boolean? = null,
    ) : Item {
        init { requireId("key", key) }
    }

    @Serializable @SerialName("notice")
    data class Notice(override val key: String, val text: String, val tone: NoticeTone, val at: String) : Item {
        init {
            requireId("key", key)
            requireMax("text", text, 4000)
        }
    }

    @Serializable @SerialName("compaction")
    data class Compaction(
        override val key: String,
        val md: Opt<String>,
        val trigger: CompactionTrigger? = null,
        @Serializable(with = StrictLong::class) val preTokens: Long? = null,
        @Serializable(with = StrictLong::class) val postTokens: Long? = null,
    ) : Item {
        init { requireId("key", key) }
    }

    @Serializable @SerialName("shell")
    data class Shell(
        override val key: String,
        val command: String,
        val stdout: Opt<String>,
        val stderr: String,
        val cut: Cut? = null,
    ) : Item {
        init { requireId("key", key) }
    }

    @Serializable @SerialName("todo")
    data class Todo(override val key: String, val explanation: String? = null, val items: List<TodoEntry>) : Item {
        init {
            requireId("key", key)
            requireMaxSize("items", items, 100)
        }
    }

    @Serializable @SerialName("asked")
    data class Asked(
        override val key: String,
        @Serializable(with = StrictBoolean::class) val dismissed: Boolean,
        val questions: List<AskedQuestion>,
    ) : Item {
        init { requireId("key", key) }
    }

    @Serializable @SerialName("plan")
    data class Plan(
        override val key: String,
        val md: String,
        val cut: Cut? = null,
        val outcome: PlanOutcome,
        val feedback: String? = null,
    ) : Item {
        init { requireId("key", key) }
    }

    @Serializable @SerialName("diff")
    data class Diff(override val key: String, val unified: String, val cut: Cut? = null, val files: List<String>) : Item {
        init {
            requireId("key", key)
            requireMaxSize("files", files, 200)
        }
    }

    @Serializable @SerialName("image")
    data class Image(override val key: String, val mediaType: String, val ref: String) : Item {
        init {
            requireId("key", key)
            requireId("ref", ref)
        }
    }
}

@Serializable
data class TurnPrompt(
    val text: String,
    val cut: Cut? = null,
    @Serializable(with = StrictBoolean::class) val spoken: Boolean? = null,
    val mode: String? = null,
    @Serializable(with = StrictInt::class) val images: Int? = null,
)

@Serializable
enum class TurnOutcome { @SerialName("completed") COMPLETED, @SerialName("aborted") ABORTED, @SerialName("failed") FAILED }

/** A turn: a human prompt while the agent was not working, and everything until it stopped (U15). */
@Serializable
data class Turn(
    val id: String,
    @Serializable(with = StrictInt::class) val n: Int,
    /** Null: a turn without a prompt. */
    val prompt: Opt<TurnPrompt>,
    val items: List<Item>,
    @Serializable(with = StrictBoolean::class) val live: Boolean,
    val outcome: TurnOutcome? = null,
    val startedAt: String? = null,
    val endedAt: String? = null,
    @Serializable(with = StrictLong::class) val workedMs: Long? = null,
    @Serializable(with = StrictLong::class) val waitedMs: Long? = null,
    @Serializable(with = StrictInt::class) val backgroundRunning: Int? = null,
) {
    init {
        requireId("id", id)
        require(n > 0) { "n must be > 0" }
    }
}

/** `TurnPatch.head`: `Partial<Omit<Turn, 'id' | 'items'>>`. */
@Serializable
data class TurnHead(
    @Serializable(with = StrictInt::class) val n: Int? = null,
    val prompt: Opt<TurnPrompt> = Opt.Absent,
    @Serializable(with = StrictBoolean::class) val live: Boolean? = null,
    val outcome: TurnOutcome? = null,
    val startedAt: String? = null,
    val endedAt: String? = null,
    @Serializable(with = StrictLong::class) val workedMs: Long? = null,
    @Serializable(with = StrictLong::class) val waitedMs: Long? = null,
    @Serializable(with = StrictInt::class) val backgroundRunning: Int? = null,
) {
    init { n?.let { require(it > 0) { "n must be > 0" } } }

    fun applyTo(t: Turn): Turn = t.copy(
        n = n ?: t.n,
        prompt = if (prompt.present) prompt else t.prompt,
        live = live ?: t.live,
        outcome = outcome ?: t.outcome,
        startedAt = startedAt ?: t.startedAt,
        endedAt = endedAt ?: t.endedAt,
        workedMs = workedMs ?: t.workedMs,
        waitedMs = waitedMs ?: t.waitedMs,
        backgroundRunning = backgroundRunning ?: t.backgroundRunning,
    )
}

/**
 * A change to one turn: a whole turn ([Full], for a new turn or when more than half changed), or an edit
 * ([Edit]): [Edit.set] replaces items with the same key and adds new ones, [Edit.drop] removes keys, and
 * [Edit.order] is the items' order afterwards.
 */
@Serializable(with = TurnPatchSerializer::class)
sealed interface TurnPatch {
    @Serializable
    data class Full(val full: Turn) : TurnPatch

    @Serializable
    data class Edit(
        val id: String,
        val head: TurnHead? = null,
        val set: List<Item>? = null,
        val drop: List<String>? = null,
        val order: List<String>? = null,
    ) : TurnPatch {
        init { requireId("id", id) }
    }
}

internal object TurnPatchSerializer : kotlinx.serialization.json.JsonContentPolymorphicSerializer<TurnPatch>(TurnPatch::class) {
    override fun selectDeserializer(element: kotlinx.serialization.json.JsonElement) =
        if ((element as? kotlinx.serialization.json.JsonObject)?.containsKey("full") == true) TurnPatch.Full.serializer()
        else TurnPatch.Edit.serializer()
}

// ---------- session info (4.2) ----------

@Serializable
data class Choice(val id: String, val label: String, val description: String? = null)

@Serializable
enum class PickerSource { @SerialName("live") LIVE, @SerialName("reply") REPLY, @SerialName("prompt") PROMPT, @SerialName("command") COMMAND }

@Serializable
enum class SettingScope { @SerialName("session") SESSION, @SerialName("default") DEFAULT }

/** A picker under the write field: the current value (null: unknown), where it came from, the options. */
@Serializable
data class Picker(
    val current: Opt<Choice>,
    val asOf: PickerSource? = null,
    val options: List<Choice>,
    val scopes: List<SettingScope>,
    @Serializable(with = StrictBoolean::class) val enabled: Boolean,
    val why: String? = null,
    /** Option id → confirmation text ("Full access"). */
    val confirm: Map<String, String>? = null,
) {
    init { requireMaxSize("options", options, 40) }
}

@Serializable
enum class SessionAgent {
    @SerialName("claude-code") CLAUDE_CODE,
    @SerialName("codex") CODEX;

    val wire: String get() = serializer().descriptor.getElementName(ordinal)
}

@Serializable
enum class WindowSource { @SerialName("agent") AGENT, @SerialName("context-command") CONTEXT_COMMAND, @SerialName("runtime") RUNTIME }

@Serializable
data class ContextUse(
    @Serializable(with = StrictLong::class) val used: Long,
    @Serializable(with = StrictLong::class) val window: Long? = null,
    val windowSource: WindowSource? = null,
    @Serializable(with = StrictLong::class) val buffer: Long? = null,
    @Serializable(with = StrictBoolean::class) val warn: Boolean,
)

@Serializable
data class RateLimit(val name: String, @Serializable(with = StrictDouble::class) val usedPercent: Double)

@Serializable
data class SessionDiag(val raw: Map<String, @Serializable(with = StrictInt::class) Int>, val sourceVersion: String? = null)

@Serializable
data class SessionInfo(
    val agent: SessionAgent,
    val agentVersion: String? = null,
    val title: String? = null,
    val cwd: String,
    val branch: String? = null,
    val model: Picker,
    /** Null: the model has no effort setting. */
    val effort: Opt<Picker>,
    val mode: Picker,
    val context: ContextUse? = null,
    /** Codex rate limits, for older phones; one that knows `usage` ignores them when [account] is present. */
    val limits: List<RateLimit>? = null,
    val diag: SessionDiag? = null,
    /** Design 10: the account this session runs on (an id in `usage.accounts`), when the host knows it. */
    val account: String? = null,
)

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

@Serializable
enum class PromptRowState {
    @SerialName("sending") SENDING,
    @SerialName("sent") SENT,
    @SerialName("unconfirmed") UNCONFIRMED,
    @SerialName("failed") FAILED,
    @SerialName("queued") QUEUED,
    @SerialName("in-agent") IN_AGENT,
}

/** A prompt that hasn't landed as a turn yet: sending, sent, unconfirmed (Codex), failed, queued, or in Claude's own queue. */
@Serializable
data class PromptRow(
    val promptId: String,
    val text: String,
    val cut: Cut? = null,
    val state: PromptRowState,
    val error: String? = null,
    val by: String? = null,
    val at: String,
) {
    init { requireId("promptId", promptId) }
}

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
