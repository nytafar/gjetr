// UsageShelf (design 10, 1.7): the one place usage lives on the phone. The link writes it ([UsageShelf.accept]);
// every surface reads it, live ([UsageShelf.view]) or cold ([UsageShelf.current]: a widget in a process started
// for it alone). What is drawn is a [UsageView], derived from the saved snapshot at the moment it is drawn, so a
// picture from a day-old file says what it knows and when, and does not claim a figure for a window that has
// reset since. Plain JVM: no Android here, so the rules are tested with a temp dir and a fake clock.
//
// The view's shape is the gallery's (apps/ui/src/gallery/usageKit.js, `usageView`): plain data per account with
// the rules applied, clock times as strings ("17:30" today, "Fri 09:00" another day) and never an age. The web
// shell gets it as `world.usage`. Its words are English, as the rest of the app's are.
@file:OptIn(ExperimentalSerializationApi::class)

package no.nyta.gjetrlive.core

import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.floor
import kotlin.math.roundToLong
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement

// ---------- the view ----------

@Serializable
enum class UsageAge {
    /** The newest figure is at most 15 minutes old. */
    @SerialName("fresh") FRESH,
    /** Over 15 minutes. */
    @SerialName("aging") AGING,
    /** Over 2 hours. */
    @SerialName("old") OLD,
    /** Nothing is known. */
    @SerialName("none") NONE,
}

/** How close to its limit: warn from 75 %, critical from 90 %, full at 100 %; unknown without a figure. In rank order. */
@Serializable
enum class UsageLevel {
    @SerialName("unknown") UNKNOWN,
    @SerialName("ok") OK,
    @SerialName("warn") WARN,
    @SerialName("critical") CRITICAL,
    @SerialName("full") FULL;

    val hot: Boolean get() = this >= WARN
}

@Serializable
enum class AccountViewState {
    @SerialName("ok") OK,
    @SerialName("blocked") BLOCKED,
    /** It was blocked until a time that has passed, and nothing newer says whether it is usable again. */
    @SerialName("blockEnded") BLOCK_ENDED,
    @SerialName("relogin") RELOGIN,
    @SerialName("unknown") UNKNOWN,
}

@Serializable
enum class NoteKind {
    /** What is wrong with the account as a whole: blocked, needs a login, never read. */
    @SerialName("state") STATE,
    /** A hot 5h or 7d window's reset. */
    @SerialName("reset") RESET,
    /** A hot scoped window's reset (a model's own). */
    @SerialName("reset-scoped") RESET_SCOPED,
    @SerialName("pace") PACE,
    @SerialName("credits") CREDITS,
}

/** A weekly (a day or longer) window's pace: [at] is how far through the window we are (0..1); [ahead] when spent more than 10 points faster. */
@Serializable
data class PaceView(@Serializable(with = StrictDouble::class) val at: Double, val ahead: Boolean)

@Serializable
data class WindowView(
    val id: String,
    /** "5h", "7d", or a scoped window's label. */
    val code: String,
    /** Not the account's 5h or 7d: a model's or a feature's own window. */
    val scoped: Boolean,
    /** Null: unknown, or its reset has passed. */
    val percent: Int?,
    val level: UsageLevel,
    /** "17:30" today, "Fri 09:00" another day; null when unknown or passed. */
    val reset: String?,
    /** "17:30" today, "Fri" another day. */
    val resetShort: String?,
    /** When a passed reset happened; [percent] is then null. */
    val rolled: String?,
    /** Its figure is over 15 minutes old. */
    val stale: Boolean,
    val pace: PaceView?,
)

@Serializable
data class CreditsView(val unlimited: Boolean?, val balance: String?, val usedPercent: Int?, val resetsAt: String?)

@Serializable
data class FailingView(val kind: String, val retryAt: String?)

/**
 * A thing said in words. [detail]: the least detail that shows it (1 essentials, 2 with resets, 3 everything).
 * [only] = 1: it stands in for something fuller details draw themselves (a hot window's reset).
 */
@Serializable
data class UsageNote(
    val kind: NoteKind,
    val level: UsageLevel,
    val detail: Int,
    @EncodeDefault(EncodeDefault.Mode.NEVER) val only: Int? = null,
    val text: String,
)

