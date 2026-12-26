// The app's end of a shell page's bridge while the page is up (design 07, F3a), as SessionBridge3 is the
// session page's: what the page says comes in as text, and what it is sent goes out as text. Behind it: which
// loaded page is talked to, what it was last sent (a world or prefs that did not change is not sent again), the
// workspace it follows in the shell's store (Subs3), and its requests: the host's to answer, passed on unread
// (start an agent, act on a row, #34), and the settings page's for what the host stores and for Claude's hook,
// which the app makes itself (CallClient), since the host takes those as v1 messages.
//
// Main thread only: the store calls from the link's thread, and what it says is posted on [scope] (main).
package no.nyta.gjetrlive.phone.shell

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.HookAction
import no.nyta.gjetrlive.core.HostMessage
import no.nyta.gjetrlive.core.LiveChoice
import no.nyta.gjetrlive.core.Protocol
import no.nyta.gjetrlive.core.Protocol3
import no.nyta.gjetrlive.core.RequestException
import no.nyta.gjetrlive.core.Subs3
import no.nyta.gjetrlive.phone.hybrid.BridgeCodec
import no.nyta.gjetrlive.phone.hybrid.SessionBridge3

/** What a shell page may ask the host (#34): start an agent, interrupt or stop one, pin it or mark it unread. */
private val HOST_REQUESTS = setOf("term.start", "term.stop", "term.mark")

/** What the settings page asks that the app makes itself: set what the host stores, and check or install Claude's hook. */
private val APP_REQUESTS = setOf("host.setting", "claude.hook")

/**
 * [page]: `agents`, `workspace`, `settings` or `usage`; only `settings` may ask for [APP_REQUESTS], through the
 * [client] there is when it asks. [onMessage] gets what the page says that is not the bridge's own (`ready`,
 * `resync`, requests). The page's requests end with [scope], which ends when the page leaves.
 */
