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
import kotlinx.serialization.json.booleanOrNull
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
    private val onMarkdown: (MarkdownLink) -> Unit = {},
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
        // The page is opening again; the subscription's own messages say when it is live, or how it ended (live.ts).
        post(state("opening"))
        release = subs.subscribe(what) { m ->
            // The store calls from the link's thread, in order; the page is posted to on the scope's (main).
            scope.launch {
                if (!ready) return@launch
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
            "terminal" -> onTerminal()
            "markdown" -> {
                val reference = o.text("reference")?.takeIf { it.length in 1..4096 } ?: return
                onMarkdown(MarkdownLink(o.text("sessionKey") ?: return, reference))
            }
            "overlay" -> onOverlay((o["open"] as? JsonPrimitive)?.booleanOrNull ?: return)
            // A newer page's: one that waits for a reply is told, the rest is ignored.
            else -> o.text("id")?.let { post(BridgeCodec.error(it, "unsupported", "Not over protocol 3.")) }
        }
    }

    private fun JsonObject.text(k: String): String? = (get(k) as? JsonPrimitive)?.takeIf { it.isString }?.content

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