@Serializable
data class AccountView(
    val id: String,
    val provider: String,
    val label: String,
    /** '' when the host does not know it. */
    val plan: String,
    val running: Int,
    val isDefault: Boolean,
    /** Agents run on it, or it is the host's default login. */
    val inUse: Boolean,
    val state: AccountViewState,
    val usableAt: String?,
    val blockedBy: String?,
    /** Its worst window; full while blocked. */
    val level: UsageLevel,
    /** The known window closest to its limit (else its first); null for an account with no windows. */
    val tight: WindowView?,
    val windows: List<WindowView>,
    val credits: CreditsView?,
    val failing: FailingView?,
    val notes: List<UsageNote>,
)

@Serializable
data class UsageView(
    /** Phone-clock time of the newest figure, as a clock string; null when there is none. */
    val readAt: String?,
    val age: UsageAge,
    /** The paired host's name. */
    val host: String?,
    val total: Int,
    /** In the host's order. */
    val accounts: List<AccountView>,
    val problems: List<UsageProblem>,
) {
    /** Null for null or an id the host did not send: draw nothing then. */
    fun account(id: String?): AccountView? = id?.let { i -> accounts.firstOrNull { it.id == i } }

    /** As the web shell's `world.usage` and the fixtures hold it: every field, nulls included. */
    fun toJson(): JsonElement = VIEW_JSON.encodeToJsonElement(serializer(), this)

    companion object {
        val EMPTY = UsageView(readAt = null, age = UsageAge.NONE, host = null, total = 0, accounts = emptyList(), problems = emptyList())
        private val VIEW_JSON = Json { explicitNulls = true; encodeDefaults = true }
    }
}

// ---------- the shelf ----------

/** What the shelf saves: the last body with who sent it and when it came (the phone's clock). */
@Serializable
internal data class StoredUsage(val v: Int = 1, val host: StoredHost, val receivedAt: Long, val body: UsageBody)

@Serializable
internal data class StoredHost(val id: String, val name: String)

class UsageShelf(
    dir: File,
    private val clock: Clock,
    scope: CoroutineScope,
    /** The time zone clock strings are written in; read at every derivation, so a change of zone shows. */
    private val zone: () -> ZoneId = { ZoneId.systemDefault() },
    private val locale: Locale = Locale.ENGLISH,
    private val io: CoroutineDispatcher = Dispatchers.IO,
) {
    companion object {
        const val FILE = "usage.json"
        const val TICK_MS = 60_000L
    }

    private val file = File(dir, FILE)
    private val lock = Any()
    private var stored: StoredUsage? = null
    /** An accept or forget happened: the first load must not overwrite it. */
    private var written = false

    private val mutable = MutableStateFlow(UsageView.EMPTY)

    /** What to draw now. Re-derived on every accept, and once a minute while somebody collects it. */
    val view: StateFlow<UsageView> = mutable.asStateFlow()

    init {
        scope.launch {
            val loaded = withContext(io) { read() }
            synchronized(lock) { if (!written) stored = loaded }
            publish()
        }
        scope.launch {
            mutable.subscriptionCount.map { it > 0 }.distinctUntilChanged().collectLatest { watched ->
                // At once when somebody starts to look (the app may come back hours after the last body), then each minute.
                while (watched) {
                    publish()
                    clock.sleep(TICK_MS)
                }
            }
        }
    }

    /**
     * The only writer: [body] from [host] replaces what was there (from any host). Saves, then publishes. A body
     * that cannot be saved is still shown.
     */
    fun accept(host: HostInfo, body: UsageBody) {
        val s = StoredUsage(host = StoredHost(host.id, host.name), receivedAt = clock.now(), body = body)
        synchronized(lock) {
            stored = s
            written = true
            runCatching { write(s) }
        }
        publish()
    }

    /** Forgets everything (the pairing was removed). */
    fun forget() {
        synchronized(lock) {
            stored = null
            written = true
            file.delete()
        }
        publish()
    }

    /** For a process that has just started (the widget, a worker): the saved snapshot, derived at now. Never touches the network. */
    suspend fun current(): UsageView = usageView(withContext(io) { read() }, clock.now(), zone(), locale)

    private fun publish() {
        val s = synchronized(lock) { stored }
        mutable.value = usageView(s, clock.now(), zone(), locale)
    }

    private fun read(): StoredUsage? = try {
        if (!file.exists()) null
        else STORE_JSON.decodeFromString(StoredUsage.serializer(), file.readText()).takeIf { it.v == 1 }
    } catch (_: Exception) {
        null // an older app's file, or a truncated one: the empty view, overwritten by the next accept
    }

    private fun write(s: StoredUsage) {
        file.parentFile?.mkdirs()
        val tmp = File.createTempFile("usage", ".tmp", file.parentFile)
        try {
            tmp.writeText(STORE_JSON.encodeToString(StoredUsage.serializer(), s))
            Files.move(tmp.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
        } finally {
            tmp.delete()
        }
    }
}

private val STORE_JSON = Json(Protocol.json) { encodeDefaults = true }

// ---------- the rules ----------

private const val STALE_MS = 15 * 60_000L
private const val OLD_MS = 2 * 60 * 60_000L
private const val DAY_MINS = 24 * 60
private val MAIN = setOf("5h", "7d")

internal fun levelOf(percent: Int?): UsageLevel = when {
    percent == null -> UsageLevel.UNKNOWN
    percent >= 100 -> UsageLevel.FULL
    percent >= 90 -> UsageLevel.CRITICAL
    percent >= 75 -> UsageLevel.WARN
    else -> UsageLevel.OK
}

/** Clock strings in [zone]: today "17:30", another day "Fri 09:00" ([short]: "Fri"). */
private class Clocks(now: Long, private val zone: ZoneId, locale: Locale) {
    private val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
    private val hm = DateTimeFormatter.ofPattern("HH:mm", locale)
    private val day = DateTimeFormatter.ofPattern("EEE", locale)

    fun long(ms: Long): String {
        val t = Instant.ofEpochMilli(ms).atZone(zone)
        return if (t.toLocalDate() == today) hm.format(t) else "${day.format(t)} ${hm.format(t)}"
    }

    fun short(ms: Long): String {
        val t = Instant.ofEpochMilli(ms).atZone(zone)
        return if (t.toLocalDate() == today) hm.format(t) else day.format(t)
    }
}

private fun parseIso(s: String?): Long? = s?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() }

