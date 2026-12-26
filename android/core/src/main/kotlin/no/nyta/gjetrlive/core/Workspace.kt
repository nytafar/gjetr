// What the app itself knows of the host's terminals: the features a link asks for, a terminal's attention and
// agent, and the row a notification is written from (AlertSetRules.termOf). The workspace and the sessions
// are the pages' (Subs3 passes them on unopened).
package no.nyta.gjetrlive.core

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/** What a link asks the host for in `hello` (spec 04, 4.1). The watch asks for nothing. */
@Serializable
enum class Feature {
    @SerialName("workspace") WORKSPACE,
    @SerialName("term") TERM,
    @SerialName("session") SESSION,
    @SerialName("ui") UI,
    /** Design 06: this client can be parked (`call.parked` … `call.resumed`). */
    @SerialName("park") PARK,
    @SerialName("session-markdown") SESSION_MARKDOWN,
    /** Design 10: the host sends `usage`, every account's usage (UsageShelf keeps it). */
    @SerialName("usage") USAGE;

    val wire: String get() = serializer().descriptor.getElementName(ordinal)
}

@Serializable
enum class MachineState { @SerialName("local") LOCAL, @SerialName("connected") CONNECTED, @SerialName("unreachable") UNREACHABLE }

data class Machine(val name: String, val state: MachineState, val why: String? = null)

data class Space(val id: String, val name: String, val folder: String)

/** What a terminal pays attention to, by the rule in `packages/herdr` (labels.md:20-27). */
@Serializable
enum class TermAttention {
    @SerialName("blocked") BLOCKED,
    @SerialName("done") DONE,
    @SerialName("working") WORKING,
    @SerialName("idle") IDLE,
}

/** hc's status report (7501) as reported. */
data class TermStatus(val state: String, val kind: String? = null, val msg: String? = null)

data class TermSize(val cols: Int, val rows: Int) {
    init { require(cols >= 0 && rows >= 0) { "cols and rows must be >= 0" } }
}

/**
 * One hc terminal. [addr] is `t7`, or `mac/t7` on a machine the host's core added. [machine] is the
 * host's name (welcome.host.name) for its own terminals. [lineId] is set when the terminal can be called.
 */
data class Term(
    val addr: String,
    val machine: String,
    val name: String? = null,
    val title: String? = null,
    val agent: String? = null,
    val isAgent: Boolean,
    val cwd: String,
    val where: String? = null,
    val parent: String? = null,
    val spaceId: String? = null,
    val tabId: String? = null,
    val status: TermStatus? = null,
    val attention: TermAttention,
    val turn: Int,
    val seenTurn: Int? = null,
    val pinned: Boolean,
    val statusAt: String? = null,
    val lineId: String? = null,
    /** The native view is offered (spec 05, 4.5): Claude Code with its session hook, or managed Codex. */
    val session: SessionAgent? = null,
    /** Why the native view isn't offered, when the agent is known (plain Codex, no hook, another machine). */
    val sessionWhy: String? = null,
    /** The waiting request in short, while the agent is blocked (spec 05, 4.8). */
    val request: TermRequest? = null,
    val size: TermSize? = null,
    /** Design 10: the account this agent runs on (an id in `usage.accounts`), on the host's own machine when known. */
    val account: String? = null,
) {
    init {
        requireId("addr", addr)
        require(turn >= 0) { "turn must be >= 0" }
        seenTurn?.let { require(it >= 0) { "seenTurn must be >= 0" } }
        lineId?.let { requireId("lineId", it) }
    }
}

@Serializable
enum class SessionAgent {
    @SerialName("claude-code") CLAUDE_CODE,
    @SerialName("codex") CODEX;

    val wire: String get() = serializer().descriptor.getElementName(ordinal)
}

/** `Term.request`: the waiting request in short, for the agent list and the notification (spec 05, 4.8). */
data class TermRequest(
    val id: String,
    val kind: RequestKind,
    val summary: String,
    val decidable: Boolean,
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