class ShellPageBridge(
    private val page: String,
    private val scope: CoroutineScope,
    private val subs: Subs3,
    private val client: () -> CallClient?,
    private val onMessage: (ShellMessage) -> Unit,
) {
    /** Where the page that last said `ready` listens; null before the first. */
    private var post: ((String) -> Unit)? = null
    /** The states as they stand, by kind and in the order `ready` sends them. */
    private var states: Map<String, String> = emptyMap()
    /** What each kind last sent. */
    private val last = HashMap<String, String>()
    private var release: (() -> Unit)? = null

    /** What the page draws, as the messages would be sent now (ShellCodec); [panel] null for a page with none. What changed goes to the page once it is ready. */
    fun show(world: String, prefs: String, panel: String? = null) {
        states = listOfNotNull("world" to world, "prefs" to prefs, panel?.let { "panel" to it }).toMap()
        sendChanged()
    }

    /** Back, to a page that said it was inside its own pages: an event, sent each time. */
    fun back() {
        post?.invoke(ShellCodec.back())
    }

    /** A message from the page; [reply] posts to the page that sent it. */
    fun receive(text: String, reply: (String) -> Unit) {
        val o = runCatching { Protocol.json.parseToJsonElement(text) as? JsonObject }.getOrNull()
        val r = o?.let(::request)
        if (r != null) {
            // Its answer goes to the page that is ready then.
            scope.launch { answer(r).let { post?.invoke(it) } }
            return
        }
        when (val m = ShellCodec.decode(text) ?: return) {
            ShellMessage.Ready -> {
                // A reload says ready again: everything once more, to the page that asked.
                post = reply
                last.clear()
                sendChanged()
                follow()
            }
            ShellMessage.Resync -> follow()
            else -> onMessage(m)
        }
    }

    /** The page left: the store lets the workspace go a while after. */
    fun stop() {
        release?.invoke()
        release = null
    }

    private fun sendChanged() {
        val post = post ?: return
        for ((kind, message) in states) if (last.put(kind, message) != message) post(message)
    }

    /** Follows the workspace again: the store hands over what it holds, then what comes, each as the host sent it. */
    private fun follow() {
        release?.invoke()
        release = subs.subscribe(Protocol3.WHAT_WORKSPACE) { m -> scope.launch { post?.invoke(SessionBridge3.sub(m)) } }
    }

    // ---------- requests ----------

    /** A page's `req`: its id, and the body as the page sent it (v1's request, without `v` and `reqId`). */
    private class Request(val id: String, val body: JsonObject) {
        val t: String? get() = (body["t"] as? JsonPrimitive)?.contentOrNull
    }

    /** [o] as a request, or null for any other message (or one that is not a request at all). */
    private fun request(o: JsonObject): Request? {
        if ((o["v"] as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull != SHELL_VERSION || o.str("t") != "req") return null
        return Request(o.str("id") ?: return null, o["body"] as? JsonObject ?: return null)
    }

    /** The `reply` to [r]: the host's answer, the app's own, or `unsupported`. A new agent may take a while to start on another machine, so it waits longer. */
    private suspend fun answer(r: Request): String = when {
        page == "settings" && r.t in APP_REQUESTS -> SessionBridge3.reply(r.id, appRequest(r))
        r.t in HOST_REQUESTS -> SessionBridge3.reply(r.id, subs.request(r.body.toString(), if (r.t == "term.start") 35_000 else 20_000))
        else -> BridgeCodec.error(r.id, "unsupported", "A shell page cannot ask for ${r.t ?: "that"}.")
    }

    /** One of [APP_REQUESTS]. The host's `host.settings` that follows comes to the page in the next prefs. */
    private suspend fun appRequest(r: Request): Subs3.Rep {
        val c = client() ?: return failed("link-lost", "The host is not connected.")
        return try {
            if (r.t == "host.setting") setOnHost(c, r.body) else claudeHook(c, r.body)
        } catch (e: CancellationException) {
            throw e
        } catch (e: RequestException) {
            failed(e.code, e.message ?: e.code)
        } catch (e: IllegalArgumentException) {
            // A value the protocol does not take (a park time out of range).
            failed("bad-message", e.message ?: "Not a value the host takes.")
        }
    }

    /** Requires a tap, parks after (seconds), and picks the live provider for a kind of line: each that [body] sets, one message at a time. */
    private suspend fun setOnHost(c: CallClient, body: JsonObject): Subs3.Rep {
        val tap = (body["requireTap"] as? JsonPrimitive)?.takeIf { !it.isString }?.contentOrNull?.toBooleanStrictOrNull()
        val park = (body["parkAfterSec"] as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull
        val live = (body["live"] as? JsonObject)?.let { runCatching { Protocol.json.decodeFromJsonElement(LiveChoice.serializer(), it) }.getOrNull() }
        if (tap == null && park == null && live == null) return failed("bad-message", "Nothing to set.")
        tap?.let { c.setRequireTap(it) }
        park?.let { c.setParkAfter(it) }
        live?.let { c.setLive(it.kind, it.provider) }
        return Subs3.Rep(null, "{}")
    }

    /** Checks or installs Claude's hook on a machine (none: the host's own); the page reads the host's `claude.hook.state` without its `reqId`. */
    private suspend fun claudeHook(c: CallClient, body: JsonObject): Subs3.Rep {
        val action = HookAction.entries.firstOrNull { it.wire() == body.str("action") } ?: return failed("bad-message", "Check or install?")
        val state = c.claudeHook(body.str("machine"), action)
        return Subs3.Rep(null, JsonObject(Protocol.json.encodeToJsonElement(HostMessage.ClaudeHookState.serializer(), state).jsonObject - "reqId").toString())
    }

    private fun failed(code: String, message: String) = Subs3.Rep(code, buildJsonObject { put("message", message) }.toString())
    private fun HookAction.wire(): String = (Protocol.json.encodeToJsonElement(HookAction.serializer(), this) as JsonPrimitive).content
    private fun JsonObject.str(k: String): String? = (get(k) as? JsonPrimitive)?.takeIf { it.isString }?.content
}
