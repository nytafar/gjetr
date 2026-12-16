// The `usage` message (design 10, 1.1), by hand from packages/protocol/src/messages.ts. The whole state of every
// Claude and Codex account the host knows: a client replaces what it had. Only absolute times cross the wire;
// ages are judged where the picture is drawn (UsageShelf). Lenient where the design says: a `state` this client
// does not know reads as UNKNOWN, a `failing.kind` as UNAVAILABLE, and a `blockedBy` as UNKNOWN (treat as absent).
package no.nyta.gjetrlive.core

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder

private fun requireIso(name: String, value: String) = require(value.length in 1..40) { "$name must be 1..40 characters" }
private fun requirePercent(name: String, value: Double) = require(value in 0.0..100.0) { "$name must be 0..100" }

/** An enum with a wire name, decoded leniently: a name this client does not know reads as [fallback]. */
internal open class LenientEnum<E : Enum<E>>(name: String, private val values: List<E>, private val wire: (E) -> String, private val fallback: E) : KSerializer<E> {
    override val descriptor = PrimitiveSerialDescriptor(name, PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: E) = encoder.encodeString(wire(value))
    override fun deserialize(decoder: Decoder): E {
        val w = decoder.decodeString()
        return values.firstOrNull { wire(it) == w } ?: fallback
    }
}

@Serializable
enum class UsageProvider {
    @kotlinx.serialization.SerialName("claude") CLAUDE,
    @kotlinx.serialization.SerialName("codex") CODEX;

    val wire: String get() = serializer().descriptor.getElementName(ordinal)
}

/** ok: usable. blocked: at a limit. relogin: the login is dead. unknown: found, never read (or a state this client does not know). */
@Serializable(with = UsageStateSerializer::class)
enum class UsageState(val wire: String) { OK("ok"), BLOCKED("blocked"), RELOGIN("relogin"), UNKNOWN("unknown") }

internal object UsageStateSerializer : LenientEnum<UsageState>("UsageState", UsageState.entries, { it.wire }, UsageState.UNKNOWN)

/** What blocks an account. [UNKNOWN] is a value this client does not know: treat it as absent. */
@Serializable(with = BlockedBySerializer::class)
enum class BlockedBy(val wire: String) { LIMIT("limit"), CREDITS("credits"), WORKSPACE("workspace"), UNKNOWN("unknown") }

internal object BlockedBySerializer : LenientEnum<BlockedBy>("BlockedBy", BlockedBy.entries, { it.wire }, BlockedBy.UNKNOWN)

@Serializable(with = FailKindSerializer::class)
enum class FailKind(val wire: String) { RATE_LIMITED("rate-limited"), LOGIN("login"), UNAVAILABLE("unavailable"), UNSUPPORTED("unsupported") }

internal object FailKindSerializer : LenientEnum<FailKind>("FailKind", FailKind.entries, { it.wire }, FailKind.UNAVAILABLE)

/** One window of an account. [usedPercent] is null when the provider listed the window without a figure. */
@Serializable
data class UsageWindow(
    /** Stable within the account: '5h', '7d', 'model:<slug>', 'limit:<id>'. */
    val id: String,
    /** For scoped windows (a model, a metered feature). Absent for 5h and 7d. */
    val label: String? = null,
    val usedPercent: Opt<@Serializable(with = StrictDouble::class) Double>,
    @Serializable(with = StrictInt::class) val windowMins: Int? = null,
    val resetsAt: String? = null,
    /** When this figure was read at its source. */
    val asOf: String,
) {
    init {
        require(id.length in 1..100) { "window id must be 1..100 characters" }
        label?.let { require(it.length <= 60) { "label must be at most 60 characters" } }
        require(usedPercent != Opt.Absent) { "usedPercent is required (a number or null)" }
        usedPercent.orNull?.let { requirePercent("usedPercent", it) }
        windowMins?.let { require(it > 0) { "windowMins must be positive" } }
        resetsAt?.let { requireIso("resetsAt", it) }
        requireIso("asOf", asOf)
    }
}

@Serializable
data class UsageCredits(
    @Serializable(with = StrictBoolean::class) val unlimited: Boolean? = null,
    val balance: String? = null,
    @Serializable(with = StrictDouble::class) val usedPercent: Double? = null,
    val resetsAt: String? = null,
) {
    init {
        balance?.let { require(it.length <= 40) { "balance must be at most 40 characters" } }
        usedPercent?.let { requirePercent("credits.usedPercent", it) }
        resetsAt?.let { requireIso("credits.resetsAt", it) }
    }
}

@Serializable
data class UsageFailing(val kind: FailKind, val retryAt: String? = null) {
    init { retryAt?.let { requireIso("retryAt", it) } }
}

@Serializable
data class UsageAccount(
    /** Opaque; the same for one account on every host and after every restart. */
    val id: String,
    val provider: UsageProvider,
    /** The user's alias for it, else its email. */
    val label: String,
    val plan: String? = null,
    val state: UsageState,
    /** With BLOCKED: when it can serve again. */
    val usableAt: String? = null,
    val blockedBy: BlockedBy? = null,
    val windows: List<UsageWindow>,
    val credits: UsageCredits? = null,
    /** Agent processes on the host that run on this account now. */
    @Serializable(with = StrictInt::class) val running: Int,
    /** The login a plain `claude` or `codex` uses on the host. */
    @Serializable(with = StrictBoolean::class) val isDefault: Boolean? = null,
    /** The last read failed; [windows] are the last good ones. */
    val failing: UsageFailing? = null,
) {
    init {
        requireId("id", id)
        require(label.length <= 200) { "label must be at most 200 characters" }
        plan?.let { require(it.length <= 60) { "plan must be at most 60 characters" } }
        usableAt?.let { requireIso("usableAt", it) }
        require(windows.size <= 16) { "at most 16 windows" }
        require(running >= 0) { "running must be >= 0" }
    }
}

@Serializable
data class UsageProblem(val source: String, val message: String) {
    init {
        require(source.length <= 40) { "source must be at most 40 characters" }
        require(message.length <= 400) { "message must be at most 400 characters" }
    }
}

/** The `usage` message without `v` and `t`: what [UsageShelf.accept] takes. */
@Serializable
data class UsageBody(
    /** The host's clock when it sent this. */
    val at: String,
    val accounts: List<UsageAccount>,
    val problems: List<UsageProblem>? = null,
) {
    init {
        requireIso("at", at)
        require(accounts.size <= 64) { "at most 64 accounts" }
        problems?.let { require(it.size <= 8) { "at most 8 problems" } }
    }
}
