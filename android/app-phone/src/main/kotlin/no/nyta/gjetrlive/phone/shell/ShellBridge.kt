// The app's end of the shell bridge (design 07, F3a; apps/ui/src/shell/bridge.ts is the pages' end,
// fixtures/bridge/shell holds what goes each way): the agents panel, the workspace panel and the settings
// page are web pages in the new interface's native frame, drawn from what `:core` holds. The app sends a
// page the `world` (what the lists show) and the `prefs` (the settings and the panels' choices) whenever
// either changes; the page sends back what the reader did, which gets no reply, and its requests to the host
// (`req`: start an agent, act on a row, #34), which the app passes on unread and answers (`reply`). A page in a panel is
// also sent the `panel` (#10): the pin the frame offers it and the call when it sits on one of its rows. The
// settings page says how deep in its own pages the reader is, and the app sends it Back while that is above 0.
package no.nyta.gjetrlive.phone.shell

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import no.nyta.gjetrlive.core.AgentList
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.core.LineActivity
import no.nyta.gjetrlive.core.LineInfo
import no.nyta.gjetrlive.core.LineKind
import no.nyta.gjetrlive.core.LineOrder
import no.nyta.gjetrlive.core.LinkState
import no.nyta.gjetrlive.core.MachineState
import no.nyta.gjetrlive.core.Protocol
import no.nyta.gjetrlive.core.Subs3
import no.nyta.gjetrlive.phone.hybrid.BridgeCodec
import no.nyta.gjetrlive.phone.hybrid.SessionBridge3
import no.nyta.gjetrlive.core.RequestKind
import no.nyta.gjetrlive.core.Term
import no.nyta.gjetrlive.core.TermAttention
import no.nyta.gjetrlive.core.UsageView
import no.nyta.gjetrlive.phone.Center
import no.nyta.gjetrlive.phone.UiPrefs
import no.nyta.gjetrlive.phone.notify.AlertGate
import no.nyta.gjetrlive.phone.notify.NotifyPrefs

const val SHELL_VERSION = 1

/** Where a page's `go` leads; the last two are Android's own pages for the app (F3b). */
enum class ShellGo(val wire: String) {
    SETTINGS("settings"),
    HOST("host"),
    BACK("back"),
    ANDROID_NOTIFICATIONS("androidNotifications"),
    BATTERY("battery"),
    /** The usage page (design 10): from the gauge, the dock's head, or Settings → Usage. */
    USAGE("usage"),
}

/** What only Android knows, for the notification settings (F3b). */
data class DeviceNotify(val canNotify: Boolean, val batteryUnrestricted: Boolean)

/** A rectangle in the page's CSS pixels, from its top left. */
data class ZoneRect(val x: Float, val y: Float, val w: Float, val h: Float) {
    fun contains(px: Float, py: Float): Boolean = px >= x && px <= x + w && py >= y && py <= y + h
}

/** What a shell page asks of the app (bridge.ts `ShellPageMessage`). */
sealed interface ShellMessage {
    data object Ready : ShellMessage
    /** The page's copy of the workspace lost its place: subscribe again. */
    data object Resync : ShellMessage
    data class Open(val key: String) : ShellMessage
    data class Menu(val key: String) : ShellMessage
    data class Call(val lineId: String) : ShellMessage
    data class NewAgent(val space: String?) : ShellMessage
    /** [value] as the page's text (a number or boolean as its JSON text); null clears (machine: All). */
    data class Set(val name: String, val value: String?) : ShellMessage
    data class Go(val to: ShellGo) : ShellMessage
    data class Zones(val rects: List<ZoneRect>) : ShellMessage
    /** The pin in a panel's header: dock or undock that panel, as the `panel` offered. */
    data object Pin : ShellMessage
    /** On the call's row: open it as the voice strip would, or mute, hold or hang up. */
    data class Voice(val act: VoiceAct) : ShellMessage
    /** How many of its own pages deep the reader is; above 0 Back goes to the page first. */
    data class Depth(val depth: Int) : ShellMessage
}

enum class VoiceAct(val wire: String) { OPEN("open"), MUTE("mute"), HOLD("hold"), HANG_UP("hangUp") }

