// Wire protocol v1 between host and clients (design 02, chapter 5), written by hand to match
// packages/protocol/src/messages.ts (the zod schema is the source of truth). ProtocolTest checks
// every file in fixtures/protocol against these types.
//
// Every message on the wire has `v: 1` and `t`. The classes carry neither: `Protocol.encode*`
// adds both, `Protocol.decode*` checks `v` and picks the class by `t`. Unknown `t` decodes to
// null (ignore it); unknown fields are ignored.
@file:OptIn(ExperimentalSerializationApi::class)

package no.nyta.gjetrlive.core

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonClassDiscriminator
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonEncoder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject

const val PROTOCOL = 1
const val MAX_MESSAGE_BYTES = 256 * 1024
const val MAX_SDP_BYTES = 64 * 1024
const val MAX_U16 = 0xFFFF
const val MAX_U32 = 0xFFFF_FFFFL
const val MAX_HISTORY = 10_000

/** A feature list (hello/welcome): at most 16 names of 1..40 characters. */
internal fun requireFeatures(list: List<String>) {
    require(list.size <= 16) { "at most 16 features" }
    list.forEach { require(it.length in 1..40) { "a feature name is 1..40 characters" } }
}

internal fun requireStreamId(value: Long) = require(value in 1..MAX_U32) { "streamId must be 1..$MAX_U32" }

internal fun requireId(name: String, value: String) =
    require(value.isNotEmpty() && value.length <= 200) { "$name must be 1..200 characters" }

/** "Park the call after" (design 06): whole seconds, 0 (never) to 600. */
const val MAX_PARK_AFTER_SEC = 600

internal fun requireParkAfter(value: Int) = require(value in 0..MAX_PARK_AFTER_SEC) { "parkAfterSec must be 0..$MAX_PARK_AFTER_SEC" }

/**
 * The kinds of line the host picks a live provider for: the Chief of Staff, Codex sessions it started, and
 * Claude Code sessions. The providers themselves are the host's names (`fused`, `stock`, `mediated`, ...),
 * plain strings, so a new one needs no new app.
 */
@Serializable
enum class LiveKind { @SerialName("cos") COS, @SerialName("codex") CODEX, @SerialName("claude") CLAUDE }

/** The provider chosen for each kind of line (`host.settings`). */
@Serializable
data class LiveChoices(val cos: String, val codex: String, val claude: String) {
    operator fun get(kind: LiveKind): String = when (kind) {
        LiveKind.COS -> cos
        LiveKind.CODEX -> codex
        LiveKind.CLAUDE -> claude
    }
}

/** The providers the host offers for each kind of line (`host.settings`). */
@Serializable
data class LiveOptions(val cos: List<String>, val codex: List<String>, val claude: List<String>) {
    operator fun get(kind: LiveKind): List<String> = when (kind) {
        LiveKind.COS -> cos
        LiveKind.CODEX -> codex
        LiveKind.CLAUDE -> claude
    }
}

/** One pick: [provider] for the [kind] of line, from the next call (`host.setting`). */
@Serializable
data class LiveChoice(val kind: LiveKind, val provider: String) {
    init { requireLiveProvider(provider) }
}

private val LIVE_PROVIDER = Regex("^[a-z0-9-]{1,40}$")

internal fun requireLiveProvider(value: String) = require(LIVE_PROVIDER.matches(value)) { "a live provider is 1..40 of a-z, 0-9 and -" }

/** Why a parked call is resumed (design 06). */
@Serializable
enum class ResumeWhy { @SerialName("speech") SPEECH, @SerialName("tap") TAP, @SerialName("wake") WAKE }

private fun requireSdp(value: String) =
    require(value.isNotEmpty() && value.length <= MAX_SDP_BYTES) { "sdp must be 1..$MAX_SDP_BYTES characters" }

/**
 * kotlinx decodes `"50"` as 50 and `"true"` as true from a JSON tree; zod doesn't. The fields added in
 * spec 03 use these, so a quoted value is rejected on both sides. (The older fields keep the default.)
 */
internal object StrictInt : KSerializer<Int> {
    override val descriptor = PrimitiveSerialDescriptor("StrictInt", PrimitiveKind.INT)
    override fun serialize(encoder: Encoder, value: Int) = encoder.encodeInt(value)
    override fun deserialize(decoder: Decoder): Int {
        val p = (decoder as? JsonDecoder)?.decodeJsonElement() as? JsonPrimitive ?: return decoder.decodeInt()
        if (p.isString) throw SerializationException("expected a number, got a string")
        return p.intOrNull ?: throw SerializationException("expected an integer, got ${p.content}")
    }
}

internal object StrictLong : KSerializer<Long> {
    override val descriptor = PrimitiveSerialDescriptor("StrictLong", PrimitiveKind.LONG)
    override fun serialize(encoder: Encoder, value: Long) = encoder.encodeLong(value)
    override fun deserialize(decoder: Decoder): Long {
        val p = (decoder as? JsonDecoder)?.decodeJsonElement() as? JsonPrimitive ?: return decoder.decodeLong()
        if (p.isString) throw SerializationException("expected a number, got a string")
        return p.longOrNull ?: throw SerializationException("expected an integer, got ${p.content}")
    }
}