/**
 * The picture of [stored] at [now]. All times are on the phone's clock: a host timestamp (`asOf`, `retryAt`) is
 * moved by how far the host's clock was from the phone's when the body came (`receivedAt − at`). Resets and
 * `usableAt` are the provider's own times and are taken as they are.
 */
internal fun usageView(stored: StoredUsage?, now: Long, zone: ZoneId, locale: Locale): UsageView {
    if (stored == null) return UsageView.EMPTY
    val body = stored.body
    val skew = parseIso(body.at)?.let { stored.receivedAt - it } ?: 0L
    val host: (String?) -> Long? = { t -> parseIso(t)?.let { it + skew } }
    val clocks = Clocks(now, zone, locale)
    val newest = body.accounts.flatMap { a -> a.windows.mapNotNull { host(it.asOf) } }.maxOrNull()
    val age = when {
        newest == null -> UsageAge.NONE
        now - newest > OLD_MS -> UsageAge.OLD
        now - newest > STALE_MS -> UsageAge.AGING
        else -> UsageAge.FRESH
    }
    return UsageView(
        readAt = newest?.let(clocks::long),
        age = age,
        host = stored.host.name,
        total = body.accounts.size,
        accounts = body.accounts.map { accountView(it, now, clocks, host, stored.host.name) },
        problems = body.problems.orEmpty(),
    )
}

private fun windowView(w: UsageWindow, now: Long, clocks: Clocks, host: (String?) -> Long?): WindowView {
    val resetsAt = parseIso(w.resetsAt)
    val rolled = resetsAt != null && resetsAt <= now
    val percent = if (rolled) null else w.usedPercent.orNull?.let { floor(it).toInt() }
    val asOf = host(w.asOf)
    val pace = if (percent != null && resetsAt != null && (w.windowMins ?: 0) >= DAY_MINS) {
        val span = w.windowMins!! * 60_000.0
        val at = ((1 - (resetsAt - now) / span).coerceIn(0.0, 1.0) * 100).roundToLong() / 100.0
        PaceView(at, percent > at * 100 + 10)
    } else null
    return WindowView(
        id = w.id,
        code = if (w.id in MAIN) w.id else w.label ?: w.id,
        scoped = w.id !in MAIN,
        percent = percent,
        level = levelOf(percent),
        reset = if (rolled) null else resetsAt?.let(clocks::long),
        resetShort = if (rolled) null else resetsAt?.let(clocks::short),
        rolled = if (rolled) clocks.long(resetsAt!!) else null,
        stale = asOf == null || now - asOf > STALE_MS,
        pace = pace,
    )
}

