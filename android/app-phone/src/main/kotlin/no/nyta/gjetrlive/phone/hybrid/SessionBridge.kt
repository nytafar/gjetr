// The app's end of the native view's bridge (design 07, F2; apps/ui/src/native/bridge.ts is the page's end,
// fixtures/bridge holds what goes each way). The page never talks to the host: the app holds the one
// session (`Sessions.Session`), passes on the host's session frames once they are in it, and turns the
// page's requests into the session's calls. One reply per request id, with the host's error code.
//
// Order: the page posts `ready` once it has its listener; the app answers with the phase, the terminal's
// facts and the session as one `session.snapshot`, then every frame after it. A frame the snapshot already
// holds is dropped by the page (its rev is not past the page's); a hole makes the page post `resync`, and
// it gets the snapshot again.
package no.nyta.gjetrlive.phone.hybrid

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import no.nyta.gjetrlive.core.ClosedReason
import no.nyta.gjetrlive.core.HostMessage
import no.nyta.gjetrlive.core.Protocol
import no.nyta.gjetrlive.core.PromptWhen
import no.nyta.gjetrlive.core.QueueAction
import no.nyta.gjetrlive.core.RequestException
import no.nyta.gjetrlive.core.SessionPhase
import no.nyta.gjetrlive.core.SessionUi
import no.nyta.gjetrlive.core.SessionView
import no.nyta.gjetrlive.core.SettingName
import no.nyta.gjetrlive.core.TermAttention
import no.nyta.gjetrlive.core.WaitingAnswer

const val BRIDGE_VERSION = 1

/** What the page asks of the app (bridge.ts `PageMessage`). [id] is set on each request that gets a reply. */
sealed interface PageMessage {
    data object Ready : PageMessage
    data object Resync : PageMessage
    data object Terminal : PageMessage
    data class Markdown(val sessionKey: String, val reference: String) : PageMessage
    sealed interface Request : PageMessage { val id: String }
    data class Prompt(override val id: String, val promptId: String, val text: String, val whenTo: PromptWhen) : Request
    data class Answer(override val id: String, val requestId: String, val answer: WaitingAnswer) : Request
    data class Interrupt(override val id: String) : Request
    data class Queue(override val id: String, val promptId: String, val action: QueueAction) : Request
    data class Setting(override val id: String, val setting: SettingName, val value: String) : Request
    data class Earlier(override val id: String) : Request
}

/** The terminal's facts the view shows (bridge.ts `term`): its attention, and whether the link is up. */
data class TermFacts(val attention: TermAttention?, val link: Boolean, val name: String? = null)

object BridgeCodec {
    private val json = Protocol.json