/**
 * An optional `T | null` field (`exitCode?: number | null`): missing, an explicit JSON null, or a value.
 * The property holding it is non-null with [Missing] as default, so kotlinx neither drops the null (it
 * does for nullable properties) nor writes the field when it was missing.
 */
@Serializable(with = OrNull.Serializer::class)
sealed interface OrNull {
    data object Missing : OrNull
    data object Null : OrNull
    data class Value(val json: JsonPrimitive) : OrNull

    val primitive: JsonPrimitive? get() = (this as? Value)?.json

    object Serializer : KSerializer<OrNull> {
        override val descriptor = PrimitiveSerialDescriptor("OrNull", PrimitiveKind.STRING)
        override fun serialize(encoder: Encoder, value: OrNull) = (encoder as JsonEncoder).encodeJsonElement(
            when (value) {
                is Value -> value.json
                else -> JsonNull
            },
        )
        override fun deserialize(decoder: Decoder): OrNull = when (val e = (decoder as JsonDecoder).decodeJsonElement()) {
            is JsonNull -> Null
            is JsonPrimitive -> Value(e)
            else -> throw SerializationException("expected a value or null")
        }
    }
}

internal object StrictBoolean : KSerializer<Boolean> {
    override val descriptor = PrimitiveSerialDescriptor("StrictBoolean", PrimitiveKind.BOOLEAN)
    override fun serialize(encoder: Encoder, value: Boolean) = encoder.encodeBoolean(value)
    override fun deserialize(decoder: Decoder): Boolean {
        val p = (decoder as? JsonDecoder)?.decodeJsonElement() as? JsonPrimitive ?: return decoder.decodeBoolean()
        if (p.isString) throw SerializationException("expected a boolean, got a string")
        return p.booleanOrNull ?: throw SerializationException("expected a boolean, got ${p.content}")
    }
}

@Serializable
enum class MediaKind { @SerialName("webrtc") WEBRTC }

@Serializable
data class MediaPlan(val kind: MediaKind, val dataChannels: List<String>)

@Serializable
data class MediaOffer(val kind: MediaKind, val sdp: String) {
    init { requireSdp(sdp) }
    companion object { fun webrtc(sdp: String) = MediaOffer(MediaKind.WEBRTC, sdp) }
}

@Serializable
data class MediaAnswer(val kind: MediaKind, val sdp: String) {
    init { requireSdp(sdp) }
    companion object { fun webrtc(sdp: String) = MediaAnswer(MediaKind.WEBRTC, sdp) }
}

@Serializable
enum class MediaState {
    @SerialName("connecting") CONNECTING,
    @SerialName("connected") CONNECTED,
    @SerialName("disconnected") DISCONNECTED,
    @SerialName("failed") FAILED,
    @SerialName("closed") CLOSED,
}

@Serializable
enum class DeviceKind {
    @SerialName("phone") PHONE,
    @SerialName("watch") WATCH,
    @SerialName("local") LOCAL,
    @SerialName("mod") MOD,
    @SerialName("cli") CLI,
}

@Serializable
data class Device(val id: String, val kind: DeviceKind, val name: String) {
    init { requireId("id", id) }
}

@Serializable
enum class LineKind { @SerialName("cos") COS, @SerialName("session") SESSION, @SerialName("test") TEST }

@Serializable
enum class LineState { @SerialName("idle") IDLE, @SerialName("working") WORKING, @SerialName("offline") OFFLINE }

/** Finer than [LineState] (spec 03): what a line is doing, as far as the user is concerned. */
@Serializable
enum class LineActivity {
    @SerialName("waiting") WAITING,
    @SerialName("working") WORKING,
    @SerialName("done") DONE,
    @SerialName("idle") IDLE,
}

/**
 * A line. The fields after [unheard] are optional additions (spec 03): [pinned] lines go on top,
 * [machine] is the hc machine, [where] hc's one-line summary, [changedAt] (ISO) when [activity]
 * last changed.
 */
@Serializable
data class LineInfo(
    val id: String,
    val kind: LineKind,
    val title: String,
    val subtitle: String? = null,
    val state: LineState,
    val unheard: Int,
    @Serializable(with = StrictBoolean::class) val pinned: Boolean? = null,
    val machine: String? = null,
    val activity: LineActivity? = null,
    val agent: String? = null,
    val where: String? = null,
    val cwd: String? = null,
    val changedAt: String? = null,
) {
    init {
        requireId("id", id)
        require(unheard >= 0) { "unheard must be >= 0" }
    }
}

@Serializable
enum class CallInfoState { @SerialName("connecting") CONNECTING, @SerialName("active") ACTIVE, @SerialName("ending") ENDING }

@Serializable
data class CallInfo(val callId: String, val lineId: String, val deviceId: String, val state: CallInfoState, val since: String) {
    init {
        requireId("callId", callId)
        requireId("lineId", lineId)
        requireId("deviceId", deviceId)
    }
}

@Serializable
data class Snapshot(val lines: List<LineInfo>, val calls: List<CallInfo>)

