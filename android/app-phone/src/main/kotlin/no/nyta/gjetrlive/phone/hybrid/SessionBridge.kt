// What the session page and the app say to each other that is not the session itself (design 07, F2;
// apps/ui/src/native/bridge.ts is the page's end, fixtures/bridge holds what goes each way): the page's
// messages, the terminal's facts, and the replies. SessionBridge3 runs the bridge over protocol 3.
package no.nyta.gjetrlive.phone.hybrid

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import no.nyta.gjetrlive.core.Protocol
import no.nyta.gjetrlive.core.PromptWhen
import no.nyta.gjetrlive.core.QueueAction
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
    /** Something over the session the system's Back should close first (the image viewer, ADR-0018), or none. */
    data class Overlay(val open: Boolean) : PageMessage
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
                "overlay" -> PageMessage.Overlay((o["open"] as? JsonPrimitive)?.booleanOrNull ?: return null)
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

    fun term(facts: TermFacts): String = message("term") {
        put("attention", facts.attention?.let { Protocol.json.encodeToJsonElement(TermAttention.serializer(), it) } ?: JsonNull)
        put("link", facts.link)
        facts.name?.let { put("name", it) }
    }

    fun markdownClosed(): String = message("markdown.closed") {}

    /** The system's Back, for the page's overlay to close (sent only while one is open). */
    fun back(): String = message("back") {}

    fun error(id: String, code: String, message: String): String = message("reply") {
        put("id", id)
        put("ok", false)
        put("code", code)
        put("message", message)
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
