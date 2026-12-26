// The app's end of the session page's bridge while the page is up (design 11, section 4; #27's choice (b)), as
// ShellPageBridge is a shell page's: what the page says comes in as text, and what it is sent goes out as text.
// Behind it: which loaded page is talked to, the terminal's facts it is told, the session it follows in the
// shell's store (Subs3), each message passed on as the host sent it, its requests, and the dictations it left
// open, which are cancelled on the host when it closes. The phase the page shows (opening, live, closed, failed)
// comes from the headers alone.
//
// The requests (`req`, v1's session requests without `v` and `reqId`) are the host's to answer and go on unread,
// but for a page's own `session.prompt` on a CoS line, whose text goes to the line (`line.send`) rather than to
// the session. Those to its speech services (`http`) the app makes itself (PageHttp).
//
// Main thread only: the store calls from the link's thread, and what it says is posted on [scope] (main).
package no.nyta.gjetrlive.phone.hybrid

import kotlinx.coroutines.CancellationException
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
import no.nyta.gjetrlive.core.Protocol3
import no.nyta.gjetrlive.core.RequestException
import no.nyta.gjetrlive.core.Subs3

/**
 * [addr]: the terminal whose session the page shows. [term]: that terminal's facts. [finished]: agents' turns that
 * just ended (address, name), which the page reads aloud when told to (design 12). [sendPrompt]: where a prompt's
 * text goes instead of the session (CoS: its line's queue); null for the session. The page's requests end with
 * [scope], which ends when the page leaves; the cancels of its open dictations go on [outlive], which does not.
 * [onOverlay]: whether the page has an overlay open that Back should close (the image viewer).
 */