@Serializable
enum class DelegationState {
    @SerialName("sent") SENT,
    @SerialName("working") WORKING,
    @SerialName("done") DONE,
    @SerialName("question") QUESTION,
    @SerialName("failed") FAILED,
    @SerialName("cancelled") CANCELLED,
}

/**
 * What the target says it did, from the tag CoS opens its answer with ([sent], [started], [done],
 * [checked], [waiting], [failed]; the host strips it). Lenient: a word a newer host adds decodes as [UNKNOWN].
 */
@Serializable(with = DelegationOutcomeSerializer::class)
enum class DelegationOutcome(val wire: String) {
    SENT("sent"), STARTED("started"), DONE("done"), CHECKED("checked"), WAITING("waiting"), FAILED("failed"),
    /** A value this client does not know; treat it as absent. */
    UNKNOWN("unknown"),
}

internal object DelegationOutcomeSerializer : KSerializer<DelegationOutcome> {
    override val descriptor = PrimitiveSerialDescriptor("DelegationOutcome", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: DelegationOutcome) = encoder.encodeString(value.wire)
    override fun deserialize(decoder: Decoder): DelegationOutcome {
        val w = decoder.decodeString()
        return DelegationOutcome.entries.firstOrNull { it.wire == w } ?: DelegationOutcome.UNKNOWN
    }
}

@Serializable
enum class Role { @SerialName("user") USER, @SerialName("assistant") ASSISTANT }

@Serializable
enum class AttentionKind { @SerialName("result-waiting") RESULT_WAITING }

@Serializable
@JsonClassDiscriminator("type")
sealed interface LineEvent {
    @Serializable @SerialName("transcript")
    data class Transcript(val role: Role, val text: String, val final: Boolean) : LineEvent

    @Serializable @SerialName("delegation")
    data class Delegation(
        val delegationId: String,
        val state: DelegationState,
        val text: String? = null,
        val outcome: DelegationOutcome? = null,
    ) : LineEvent {
        init { requireId("delegationId", delegationId) }
    }

    @Serializable @SerialName("attention")
    data class Attention(val kind: AttentionKind, val text: String, val delegationId: String? = null) : LineEvent {
        init { delegationId?.let { requireId("delegationId", it) } }
    }
}

@Serializable
enum class RejectCode {
    @SerialName("busy") BUSY,
    @SerialName("unknown-line") UNKNOWN_LINE,
    @SerialName("provider-unavailable") PROVIDER_UNAVAILABLE,
    @SerialName("not-logged-in") NOT_LOGGED_IN,
    @SerialName("too-old") TOO_OLD,
    @SerialName("quota") QUOTA,
    @SerialName("bad-media") BAD_MEDIA,
    @SerialName("no-answer") NO_ANSWER,
    @SerialName("internal") INTERNAL;

    /** The wire name, e.g. `not-logged-in`. */
    val wire: String get() = serializer().descriptor.getElementName(ordinal)
}

@Serializable
enum class EndReason {
    @SerialName("hangup") HANGUP,
    @SerialName("idle") IDLE,
    @SerialName("taken-over") TAKEN_OVER,
    @SerialName("link-lost") LINK_LOST,
    @SerialName("provider-closed") PROVIDER_CLOSED,
    @SerialName("error") ERROR;

    /** The wire name, e.g. `taken-over`. */
    val wire: String get() = serializer().descriptor.getElementName(ordinal)
}

/** One entry of a line's log (`line.history`). `unheard` only on results that haven't been heard. */
@Serializable
enum class HistoryKind {
    @SerialName("said") SAID,
    @SerialName("heard") HEARD,
    @SerialName("result") RESULT,
    @SerialName("delegation") DELEGATION,
}

@Serializable
data class HistoryItem(
    val at: String,
    val kind: HistoryKind,
    val text: String,
    val delegationId: String? = null,
    @Serializable(with = StrictBoolean::class) val unheard: Boolean? = null,
    /** Only on results: what the target says it did. */
    val outcome: DelegationOutcome? = null,
) {
    init { delegationId?.let { requireId("delegationId", it) } }
}

@Serializable
data class AppInfo(val name: String, val version: String)

@Serializable
data class HostInfo(val id: String, val name: String, val version: String)

@Serializable
data class Limits(val linkGraceMs: Long) {
    init { require(linkGraceMs >= 0) { "linkGraceMs must be >= 0" } }
}

/** Client → host. */
@Serializable
@JsonClassDiscriminator("t")
sealed interface ClientMessage {
    /**
     * [features]: what this link asks for (spec 04, 4.1; [Feature] names the known ones); left out when it
     * asks for nothing. Any short name is valid on the wire, as in the host's schema.
     */
    @Serializable @SerialName("hello")
    data class Hello(val protocols: List<Int>, val app: AppInfo, val features: List<String>? = null) : ClientMessage {
        init {
            require(protocols.isNotEmpty()) { "protocols must not be empty" }
            features?.let(::requireFeatures)
        }
    }

    @Serializable @SerialName("sync")
    data object Sync : ClientMessage

    @Serializable @SerialName("call.start")
    data class CallStart(val callId: String, val lineId: String, val media: MediaOffer) : ClientMessage {
        init {
            requireId("callId", callId)
            requireId("lineId", lineId)
        }
    }

