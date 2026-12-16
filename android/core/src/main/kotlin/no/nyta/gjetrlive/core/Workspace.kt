// The workspace on the wire (spec 04, 4.2): machines → spaces → tabs → terminals, as the host builds it
// from hc's terminals and herdr-app's document. Written from the spec's shapes; fixtures/protocol (the
// host track's) is the check. Only the host computes `attention`; clients show it.
package no.nyta.gjetrlive.core

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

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

@Serializable
data class Machine(val name: String, val state: MachineState, val why: String? = null)

/** A tab of a space. [name] '' → show its 1-based position. [terminals] are addresses, layout order. */
@Serializable
data class Tab(val id: String, val name: String, val terminals: List<String>) {
    init { terminals.forEach { requireId("terminals[]", it) } }
}

@Serializable
data class Space(val id: String, val name: String, val folder: String, val tabs: List<Tab>)

/** What a terminal pays attention to, by the rule in `packages/herdr` (labels.md:20-27). */
@Serializable
enum class TermAttention {
    @SerialName("blocked") BLOCKED,
    @SerialName("done") DONE,
    @SerialName("working") WORKING,
    @SerialName("idle") IDLE,
}

/** hc's status report (7501) as reported. */
@Serializable
data class TermStatus(val state: String, val kind: String? = null, val msg: String? = null)

@Serializable
data class TermSize(@Serializable(with = StrictInt::class) val cols: Int, @Serializable(with = StrictInt::class) val rows: Int) {
    init { require(cols >= 0 && rows >= 0) { "cols and rows must be >= 0" } }
}

/**
 * One hc terminal. [addr] is `t7`, or `mac/t7` on a machine the host's core added. [machine] is the
 * host's name (welcome.host.name) for its own terminals. [lineId] is set when the terminal can be called.
 */
@Serializable
data class Term(
    val addr: String,
    val machine: String,
    val name: String? = null,
    val title: String? = null,
    val agent: String? = null,
    @Serializable(with = StrictBoolean::class) val isAgent: Boolean,
    val cwd: String,
    val where: String? = null,
    val parent: String? = null,
    val spaceId: String? = null,
    val tabId: String? = null,
    val status: TermStatus? = null,
    val attention: TermAttention,
    @Serializable(with = StrictInt::class) val turn: Int,
    @Serializable(with = StrictInt::class) val seenTurn: Int? = null,
    @Serializable(with = StrictBoolean::class) val pinned: Boolean,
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

/** `unread?: true` on `term.mark`: only the literal true is valid. */
internal object TrueOnly : KSerializer<Boolean> {
    override val descriptor = PrimitiveSerialDescriptor("TrueOnly", PrimitiveKind.BOOLEAN)
    override fun serialize(encoder: Encoder, value: Boolean) = encoder.encodeBoolean(value)
    override fun deserialize(decoder: Decoder): Boolean {
        val p = (decoder as? JsonDecoder)?.decodeJsonElement() as? JsonPrimitive ?: return decoder.decodeBoolean()
        if (p.isString || p.booleanOrNull != true) throw SerializationException("expected true, got ${p.content}")
        return true
    }
}