class SessionPageBridge(
    private val addr: String,
    private val scope: CoroutineScope,
    private val subs: Subs3,
    private val term: Flow<TermFacts>,
    private val finished: Flow<Pair<String, String>>,
    private val sendPrompt: (suspend (String) -> Unit)?,
    private val outlive: CoroutineScope,
    private val onTerminal: () -> Unit,
    private val onMarkdown: (MarkdownLink) -> Unit,
    private val onOverlay: (Boolean) -> Unit,
) {
    /** Where the page that last said anything listens (a reload brings a new one); null before the first. */
    private var reply: ((String) -> Unit)? = null
    /** Whether the page asked for the session (`ready` or `resync`), and with it the terminal's facts and the turns that end. */
    private var ready = false
    private var lastTerm: TermFacts? = null
    private var release: (() -> Unit)? = null
    private val jobs = mutableListOf<Job>()
    /** The dictations this page started on the host and has not finished or cancelled. */
    private val takes = mutableSetOf<String>()

    /** Takes in [term] and [finished] until [stop]. */
    fun start() {
        jobs += scope.launch {
            finished.collect { (a, name) ->
                // This page's own agent reads its answer from its own turns (the play button).
                if (ready && a != addr) post(SessionCodec.finished(a, name))
            }
        }
        jobs += scope.launch {
            term.distinctUntilChanged().collect {
                lastTerm = it
                if (ready) post(SessionCodec.term(it))
            }
        }
    }

    /** Back, to a page that said it has an overlay open: an event, sent each time. */
    fun back() = post(SessionCodec.back())

    /** The Markdown file the page asked for was closed. */
    fun markdownClosed() = post(SessionCodec.markdownClosed())

    /** A message from the page; [reply] posts to the page that sent it. */
    fun receive(text: String, reply: (String) -> Unit) {
        this.reply = reply
        val o = runCatching { Protocol.json.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: return
        if ((o["v"] as? JsonPrimitive)?.intOrNull != BRIDGE_VERSION) return
        when (val t = (o["t"] as? JsonPrimitive)?.contentOrNull) {
            "ready", "resync" -> {
                // A reload says ready again, and a page that lost its place `resync`: everything once more.
                // A new page has no overlay open, whatever the last one had.
                if (t == "ready") onOverlay(false)
                ready = true
                lastTerm?.let { post(SessionCodec.term(it)) }
                follow()
            }
            "req", "http" -> {
                val id = (o["id"] as? JsonPrimitive)?.contentOrNull ?: return
                val body = o["body"] as? JsonObject ?: return post(SessionCodec.error(id, "bad-message", "A request without a body."))
                scope.launch { post(if (t == "http") http(id, body) else answer(id, body)) }
            }
            "terminal" -> onTerminal()
            "markdown" -> {
                val reference = o.str("reference")?.takeIf { it.length in 1..4096 } ?: return
                onMarkdown(MarkdownLink(o.str("sessionKey") ?: return, reference))
            }
            "overlay" -> onOverlay((o["open"] as? JsonPrimitive)?.booleanOrNull ?: return)
            // A newer page's: one that waits for a reply is told, the rest is ignored.
            else -> o.str("id")?.let { post(SessionCodec.error(it, "unsupported", "Not over protocol 3.")) }
        }
    }

    /** The page left: the store lets the session go a while after. */
    fun stop() {
        // A page that closes mid-dictation cannot say so itself: its takes are cancelled on the host from here.
        val open = takes.toList()
        takes.clear()
        if (open.isNotEmpty()) outlive.launch {
            for (take in open) runCatching { subs.request(buildJsonObject { put("t", "voice.take.cancel"); put("take", take) }.toString(), 5_000) }
        }
        jobs.forEach { it.cancel() }
        jobs.clear()
        release?.invoke()
        release = null
        ready = false
    }

    private fun post(text: String) {
        reply?.invoke(text)
    }

    /** Follows the session again: the store hands over what it holds, then what comes, each as the host sent it. */
    private fun follow() {
        release?.invoke()
        // The page is opening again; the subscription's own messages say when it is live, or how it ended (live.ts).
        post(SessionCodec.state("opening"))
        release = subs.subscribe(Protocol3.whatSession(addr)) { m -> scope.launch { if (ready) post(SessionCodec.sub(m)) } }
    }

    // ---------- requests ----------

    /** The `reply` to an `http`: what the page's speech service answered. */
    private suspend fun http(id: String, body: JsonObject): String = try {
        SessionCodec.reply(id, Subs3.Rep(null, PageHttp.call(PageHttp.parse(body)).toString()))
    } catch (e: PageHttp.Refused) {
        SessionCodec.error(id, "refused", e.message ?: "refused")
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        SessionCodec.error(id, "unreachable", e.message ?: e.javaClass.simpleName)
    }

    /** The `reply` to a `req`: the host's answer, or the line's to a prompt it takes. */
    private suspend fun answer(id: String, body: JsonObject): String {
        val t = (body["t"] as? JsonPrimitive)?.contentOrNull
        (body["take"] as? JsonPrimitive)?.contentOrNull?.let { take ->
            when (t) {
                "voice.take.start" -> takes += take
                "voice.take.finish", "voice.take.cancel" -> takes -= take
            }
        }
        if (sendPrompt != null && t == "session.prompt") return prompt(id, (body["text"] as? JsonPrimitive)?.contentOrNull.orEmpty(), sendPrompt)
        // A dictation's finish waits for Claude to write the take out, and may run it once more at speaking speed:
        // the page sets the wait by the take's length, so this is only the ceiling (a ten-minute take, run twice).
        return SessionCodec.reply(id, subs.request(body.toString(), if (t == "voice.take.finish") 25 * 60_000L else 20_000))
    }

    private suspend fun prompt(id: String, text: String, send: suspend (String) -> Unit): String = try {
        send(text)
        SessionCodec.ok(id)
    } catch (e: RequestException) {
        SessionCodec.error(id, e.code, e.message ?: e.code)
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        SessionCodec.error(id, "internal", e.message ?: e.javaClass.simpleName)
    }
}