    @Serializable @SerialName("call.state")
    data class CallState(
        val callId: String,
        val media: MediaState? = null,
        val muted: Boolean? = null,
        @Serializable(with = StrictBoolean::class) val held: Boolean? = null,
        /** The type of an event the voice provider sent on its data channel; for the host's journal. */
        val trace: String? = null,
    ) : ClientMessage {
        init { requireId("callId", callId) }
    }

    @Serializable @SerialName("call.end")
    data class CallEnd(val callId: String, val reason: String? = null) : ClientMessage {
        init { requireId("callId", callId) }
    }

    /** Design 06: the voice back on a parked call, with a fresh offer. Answered by `call.resumed` or `call.ended`. */
    @Serializable @SerialName("call.resume")
    data class CallResume(val callId: String, val media: MediaOffer, val why: ResumeWhy) : ClientMessage {
        init { requireId("callId", callId) }
    }

    @Serializable @SerialName("line.send")
    data class LineSend(val lineId: String, val delegationId: String, val text: String) : ClientMessage {
        init {
            requireId("lineId", lineId)
            requireId("delegationId", delegationId)
            require(text.isNotEmpty()) { "text must not be empty" }
        }
    }

    /** Asks for a terminal's screen and history (`hc read --lines`); answered by `line.screen` or `error`. */
    @Serializable @SerialName("line.read")
    data class LineRead(val reqId: String, val lineId: String, @Serializable(with = StrictInt::class) val lines: Int? = null) : ClientMessage {
        init {
            requireId("reqId", reqId)
            requireId("lineId", lineId)
            lines?.let { require(it > 0) { "lines must be > 0" } }
        }
    }

    /** Asks for a line's log; answered by [HostMessage.LineHistory] or `error`. */
    @Serializable @SerialName("line.history")
    data class LineHistory(val reqId: String, val lineId: String, @Serializable(with = StrictInt::class) val limit: Int? = null) : ClientMessage {
        init {
            requireId("reqId", reqId)
            requireId("lineId", lineId)
            limit?.let { require(it > 0) { "limit must be > 0" } }
        }
    }

    /** The user has read these results in the app; the voice won't read them out. */
    @Serializable @SerialName("line.heard")
    data class LineHeard(val lineId: String, val delegationIds: List<String>) : ClientMessage {
        init {
            requireId("lineId", lineId)
            delegationIds.forEach { requireId("delegationIds[]", it) }
        }
    }

    /** Asks for the whole workspace again (a patch did not follow its rev). */
    @Serializable @SerialName("workspace.sync")
    data object WorkspaceSync : ClientMessage

    /** The terminal is (or stops being) in the middle, with the app in front and the screen on. */
    @Serializable @SerialName("term.looking")
    data class TermLooking(val addr: String, @Serializable(with = StrictBoolean::class) val looking: Boolean) : ClientMessage {
        init { requireId("addr", addr) }
    }

    /** Marks a terminal unread (`unread: true`) and/or pins it; answered by `ack` or `error`. */
    @Serializable @SerialName("term.mark")
    data class TermMark(
        val reqId: String,
        val addr: String,
        @Serializable(with = TrueOnly::class) val unread: Boolean? = null,
        @Serializable(with = StrictBoolean::class) val pinned: Boolean? = null,
    ) : ClientMessage {
        init {
            requireId("reqId", reqId)
            requireId("addr", addr)
            unread?.let { require(it) { "unread must be true when set" } }
        }
    }

    /** Opens a stream on a terminal; answered by `term.attached` or `error`. [history]: default 2000, at most 10000. */
    @Serializable @SerialName("term.attach")
    data class TermAttach(
        val reqId: String,
        val addr: String,
        @Serializable(with = StrictInt::class) val cols: Int,
        @Serializable(with = StrictInt::class) val rows: Int,
        @Serializable(with = StrictBoolean::class) val observe: Boolean,
        @Serializable(with = StrictInt::class) val history: Int? = null,
    ) : ClientMessage {
        init {
            requireId("reqId", reqId)
            requireId("addr", addr)
            require(cols in 1..MAX_U16 && rows in 1..MAX_U16) { "cols and rows must be 1..$MAX_U16" }
            history?.let { require(it in 0..MAX_HISTORY) { "history must be 0..$MAX_HISTORY" } }
        }
    }

    @Serializable @SerialName("term.detach")
    data class TermDetach(@Serializable(with = StrictLong::class) val streamId: Long) : ClientMessage {
        init { requireStreamId(streamId) }
    }

    // ---------- spec 04 phase 2 and spec 05: The native view, start/stop, focus, the approval setting ----------

    @Serializable @SerialName("session.readMarkdown")
    data class SessionReadMarkdown(val reqId: String, val sessionKey: String, val reference: String) : ClientMessage {
        init {
            requireId("reqId", reqId)
            requireId("sessionKey", sessionKey)
            require(reference.length in 1..4096)
        }
    }