/** The call as a panel page draws it on the row of its line (bridge.ts `PanelVoice`). [time]: m:ss, or null. */
data class PanelVoice(
    val lineId: String,
    val state: String,
    val time: String?,
    val elsewhere: Boolean,
    /** The last thing said, and whether the reader said it. */
    val caption: Pair<Boolean, String>?,
)

/** A page's request to the host (`req`): its id, and the body as the page sent it (v1's request, without `v` and `reqId`). */
data class ShellRequest(val id: String, val body: JsonObject) {
    val t: String? get() = (body["t"] as? JsonPrimitive)?.contentOrNull
}

object ShellCodec {
    /** What a shell page may ask the host (#34): start an agent, interrupt or stop one, pin it or mark it unread. */
    val REQUESTS = setOf("term.start", "term.stop", "term.mark")

    /** A page's `req`, or null for any other message (or one that is not a request at all). */
    fun request(text: String): ShellRequest? {
        val o = runCatching { Protocol.json.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: return null
        if ((o["v"] as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull != SHELL_VERSION || o.str("t") != "req") return null
        val id = (o["id"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return null
        val body = o["body"] as? JsonObject ?: return null
        return ShellRequest(id, body)
    }

    /**
     * The `reply` to [r]: the host's answer through [ask] (the shell's store), or `unsupported` for a request the
     * pages may not send. A new agent may take a while to start on another machine, so it waits longer.
     */
    suspend fun answer(r: ShellRequest, ask: suspend (body: String, timeoutMs: Long) -> Subs3.Rep): String {
        if (r.t !in REQUESTS) return BridgeCodec.error(r.id, "unsupported", "A shell page cannot ask for ${r.t ?: "that"}.")
        return SessionBridge3.reply(r.id, ask(r.body.toString(), if (r.t == "term.start") 35_000 else 20_000))
    }

    /** A page message, or null for one this app does not know or cannot read (a newer page; ignored). */
    fun decode(text: String): ShellMessage? {
        val o = runCatching { Protocol.json.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: return null
        if ((o["v"] as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull != SHELL_VERSION) return null
        return runCatching {
            when (o.str("t")) {
                "ready" -> ShellMessage.Ready
                "resync" -> ShellMessage.Resync
                "open" -> ShellMessage.Open(o.req("key"))
                "menu" -> ShellMessage.Menu(o.req("key"))
                "call" -> ShellMessage.Call(o.req("lineId"))
                "newAgent" -> ShellMessage.NewAgent(o.str("space"))
                "set" -> {
                    val v = o["value"] ?: return null
                    ShellMessage.Set(o.req("name"), if (v is JsonNull) null else (v as? JsonPrimitive)?.contentOrNull ?: return null)
                }
                "go" -> ShellMessage.Go(ShellGo.entries.firstOrNull { it.wire == o.str("to") } ?: return null)
                "pin" -> ShellMessage.Pin
                "voice" -> ShellMessage.Voice(VoiceAct.entries.firstOrNull { it.wire == o.str("act") } ?: return null)
                "depth" -> ShellMessage.Depth(((o["depth"] as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull ?: return null).coerceAtLeast(0))
                "zones" -> ShellMessage.Zones(
                    (o["rects"] as? JsonArray ?: return null).map { r ->
                        val ro = r as JsonObject
                        ZoneRect(ro.num("x"), ro.num("y"), ro.num("w"), ro.num("h"))
                    },
                )
                else -> null
            }
        }.getOrNull()
    }

    /** The row key a page uses for what is in the middle. */
    fun key(center: Center?): String? = when (center) {
        is Center.Cos -> "line:" + center.lineId
        is Center.Terminal -> center.addr?.let { "term:$it" } ?: center.lineId?.let { "line:$it" }
        null -> null
    }

    /** Where a row's key leads; null for a key the state does not hold. */
    fun center(key: String, state: ClientState): Center? = when {
        key.startsWith("term:") -> {
            val addr = key.removePrefix("term:")
            Center.Terminal(addr, state.workspace?.term(addr)?.lineId)
        }
        key.startsWith("line:") -> {
            val id = key.removePrefix("line:")
            state.lines.firstOrNull { it.id == id }?.let { Center.ofLine(id, state) }
        }
        else -> null
    }

    /**
     * The `world`: what the panels list, from [state], ages counted from [now]. [usage] (design 10): the usage
     * shelf's view, sent as `usage` when there is one: the dock, the gauge and the usage page draw it.
     */
    fun world(state: ClientState, now: Long, current: String?, usage: UsageView? = null): String = message("world") {
        put("now", now)
        put("link", when (state.link) { LinkState.UP -> "up"; LinkState.CONNECTING -> "connecting"; LinkState.DOWN -> "down" })
        state.host?.name?.let { put("host", it) }
        put("current", current?.let(::JsonPrimitive) ?: JsonNull)
        // The machines, spaces, agents and shells are the page's: it follows the workspace itself (protocol 3,
        // shell/workspace.ts) and puts them in. Until it has it, the host's session lines stand in for the agents.
        putJsonArray("machines") {}
        putJsonArray("spaces") {}
        val host = state.host?.name
        putJsonArray("cos") { state.lines.filter { it.kind == LineKind.COS }.sortedByDescending { LineOrder.isPinned(it) }.forEach { add(line(it, host)) } }
        putJsonArray("agents") { state.lines.filter { it.kind != LineKind.COS }.forEach { add(line(it, host)) } }
        putJsonArray("shells") {}
        usage?.let { put("usage", it.toJson()) }
    }

    /**
     * The `prefs`: the settings by the pages' names, with the theme that applies now and the app's version, and
     * what is sent as a notification (F3b). `notify` is whether notifications go out now: the bell, and no mute
     * running at [now].
     */
    fun prefs(
        ui: UiPrefs,
        machine: String?,
        dark: Boolean,
        version: String,
        notify: NotifyPrefs = NotifyPrefs(),
        muteUntil: Long? = null,
        device: DeviceNotify = DeviceNotify(canNotify = true, batteryUnrestricted = false),
        now: Long = 0,
    ): String = message("prefs") {
        put("interface", ui.ui.wire)
        put("theme", ui.theme.wire)
        put("resolved", if (dark) "natt" else "dag")
        put("scale", ui.textScale)
        put("lines", ui.barLines.wire)
        put("ind", ui.indicator.wire)
        put("density", ui.density.wire)
        put("preset", ui.preset.wire)
        put("machine", machine?.let(::JsonPrimitive) ?: JsonNull)
        put("viewClaude", ui.viewClaude.wire)
        put("viewCodex", ui.viewCodex.wire)
        put("termFont", ui.termFont)
        put("railKeys", ui.railKeys)
        put("usageSide", ui.usageSide.wire)
        put("usageDock", ui.usageDock.wire)
        put("usageNote", ui.usageNote.wire)
        put("usageDockLayout", ui.usageDockLayout.wire)
        put("meter", ui.usageMeter.wire)
        put("usageDensity", ui.usageDensity.wire)
        put("usageDetail", ui.usageDetail.wire)
        put("usageWhich", ui.usageWhich.wire)
        val muted = muteUntil?.takeIf { it > now }
        put("notify", !AlertGate.silenced(ui.notifications, muted, now))
        // The pages' settings still read this; the native view is the plugin's in a WebView and nothing else.
        put("version", version)
        for ((name, value) in notify.wires()) {
            if (name == "lock") put(name, value) else put(name, value.toBooleanStrict())
        }
        put("muteUntil", muted?.let(::JsonPrimitive) ?: JsonNull)
        put("canNotify", device.canNotify)
        put("battery", if (device.batteryUnrestricted) "unrestricted" else "optimized")
    }

    /** The `panel`: the pin the frame offers this page ([pin]: `dock`, `undock`, or null for none) and the call on one of its rows. */
    fun panel(pin: String?, voice: PanelVoice?): String = message("panel") {
        put("pin", pin?.let(::JsonPrimitive) ?: JsonNull)
        if (voice == null) {
            put("voice", JsonNull)
        } else {
            put(
                "voice",
                buildJsonObject {
                    put("lineId", voice.lineId)
                    put("state", voice.state)
                    put("time", voice.time?.let(::JsonPrimitive) ?: JsonNull)
                    put("elsewhere", voice.elsewhere)
                    put(
                        "caption",
                        voice.caption?.let { (you, text) ->
                            buildJsonObject {
                                put("you", you)
                                put("text", text)
                            }
                        } ?: JsonNull,
                    )
                },
            )
        }
    }

    /** Back, to a page that said it was inside its own pages. */
    fun back(): String = message("back") {}

    /** A terminal as a row: its state is `error` when the agent reported one (the host's attention is then blocked). */
    internal fun term(t: Term, offline: Boolean): JsonObject = buildJsonObject {
        put("key", "term:" + t.addr)
        put("addr", t.addr)
        t.lineId?.let { put("lineId", it) }
        put("machine", t.machine)
        put("name", AgentList.displayName(t))
        t.agent?.let { put("agent", it) }
        t.spaceId?.let { put("space", it) }
        t.tabId?.let { put("tab", it) }
        put("state", if (t.status?.state == "error") "error" else t.attention.wire())
        (t.request?.kind?.wire() ?: t.status?.kind)?.takeIf { it.isNotBlank() }?.let { put("kind", it) }
        (t.request?.summary ?: t.status?.msg)?.takeIf { it.isNotBlank() }?.let { put("msg", it) }
        AgentList.isoMs(t.statusAt)?.let { put("at", it) }
        put("pinned", t.pinned)
        t.parent?.let { put("parent", it) }
        if (offline) put("offline", true)
        put("cwd", t.cwd)
        t.where?.takeIf { it.isNotBlank() }?.let { put("where", it) }
        // Design 10: the usage account this agent spends from, by the id the world's usage view lists it under.
        t.account?.let { put("account", it) }
    }

    /** A line as a row: the Chief of Staff, or a session when the host sends no workspace. */
    internal fun line(l: LineInfo, host: String?): JsonObject = buildJsonObject {
        val cos = l.kind == LineKind.COS
        put("key", "line:" + l.id)
        put("lineId", l.id)
        put("machine", l.machine ?: host ?: "")
        put("name", l.title)
        (if (cos) "cos" else l.agent)?.let { put("agent", it) }
        val activity = LineOrder.effectiveActivity(l)
        put(
            "state",
            when (activity) {
                LineActivity.WAITING -> "blocked"
                LineActivity.WORKING -> "working"
                LineActivity.DONE -> "done"
                LineActivity.IDLE, null -> "idle"
            },
        )
        LineOrder.changedAtMs(l)?.let { put("at", it) }
        put("pinned", LineOrder.isPinned(l))
        if (activity == null) put("offline", true)
        if (cos) {
            put("note", listOfNotNull("CoS", l.subtitle?.trim()?.takeIf { it.isNotEmpty() }).joinToString(" · "))
        } else {
            l.cwd?.let { put("cwd", it) }
            (l.where ?: l.subtitle)?.takeIf { it.isNotBlank() }?.let { put("where", it) }
        }
    }

    private fun TermAttention.wire(): String = Protocol.json.encodeToJsonElement(TermAttention.serializer(), this).let { (it as JsonPrimitive).content }
    private fun MachineState.wire(): String = Protocol.json.encodeToJsonElement(MachineState.serializer(), this).let { (it as JsonPrimitive).content }
    private fun RequestKind.wire(): String = Protocol.json.encodeToJsonElement(RequestKind.serializer(), this).let { (it as JsonPrimitive).content }

    private fun message(t: String, body: JsonObjectBuilder.() -> Unit): String = buildJsonObject {
        put("v", SHELL_VERSION)
        put("t", t)
        body()
    }.toString()

    private fun JsonObject.str(k: String): String? = (get(k) as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
    private fun JsonObject.req(k: String): String = str(k) ?: throw IllegalArgumentException("$k missing")
    private fun JsonObject.num(k: String): Float = (get(k) as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull?.toFloat() ?: throw IllegalArgumentException("$k missing")
}
