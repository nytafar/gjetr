// What the app itself knows of the host's terminals: the features a link asks for, a terminal's attention, its
// size and its agent. The workspace and the sessions are the pages' (Subs3 passes them on unopened).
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

/** What a terminal pays attention to, by the rule in `packages/herdr` (labels.md:20-27). */
@Serializable
enum class TermAttention {
    @SerialName("blocked") BLOCKED,
    @SerialName("done") DONE,
    @SerialName("working") WORKING,
    @SerialName("idle") IDLE,
}

data class TermSize(val cols: Int, val rows: Int) {
    init { require(cols >= 0 && rows >= 0) { "cols and rows must be >= 0" } }
}

@Serializable
enum class SessionAgent {
    @SerialName("claude-code") CLAUDE_CODE,
    @SerialName("codex") CODEX;

    val wire: String get() = serializer().descriptor.getElementName(ordinal)
}