    /** An image of the session's transcript (ADR-0018): the record that holds it and its place among the record's images. */
    @Serializable @SerialName("session.readImage")
    data class SessionReadImage(val reqId: String, val sessionKey: String, val record: String, val index: Int) : ClientMessage {
        init {
            requireId("reqId", reqId)
            requireId("sessionKey", sessionKey)
            require(record.length in 1..200) { "record must be 1..200 characters" }
            require(index >= 0) { "index must be 0 or more" }
        }
    }

    /** Godkjenn/Avslå from the notification (spec 05, 4.8). */
    @Serializable @SerialName("term.decide")
    data class TermDecide(val reqId: String, val addr: String, val requestId: String, val decision: Decision) : ClientMessage {
        init {
            requireId("reqId", reqId)
            requireId("addr", addr)
            requireId("requestId", requestId)
        }
    }

    /**
     * "Require a tap to approve", "Park the call after" (design 06) and the live provider for a kind of
     * line, stored on the host for every device. Each is optional; send one at a time (an older host knows
     * only [requireTap]).
     */
    @Serializable @SerialName("host.setting")
    data class HostSetting(
        val reqId: String,
        @Serializable(with = StrictBoolean::class) val requireTap: Boolean? = null,
        @Serializable(with = StrictInt::class) val parkAfterSec: Int? = null,
        val live: LiveChoice? = null,
    ) : ClientMessage {
        init {
            requireId("reqId", reqId)
            parkAfterSec?.let(::requireParkAfter)
        }
    }

    /**
     * Claude's session hook (ADR-0006 label) on [machine] (omitted = the host's own): check it, or install it
     * after the reader's consent (spec 05, 11.3). Answered by `claude.hook.state`.
     */
    @Serializable @SerialName("claude.hook")
    data class ClaudeHook(val reqId: String, val machine: String? = null, val action: HookAction) : ClientMessage {
        init {
            requireId("reqId", reqId)
            machine?.let { require(it.isNotEmpty() && it.length <= 100) { "machine must be 1..100 characters" } }
        }
    }

    /** Starts an agent or a shell (spec 04, 4.6); answered by `term.started` or `error`. */
    @Serializable @SerialName("term.start")
    data class TermStart(
        val reqId: String,
        val machine: String? = null,
        val cwd: String,
        val agent: StartAgent,
        val spaceId: String? = null,
        val name: String? = null,
        val prompt: String? = null,
    ) : ClientMessage {
        init {
            requireId("reqId", reqId)
            require(cwd.isNotEmpty()) { "cwd must not be empty" }
        }
    }

    /** Stops a terminal: `interrupt`, or `kill` (kill and remove). Answered by `ack`. */
    @Serializable @SerialName("term.stop")
    data class TermStop(val reqId: String, val addr: String, val how: StopHow) : ClientMessage {
        init {
            requireId("reqId", reqId)
            requireId("addr", addr)
        }
    }

    /** What is in the middle (spec 04, 4.7; spec 05, 7), sent after 300 ms of quiet. */
    @Serializable @SerialName("ui.focus")
    data class UiFocus(
        @Serializable(with = StrictInt::class) val rev: Int,
        val view: FocusView,
        val addr: String? = null,
        val lineId: String? = null,
        val turnId: String? = null,
        val requestId: String? = null,
        @Serializable(with = StrictBoolean::class) val following: Boolean? = null,
    ) : ClientMessage {
        init { require(rev >= 0) { "rev must be >= 0" } }
    }
}

@Serializable
enum class PromptWhen { @SerialName("now") NOW, @SerialName("steer") STEER, @SerialName("queue") QUEUE }

@Serializable
enum class QueueAction {
    @SerialName("edit") EDIT,
    @SerialName("discard") DISCARD,
    @SerialName("send-now") SEND_NOW,
    @SerialName("retry") RETRY,
    @SerialName("send-anyway") SEND_ANYWAY,
}

@Serializable
enum class SettingName { @SerialName("model") MODEL, @SerialName("effort") EFFORT, @SerialName("mode") MODE }

@Serializable
enum class Decision { @SerialName("approve") APPROVE, @SerialName("deny") DENY }

/** `term.start`'s agent. `codex` starts managed Codex (with the native view); plain Codex is a terminal running `codex`. */
@Serializable
enum class StartAgent {
    @SerialName("claude") CLAUDE,

    /** Managed Codex (App Server and TUI), with the native view. */
    @SerialName("codex") CODEX,

    /** Codex in a plain terminal, without the native view. */
    @SerialName("codex-plain") CODEX_PLAIN,
    @SerialName("shell") SHELL,
}

@Serializable
enum class HookAction { @SerialName("check") CHECK, @SerialName("install") INSTALL }

@Serializable
enum class HookState {
    /** Ours (or Gjetr Obsidian's) is there and current. */
    @SerialName("installed") INSTALLED,
    @SerialName("outdated") OUTDATED,
    @SerialName("missing") MISSING,

    /** The settings file can't be changed safely ([HostMessage.ClaudeHookState.why]). */
    @SerialName("refused") REFUSED,
    @SerialName("unavailable") UNAVAILABLE,
}

@Serializable
enum class StopHow { @SerialName("interrupt") INTERRUPT, @SerialName("kill") KILL }