    /** A page message, or null for one this app doesn't know or can't read (a newer page; ignored). */
    fun decode(text: String): PageMessage? {
        val o = runCatching { json.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: return null
        if (o.int("v") != BRIDGE_VERSION) return null
        return runCatching {
            when (o.str("t")) {
                "ready" -> PageMessage.Ready
                "resync" -> PageMessage.Resync
                "terminal" -> PageMessage.Terminal
                "markdown" -> PageMessage.Markdown(o.req("sessionKey"), o.req("reference").also { require(it.length in 1..4096) })
                "prompt" -> PageMessage.Prompt(
                    o.req("id"), o.req("promptId"), o.req("text"),
                    when (o.str("when")) { "now" -> PromptWhen.NOW; "steer" -> PromptWhen.STEER; "queue" -> PromptWhen.QUEUE; else -> return null },
                )
                "answer" -> PageMessage.Answer(o.req("id"), o.req("requestId"), json.decodeFromJsonElement(WaitingAnswer.serializer(), o.getValue("answer")))
                "interrupt" -> PageMessage.Interrupt(o.req("id"))
                "queue" -> PageMessage.Queue(
                    o.req("id"), o.req("promptId"),
                    when (o.str("action")) {
                        "edit" -> QueueAction.EDIT
                        "discard" -> QueueAction.DISCARD
                        "send-now" -> QueueAction.SEND_NOW
                        "retry" -> QueueAction.RETRY
                        "send-anyway" -> QueueAction.SEND_ANYWAY
                        else -> return null
                    },
                )
                "setting" -> PageMessage.Setting(o.req("id"), json.decodeFromJsonElement(SettingName.serializer(), o.getValue("setting")), o.req("value"))
                "earlier" -> PageMessage.Earlier(o.req("id"))
                else -> null
            }
        }.getOrNull()
    }

    fun state(ui: SessionUi): String = message("state") {
        when (val p = ui.phase) {
            SessionPhase.Opening -> put("phase", "opening")
            SessionPhase.Live -> put("phase", "live")
            SessionPhase.Waiting -> put("phase", "waiting")
            is SessionPhase.Closed -> {
                put("phase", "closed")
                put("code", Protocol.json.encodeToJsonElement(ClosedReason.serializer(), p.reason))
                put("message", closedText(p.reason))
            }
            is SessionPhase.Failed -> {
                put("phase", "failed")
                put("code", p.code)
                put("message", p.message)
            }
        }
        put("loadingEarlier", ui.loadingEarlier)
    }

    fun term(facts: TermFacts): String = message("term") {
        put("attention", facts.attention?.let { Protocol.json.encodeToJsonElement(TermAttention.serializer(), it) } ?: JsonNull)
        put("link", facts.link)
        facts.name?.let { put("name", it) }
    }

    /** A `session.snapshot`, `session.patch` or `session.page`, as the host sent it (with `v`). */
    fun frame(msg: HostMessage): String = message("frame") { put("msg", Protocol.encodeHost(msg)) }

    fun snapshot(view: SessionView): String = frame(view.toSnapshot())

    fun markdownClosed(): String = message("markdown.closed") {}

    fun ok(id: String, answered: HostMessage.SessionAnswered? = null): String = message("reply") {
        put("id", id)
        put("ok", true)
        answered?.let { put("answered", Protocol.encodeHost(it)) }
    }

    fun error(id: String, code: String, message: String): String = message("reply") {
        put("id", id)
        put("ok", false)
        put("code", code)
        put("message", message)
    }

    /** Why the host closed it, in the page's language (English). */
    fun closedText(reason: ClosedReason): String = when (reason) {
        ClosedReason.NO_SESSION -> "the agent has no session the host can read"
        ClosedReason.EXITED -> "the agent exited"
        ClosedReason.SWITCHED -> "another agent took over the terminal"
        ClosedReason.HOST -> "the host closed it"
    }

    private fun message(t: String, body: kotlinx.serialization.json.JsonObjectBuilder.() -> Unit): String = buildJsonObject {
        put("v", BRIDGE_VERSION)
        put("t", t)
        body()
    }.toString()

    private fun JsonObject.str(k: String): String? = (get(k) as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
    private fun JsonObject.int(k: String): Int? = (get(k) as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull
    private fun JsonObject.req(k: String): String = str(k) ?: throw IllegalArgumentException("$k missing")
}

/** What the bridge can do with the session: [no.nyta.gjetrlive.core.Sessions.Session]'s calls, as an interface for tests. */
interface BridgeSession {
    suspend fun prompt(text: String, whenTo: PromptWhen, promptId: String)
    suspend fun answer(requestId: String, answer: WaitingAnswer): HostMessage.SessionAnswered
    suspend fun interrupt()
    suspend fun rowAction(promptId: String, action: QueueAction)
    suspend fun setting(setting: SettingName, value: String)
    suspend fun earlier()
    /** Opens it again when the host refused or closed it. */
    fun retry()
}

/**
 * Runs one page's bridge in [scope]: [post] sends a string to the page (the WebView's reply proxy, on the
 * main thread), [onTerminal] opens the terminal tab. Call [receive] with each string the page posts.
 */
class SessionBridge(
    private val scope: CoroutineScope,
    private val session: BridgeSession,
    private val state: Flow<SessionUi>,
    private val current: () -> SessionUi,
    private val applied: Flow<HostMessage>,
    private val term: Flow<TermFacts>,
    private val onTerminal: () -> Unit,
    private val onMarkdown: (PageMessage.Markdown) -> Unit = {},
    private val post: (String) -> Unit,
) {
    private var ready = false
    private var lastTerm: TermFacts? = null
    private val jobs = mutableListOf<Job>()

    fun start() {
        jobs += scope.launch {
            state.map { it.phase to it.loadingEarlier }.distinctUntilChanged().collect { if (ready) post(BridgeCodec.state(current())) }
        }
        jobs += scope.launch {
            term.distinctUntilChanged().collect {
                lastTerm = it
                if (ready) post(BridgeCodec.term(it))
            }
        }
        jobs += scope.launch { applied.collect { if (ready) post(BridgeCodec.frame(it)) } }
    }

    fun stop() {
        jobs.forEach { it.cancel() }
        jobs.clear()
        ready = false
    }

    fun receive(text: String) {
        when (val m = BridgeCodec.decode(text) ?: return) {
            PageMessage.Ready -> {
                // A reload posts `ready` again: everything once more.
                ready = true
                val ui = current()
                post(BridgeCodec.state(ui))
                lastTerm?.let { post(BridgeCodec.term(it)) }
                ui.view?.let { post(BridgeCodec.snapshot(it)) }
            }
            PageMessage.Resync -> {
                val ui = current()
                ui.view?.let { post(BridgeCodec.snapshot(it)) }
                if (ui.phase is SessionPhase.Failed || ui.phase is SessionPhase.Closed) session.retry()
            }
            PageMessage.Terminal -> onTerminal()
            is PageMessage.Markdown -> onMarkdown(m)
            is PageMessage.Request -> scope.launch { post(reply(m)) }
        }
    }

    private suspend fun reply(m: PageMessage.Request): String = try {
        when (m) {
            is PageMessage.Prompt -> session.prompt(m.text, m.whenTo, m.promptId).let { BridgeCodec.ok(m.id) }
            is PageMessage.Answer -> BridgeCodec.ok(m.id, session.answer(m.requestId, m.answer))
            is PageMessage.Interrupt -> session.interrupt().let { BridgeCodec.ok(m.id) }
            is PageMessage.Queue -> session.rowAction(m.promptId, m.action).let { BridgeCodec.ok(m.id) }
            is PageMessage.Setting -> session.setting(m.setting, m.value).let { BridgeCodec.ok(m.id) }
            is PageMessage.Earlier -> session.earlier().let { BridgeCodec.ok(m.id) }
        }
    } catch (e: RequestException) {
        BridgeCodec.error(m.id, e.code, e.message ?: e.code)
    } catch (e: kotlinx.coroutines.CancellationException) {
        throw e
    } catch (e: Exception) {
        BridgeCodec.error(m.id, "internal", e.message ?: e.javaClass.simpleName)
    }
}