private fun accountView(a: UsageAccount, now: Long, clocks: Clocks, host: (String?) -> Long?, hostName: String): AccountView {
    val windows = a.windows.map { windowView(it, now, clocks, host) }
    val usableAt = parseIso(a.usableAt)
    val state = when (a.state) {
        UsageState.OK -> AccountViewState.OK
        UsageState.BLOCKED -> if (usableAt != null && usableAt <= now) AccountViewState.BLOCK_ENDED else AccountViewState.BLOCKED
        UsageState.RELOGIN -> AccountViewState.RELOGIN
        UsageState.UNKNOWN -> AccountViewState.UNKNOWN
    }
    val blocked = state == AccountViewState.BLOCKED
    val blockedBy = a.blockedBy?.takeIf { it != BlockedBy.UNKNOWN }
    val usable = usableAt?.let(clocks::long)
    val notes = mutableListOf<UsageNote>()
    fun state(level: UsageLevel, text: String) = notes.add(UsageNote(NoteKind.STATE, level, 1, text = text))
    when (state) {
        AccountViewState.BLOCKED -> {
            val what = when (blockedBy) {
                BlockedBy.CREDITS -> "Out of credits"
                BlockedBy.WORKSPACE -> "Blocked by the workspace"
                BlockedBy.LIMIT -> "At the limit"
                else -> "Blocked"
            }
            state(UsageLevel.FULL, if (usable != null) "$what · usable $usable" else what)
        }
        AccountViewState.BLOCK_ENDED -> state(UsageLevel.OK, "Usable again from $usable · not read since")
        AccountViewState.RELOGIN -> state(UsageLevel.WARN, "Needs login on $hostName")
        AccountViewState.UNKNOWN -> state(UsageLevel.UNKNOWN, "Not read yet")
        AccountViewState.OK -> {}
    }
    for (w in windows) {
        if (w.level.hot && w.reset != null && !(blocked && w.level == UsageLevel.FULL)) {
            notes.add(UsageNote(if (w.scoped) NoteKind.RESET_SCOPED else NoteKind.RESET, w.level, 1, only = 1, text = "${w.code} resets ${w.reset}"))
        }
        if (w.pace?.ahead == true) notes.add(UsageNote(NoteKind.PACE, UsageLevel.OK, 3, text = "${w.code} ahead of pace"))
    }
    val credits = a.credits
    val creditsText = when {
        credits == null -> null
        credits.unlimited == true -> "Unlimited credits"
        credits.balance != null -> "${credits.balance} credits"
        else -> null
    }
    if (creditsText != null) notes.add(UsageNote(NoteKind.CREDITS, UsageLevel.OK, 3, text = creditsText))
    val worst = windows.fold(UsageLevel.OK) { w, x -> maxOf(w, x.level) }
    return AccountView(
        id = a.id,
        provider = a.provider.wire,
        label = a.label,
        plan = a.plan ?: "",
        running = a.running,
        isDefault = a.isDefault == true,
        inUse = a.running > 0 || a.isDefault == true,
        state = state,
        usableAt = usable,
        blockedBy = blockedBy?.wire,
        level = if (blocked) UsageLevel.FULL else worst,
        tight = windows.filter { it.percent != null }.maxByOrNull { it.percent!! } ?: windows.firstOrNull(),
        windows = windows,
        credits = credits?.let { CreditsView(it.unlimited, it.balance, it.usedPercent?.let { p -> floor(p).toInt() }, parseIso(it.resetsAt)?.let(clocks::long)) },
        failing = a.failing?.let { f -> FailingView(f.kind.wire, host(f.retryAt)?.let(clocks::long)) },
        notes = notes,
    )
}