@Serializable
enum class FocusView {
    @SerialName("workspace") WORKSPACE,
    @SerialName("agents") AGENTS,
    @SerialName("terminal") TERMINAL,
    @SerialName("session") SESSION,
    @SerialName("cos") COS,
    @SerialName("call") CALL,
}

@Serializable
enum class AnswerOutcome { @SerialName("sent") SENT, @SerialName("refused") REFUSED, @SerialName("gone") GONE, @SerialName("uncertain") UNCERTAIN }

/** Host → client. */
@Serializable
@JsonClassDiscriminator("t")
sealed interface HostMessage {
    @Serializable @SerialName("welcome")
    data class Welcome(
        val protocol: Int,
        val host: HostInfo,
        val mediaPlan: MediaPlan,
        val limits: Limits,
        val snapshot: Snapshot,
        val features: List<String>? = null,
    ) : HostMessage {
        init { features?.let(::requireFeatures) }
    }

    @Serializable @SerialName("snapshot")
    data class SnapshotMsg(val snapshot: Snapshot) : HostMessage

    @Serializable @SerialName("lines")
    data class Lines(val lines: List<LineInfo>) : HostMessage

    @Serializable @SerialName("call.accepted")
    data class CallAccepted(
        val callId: String,
        val media: MediaAnswer,
        /** Hold music while the agent works on this call: the host's say; null leaves it to the phone's setting. */
        val workMusic: Boolean? = null,
    ) : HostMessage {
        init { requireId("callId", callId) }
    }

    @Serializable @SerialName("call.rejected")
    data class CallRejected(val callId: String, val code: RejectCode, val message: String) : HostMessage {
        init { requireId("callId", callId) }
    }

    @Serializable @SerialName("call.ended")
    data class CallEnded(val callId: String, val reason: EndReason, val message: String? = null) : HostMessage {
        init { requireId("callId", callId) }
    }

    /** Design 06: the host stopped the voice session; the call goes on. Drop the peer without reporting it. */
    @Serializable @SerialName("call.parked")
    data class CallParked(val callId: String) : HostMessage {
        init { requireId("callId", callId) }
    }

    /** Design 06: something waits to be said on the parked call: answer with `call.resume{why: wake}`. */
    @Serializable @SerialName("call.wake")
    data class CallWake(val callId: String) : HostMessage {
        init { requireId("callId", callId) }
    }

    /** Design 06: the answer to `call.resume`; media goes on as after `call.accepted`. */
    @Serializable @SerialName("call.resumed")
    data class CallResumed(val callId: String, val media: MediaAnswer) : HostMessage {
        init { requireId("callId", callId) }
    }

    @Serializable @SerialName("event")
    data class Event(val at: String, val lineId: String, val callId: String? = null, val event: LineEvent) : HostMessage {
        init {
            requireId("lineId", lineId)
            callId?.let { requireId("callId", it) }
        }
    }

    /** An error; with [reqId] it answers that request. */
    @Serializable @SerialName("error")
    data class Error(val code: String, val message: String, val fatal: Boolean, val reqId: String? = null) : HostMessage {
        init { reqId?.let { requireId("reqId", it) } }
    }

    /** Answer to `line.read`: the terminal's text with ANSI stripped, read at [at] (ISO). */
    @Serializable @SerialName("line.screen")
    data class LineScreen(val reqId: String, val lineId: String, val text: String, val at: String) : HostMessage {
        init {
            requireId("reqId", reqId)
            requireId("lineId", lineId)
        }
    }

    /** A request without its own answer went well (`term.mark`). */
    @Serializable @SerialName("ack")
    data class Ack(val reqId: String) : HostMessage {
        init { requireId("reqId", reqId) }
    }

    /** The whole workspace: on welcome, on `workspace.sync` and after hc's `missed`. */
    @Serializable @SerialName("workspace")
    data class Workspace(
        @Serializable(with = StrictInt::class) val rev: Int,
        val machines: List<Machine>,
        val spaces: List<Space>,
        val terms: List<Term>,
    ) : HostMessage {
        init { require(rev >= 0) { "rev must be >= 0" } }
    }

    /** Changes since rev - 1: whole [terms] by addr, [removed] addrs, and whole lists of [spaces] / [machines]. */
    @Serializable @SerialName("workspace.patch")
    data class WorkspacePatch(
        @Serializable(with = StrictInt::class) val rev: Int,
        val terms: List<Term>? = null,
        val removed: List<String>? = null,
        val spaces: List<Space>? = null,
        val machines: List<Machine>? = null,
    ) : HostMessage {
        init {
            require(rev >= 0) { "rev must be >= 0" }
            removed?.forEach { requireId("removed[]", it) }
        }
    }

    @Serializable @SerialName("term.attached")
    data class TermAttached(
        val reqId: String,
        @Serializable(with = StrictLong::class) val streamId: Long,
        val addr: String,
        @Serializable(with = StrictBoolean::class) val observe: Boolean,
        @Serializable(with = StrictBoolean::class) val automaticInput: Boolean,
        @Serializable(with = StrictBoolean::class) val resizeNotifications: Boolean,
    ) : HostMessage {
        init {
            requireId("reqId", reqId)
            requireId("addr", addr)
            requireStreamId(streamId)
        }
    }

