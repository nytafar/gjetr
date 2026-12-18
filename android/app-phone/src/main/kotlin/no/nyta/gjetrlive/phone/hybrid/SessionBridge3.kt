// The app's end of the native view's bridge over protocol 3 (design 11, section 4; #27's choice (b)). The
// page reads the session itself: the app subscribes to it in the shell's store (Subs3), passes on each
// subscription message as the host sent it (the header's fields, the body unread), and sends the page's
// requests (`req`, v1's session requests without `v` and `reqId`) as they are, handing back the host's
// answer. The phase the page shows (opening, live, closed, failed) comes from the headers alone.
//
// The only body the app opens is a page's own `session.prompt` on a CoS line, whose text goes to the line
// (`line.send`) rather than to the session.
package no.nyta.gjetrlive.phone.hybrid

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import no.nyta.gjetrlive.core.Protocol
import no.nyta.gjetrlive.core.RequestException
import no.nyta.gjetrlive.core.Subs3

class SessionBridge3(
    private val scope: CoroutineScope,
    private val subs: Subs3,
    private val addr: String,
    private val term: Flow<TermFacts>,
    private val onTerminal: () -> Unit,
    private val onMarkdown: (PageMessage.Markdown) -> Unit = {},
    /** Whether the page has an overlay open that Back should close (the image viewer). */
    private val onOverlay: (Boolean) -> Unit = {},
    /** Where a prompt's text goes instead of the session (CoS: its line's queue); null for the session. */
    private val sendPrompt: (suspend (String) -> Unit)? = null,
    private val post: (String) -> Unit,
    /** Agents' turns that just ended (address, name): the page reads them aloud when told to (design 12). */
    private val finished: Flow<Pair<String, String>>? = null,
    /** Where the cancels of a page's open dictations go when it closes: a scope that outlives the page. */
    private val outlive: CoroutineScope = scope,
) {
    companion object {
        fun what(addr: String): String = buildJsonObject {
            put("kind", "session")
            put("addr", addr)
        }.toString()

        /** The page's phase from a subscription message: null when it does not change it. */
        fun phase(m: Subs3.Message): String? = when (m.t) {
            "sub.snap", "sub.patch" -> state("live")
            "sub.end" -> when (val code = m.code ?: "host") {
                "no-session" -> state("closed", code, "the agent has no session the host can read")
                "exited" -> state("closed", code, "the agent exited")
                "switched" -> state("closed", code, "another agent took over the terminal")
                "host" -> state("closed", code, "the host closed it")
                "unknown-terminal" -> state("failed", code, "the host does not know this terminal")
                "too-many" -> state("failed", code, "too many sessions are open on this phone")
                "unsupported" -> state("failed", code, "this terminal has no session the phone can show")
                else -> state("failed", code, code)
            }
            else -> null
        }

        fun state(phase: String, code: String? = null, message: String? = null): String = buildJsonObject {
            put("v", BRIDGE_VERSION)
            put("t", "state")
            put("phase", phase)
            code?.let { put("code", it) }
            message?.let { put("message", it) }
        }.toString()

        /** A subscription message for the page; the body goes in as the host sent it (the page parses it). */
        fun sub(m: Subs3.Message): String {
            val head = buildJsonObject {
                put("t", m.t)
                m.epoch?.let { put("epoch", it) }
                m.rev?.let { put("rev", it) }
                m.code?.let { put("code", it) }
            }.toString()
            val body = m.body.ifBlank { "null" }
            return """{"v":$BRIDGE_VERSION,"t":"sub","m":${head.dropLast(1)},"body":$body}}"""
        }

        fun reply(id: String, rep: Subs3.Rep): String {
            if (rep.code == null) return """{"v":$BRIDGE_VERSION,"t":"reply","id":${JsonPrimitive(id)},"ok":true,"body":${rep.body.ifBlank { "null" }}}"""
            val message = runCatching { (Protocol.json.parseToJsonElement(rep.body) as? JsonObject)?.get("message")?.let { (it as? JsonPrimitive)?.contentOrNull } }.getOrNull()
            return BridgeCodec.error(id, rep.code!!, message ?: rep.code!!)
        }
    }

    private val what = what(addr)
    private var ready = false
    private var lastTerm: TermFacts? = null
    private var lastState: String = state("opening")
    private var release: (() -> Unit)? = null
    private val jobs = mutableListOf<Job>()
    /** The dictations this page started on the host and has not finished or cancelled. */
    private val takes = mutableSetOf<String>()

    fun start() {
        finished?.let { flow ->
            jobs += scope.launch {
                flow.collect { (a, name) ->
                    // This page's own agent reads its answer from its own turns (the play button).
                    if (ready && a != addr) post("""{"v":$BRIDGE_VERSION,"t":"finished","addr":${JsonPrimitive(a)},"name":${JsonPrimitive(name)}}""")
                }
            }
        }
        jobs += scope.launch {
            term.distinctUntilChanged().collect {
                lastTerm = it
                if (ready) post(BridgeCodec.term(it))
            }
        }
    }

    fun stop() {
        // A page that closes mid-dictation cannot say so itself: its takes are cancelled on the host from here.
        val open = synchronized(takes) { takes.toList().also { takes.clear() } }
        if (open.isNotEmpty()) outlive.launch {
            for (take in open) runCatching { subs.request(buildJsonObject { put("t", "voice.take.cancel"); put("take", take) }.toString(), 5_000) }
        }
        jobs.forEach { it.cancel() }
        jobs.clear()
        release?.invoke()
        release = null
        ready = false
    }

    /** Follows the session again: the store hands over what it holds, then what comes. */
    private fun follow() {
        release?.invoke()
        lastState = state("opening")
        post(lastState)
        release = subs.subscribe(what) { m ->
            // The store calls from the link's thread, in order; the page is posted to on the scope's (main).
            scope.launch {
                if (!ready) return@launch
                phase(m)?.let { if (it != lastState) { lastState = it; post(it) } }
                post(sub(m))
            }
        }
    }

    fun receive(text: String) {
        val o = runCatching { Protocol.json.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: return
        if ((o["v"] as? JsonPrimitive)?.intOrNull != BRIDGE_VERSION) return
        when ((o["t"] as? JsonPrimitive)?.contentOrNull) {
            "ready", "resync" -> {
                // A reload posts `ready` again, and a page that lost its place `resync`: everything once more.
                // A new page has no overlay open, whatever the last one had.
                if ((o["t"] as? JsonPrimitive)?.contentOrNull == "ready") onOverlay(false)
                ready = true
                lastTerm?.let { post(BridgeCodec.term(it)) }
                follow()
            }
            "req" -> {
                val id = (o["id"] as? JsonPrimitive)?.contentOrNull ?: return
                val body = o["body"] as? JsonObject ?: return post(BridgeCodec.error(id, "bad-message", "A request without a body."))
                scope.launch { post(request(id, body)) }
            }
            "http" -> {
                // The page's speech services, called from the phone (PageHttp).
                val id = (o["id"] as? JsonPrimitive)?.contentOrNull ?: return
                val body = o["body"] as? JsonObject ?: return post(BridgeCodec.error(id, "bad-message", "A request without a body."))
                scope.launch { post(http(id, body)) }
            }
            else -> when (val m = BridgeCodec.decode(text)) {
                PageMessage.Terminal -> onTerminal()
                is PageMessage.Markdown -> onMarkdown(m)
                is PageMessage.Overlay -> onOverlay(m.open)
                is PageMessage.Request -> post(BridgeCodec.error(m.id, "unsupported", "Not over protocol 3."))
                else -> Unit
            }
        }
    }

    private suspend fun http(id: String, body: JsonObject): String = try {
        val answer = PageHttp.call(PageHttp.parse(body))
        """{"v":$BRIDGE_VERSION,"t":"reply","id":${JsonPrimitive(id)},"ok":true,"body":$answer}"""
    } catch (e: PageHttp.Refused) {
        BridgeCodec.error(id, "refused", e.message ?: "refused")
    } catch (e: kotlinx.coroutines.CancellationException) {
        throw e
    } catch (e: Exception) {
        BridgeCodec.error(id, "unreachable", e.message ?: e.javaClass.simpleName)
    }

    private suspend fun request(id: String, body: JsonObject): String {
        val line = sendPrompt
        val t = (body["t"] as? JsonPrimitive)?.contentOrNull
        val take = (body["take"] as? JsonPrimitive)?.contentOrNull
        if (take != null) synchronized(takes) {
            when (t) {
                "voice.take.start" -> takes += take
                "voice.take.finish", "voice.take.cancel" -> takes -= take
            }
        }
        if (line != null && t == "session.prompt") {
            return try {
                line((body["text"] as? JsonPrimitive)?.contentOrNull.orEmpty())
                """{"v":$BRIDGE_VERSION,"t":"reply","id":${JsonPrimitive(id)},"ok":true}"""
            } catch (e: RequestException) {
                BridgeCodec.error(id, e.code, e.message ?: e.code)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                BridgeCodec.error(id, "internal", e.message ?: e.javaClass.simpleName)
            }
        }
        // A dictation's finish waits for Claude to write the take out, and may run it once more at speaking speed:
        // the page sets the wait by the take's length, so this is only the ceiling (a ten-minute take, run twice).
        return reply(id, subs.request(body.toString(), if (t == "voice.take.finish") 25 * 60_000L else 20_000))
    }
}