    /**
     * The stream is over: [reason] as hc gives it (exited, lost, restarted, ...). [exitCode] and [signal]
     * keep an explicit JSON null apart from a missing field; read them with [exit] and [signalName].
     */
    @Serializable @SerialName("term.closed")
    data class TermClosed(
        @Serializable(with = StrictLong::class) val streamId: Long,
        val reason: String,
        val exitCode: OrNull = OrNull.Missing,
        val signal: OrNull = OrNull.Missing,
    ) : HostMessage {
        init {
            requireStreamId(streamId)
            exitCode.primitive?.let { require(!it.isString && it.intOrNull != null) { "exitCode must be an integer or null" } }
            signal.primitive?.let { require(it.isString) { "signal must be a string or null" } }
        }

        val exit: Int? get() = exitCode.primitive?.intOrNull
        val signalName: String? get() = signal.primitive?.content
    }

    /** Answer to `line.history`: oldest first. Same `t` as the request, host-to-client shape. */
    @Serializable @SerialName("line.history")
    data class LineHistory(val reqId: String, val lineId: String, val items: List<HistoryItem>) : HostMessage {
        init {
            requireId("reqId", reqId)
            requireId("lineId", lineId)
        }
    }

    // ---------- spec 04 phase 2 and spec 05 ----------

    /** Answer to `session.answer` (and `term.decide`): [sent] says in plain words what went to the agent. */
    @Serializable @SerialName("session.answered")
    data class SessionAnswered(
        val reqId: String,
        @Serializable(with = StrictBoolean::class) val ok: Boolean,
        val sent: String? = null,
        val outcome: AnswerOutcome? = null,
        val error: String? = null,
    ) : HostMessage {
        init { requireId("reqId", reqId) }
    }

    @Serializable @SerialName("session.markdown")
    data class SessionMarkdown(val reqId: String, val name: String, val text: String) : HostMessage {
        init {
            requireId("reqId", reqId)
            require(name.length in 1..4096)
        }
    }

    /** The answer to `session.readImage`: the image's media type and its bytes in base64. */
    @Serializable @SerialName("session.image")
    data class SessionImage(val reqId: String, val mediaType: String, val data: String) : HostMessage {
        init {
            requireId("reqId", reqId)
            require(mediaType.length in 1..100) { "mediaType must be 1..100 characters" }
        }
    }

    /**
     * The host's settings, at welcome and on change. [parkAfterSec]: null from a host that does not park.
     * [live] and [liveOptions]: the live provider chosen for each kind of line and the ones offered; null
     * from a host that offers no choice. Names are taken as the host sends them.
     */
    @Serializable @SerialName("host.settings")
    data class HostSettings(
        @Serializable(with = StrictBoolean::class) val requireTap: Boolean,
        @Serializable(with = StrictInt::class) val parkAfterSec: Int? = null,
        val live: LiveChoices? = null,
        val liveOptions: LiveOptions? = null,
    ) : HostMessage {
        init { parkAfterSec?.let(::requireParkAfter) }
    }

    /**
     * ADR-0016 (feature `theme`): the host's own theme (Omarchy's current one), derived on the host: its name and
     * the modes it has. Right after `welcome` and when it changes; a host without one sends nothing. Input from
     * outside, so every value is checked here (HostThemeRules) before anything draws with it.
     */
    @Serializable @SerialName("host.theme")
    data class HostTheme(val name: String, val modes: List<ThemeTable>) : HostMessage {
        init {
            require(name.isNotEmpty() && name.length <= 100 && name.none { it.isISOControl() }) { "theme name" }
            require(modes.size in 1..3) { "1 to 3 modes" }
            require(modes.map { it.mode to it.oled }.toSet().size == modes.size) { "each mode once" }
        }
    }

    /** Answer to `term.start`. */
    @Serializable @SerialName("term.started")
    data class TermStarted(val reqId: String, val addr: String, val lineId: String? = null) : HostMessage {
        init {
            requireId("reqId", reqId)
            requireId("addr", addr)
            lineId?.let { requireId("lineId", it) }
        }
    }

    /** Answer to `claude.hook`. */
    @Serializable @SerialName("claude.hook.state")
    data class ClaudeHookState(
        val reqId: String,
        val machine: String,
        val state: HookState,
        val settingsPath: String? = null,
        val scriptPath: String? = null,
        val why: String? = null,
    ) : HostMessage {
        init { requireId("reqId", reqId) }
    }

    /** Design 10 (feature usage): every account's usage, the whole state. Right after `welcome` and on change. */
    @Serializable @SerialName("usage")
    data class Usage(val at: String, val accounts: List<UsageAccount>, val problems: List<UsageProblem>? = null) : HostMessage {
        init { body }

        val body: UsageBody get() = UsageBody(at, accounts, problems)
    }

    /** Phase 3: the voice asks the phone to show something; ignored unless [rev] is the phone's latest. */
    @Serializable @SerialName("ui.navigate")
    data class UiNavigate(
        @Serializable(with = StrictInt::class) val rev: Int,
        val view: FocusView,
        val addr: String? = null,
        val lineId: String? = null,
        val turnId: String? = null,
    ) : HostMessage
}

class ProtocolException(val code: String, message: String, cause: Throwable? = null) : Exception(message, cause)

object Protocol {
    /** Wire JSON: optional fields that are null are left out; unknown fields are ignored. */
    val json: Json = Json {
        ignoreUnknownKeys = true
        explicitNulls = false
        encodeDefaults = false
    }

    private val knownClient = names(ClientMessage.serializer().descriptor)
    private val knownHost = names(HostMessage.serializer().descriptor)

    private fun names(sealed: kotlinx.serialization.descriptors.SerialDescriptor): Set<String> {
        // A sealed descriptor has two elements: the discriminator and the subclass map.
        val subclasses = sealed.getElementDescriptor(1)
        return (0 until subclasses.elementsCount).map { subclasses.getElementName(it) }.toSet()
    }

    fun encodeClient(message: ClientMessage): JsonObject = withVersion(json.encodeToJsonElement(ClientMessage.serializer(), message))
    fun encodeHost(message: HostMessage): JsonObject = withVersion(json.encodeToJsonElement(HostMessage.serializer(), message))

    fun encodeClientText(message: ClientMessage): String = encodeClient(message).toString()

    /** Validates a client message. Null for an unknown `t` (ignore it). Throws [ProtocolException]. */
    fun decodeClient(element: JsonElement): ClientMessage? = decode(element, knownClient) {
        json.decodeFromJsonElement(ClientMessage.serializer(), it)
    }

    /** Validates a host message. Null for an unknown `t` (ignore it). Throws [ProtocolException]. */
    fun decodeHost(element: JsonElement): HostMessage? = decode(element, knownHost) {
        json.decodeFromJsonElement(HostMessage.serializer(), it)
    }

    fun decodeHostText(text: String): HostMessage? = decodeHost(parse(text))

    fun parse(text: String): JsonElement = try {
        json.parseToJsonElement(text)
    } catch (e: SerializationException) {
        throw ProtocolException("bad-message", "not JSON: ${e.message}", e)
    }

    private fun withVersion(element: JsonElement): JsonObject = buildJsonObject {
        put("v", JsonPrimitive(PROTOCOL))
        for ((k, v) in element.jsonObject) put(k, v)
    }

    private fun <T> decode(element: JsonElement, known: Set<String>, read: (JsonObject) -> T): T? {
        val obj = element as? JsonObject ?: throw ProtocolException("bad-message", "message is not an object")
        val t = (obj["t"] as? JsonPrimitive)?.takeIf { it.isString }?.content
            ?: throw ProtocolException("bad-message", "message has no t")
        val v = (obj["v"] as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull
        if (v != PROTOCOL) throw ProtocolException("bad-version", "unsupported message version ${obj["v"]}")
        if (t !in known) return null
        return try {
            read(JsonObject(obj - "v"))
        } catch (e: SerializationException) {
            throw ProtocolException("bad-message", "$t: ${e.message}", e)
        } catch (e: IllegalArgumentException) {
            throw ProtocolException("bad-message", "$t: ${e.message}", e)
        }
    }
}

/** A mode of a theme, finished (packages/theme `Derived`): the roles, the terminal's sixteen and the three elevations. */
@Serializable
data class ThemeTable(
    val theme: String,
    val mode: ThemeMode,
    @Serializable(with = StrictBoolean::class) val oled: Boolean,
    val colors: Map<String, String>,
    val ansi: List<String>,
    val elev: List<String>,
) {
    init {
        require(HostThemeRules.ID.matches(theme)) { "theme id" }
        require(!oled || mode == ThemeMode.DARK) { "OLED black is a dark mode's" }
        require(colors.size <= HostThemeRules.MAX_COLORS) { "too many colours" }
        require(colors.all { (k, v) -> HostThemeRules.ID.matches(k) && HostThemeRules.COLOR.matches(v) }) { "a colour that is not #rrggbb or #rrggbbaa" }
        require(ansi.size == 16 && ansi.all { HostThemeRules.COLOR.matches(it) }) { "16 terminal colours" }
        require(elev.size == 3 && elev.all { it.length <= 300 && HostThemeRules.SHADOW.matches(it) }) { "3 plain box-shadows" }
    }
}

@Serializable
enum class ThemeMode { @SerialName("light") LIGHT, @SerialName("dark") DARK }

/** What a theme table may hold (messages.ts `ThemeTable`, the same patterns). */
object HostThemeRules {
    const val MAX_COLORS = 80
    val ID = Regex("^[a-z][a-z0-9-]{0,39}$")
    val COLOR = Regex("^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$")
    private const val NUM = """-?\d{1,3}(?:\.\d{1,3})?(?:px)?"""
    private const val SHADE = """(?:rgba\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*[\d.]{1,5}\s*\)|#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?)"""
    private const val ONE = """(?:inset\s+)?$NUM(?:\s+$NUM){1,3}\s+$SHADE"""
    /** `none`, or up to four plain shadows: nothing that could close a CSS value. */
    val SHADOW = Regex("""^(?:none|$ONE(?:\s*,\s*$ONE){0,3})$""")
}
