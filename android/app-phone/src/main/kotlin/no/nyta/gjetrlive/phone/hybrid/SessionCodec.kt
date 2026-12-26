// The words of the session page's bridge (design 07, F2; apps/ui/src/native/bridge.ts is the page's end,
// fixtures/bridge holds what goes each way; SessionPageBridge sends and answers them). A shell page's requests
// and its subscription are answered in the same words (ShellPageBridge).
package no.nyta.gjetrlive.phone.hybrid

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import no.nyta.gjetrlive.core.Protocol
import no.nyta.gjetrlive.core.Subs3
import no.nyta.gjetrlive.core.TermAttention

const val BRIDGE_VERSION = 1

/** A Markdown file the page asks the app to open over it (bridge.ts `markdown`). */
data class MarkdownLink(val sessionKey: String, val reference: String)

/** The terminal's facts the view shows (bridge.ts `term`): its attention, and whether the link is up. */
data class TermFacts(val attention: TermAttention?, val link: Boolean, val name: String? = null)

object SessionCodec {
    /** The session's phase as the app sets it; the page reads the rest of it from the subscription. */
    fun state(phase: String): String = message("state") { put("phase", phase) }

    fun term(facts: TermFacts): String = message("term") {
        put("attention", facts.attention?.let { Protocol.json.encodeToJsonElement(TermAttention.serializer(), it) } ?: JsonNull)
        put("link", facts.link)
        facts.name?.let { put("name", it) }
    }

    /** Another agent's turn just ended (design 12). */
    fun finished(addr: String, name: String): String = message("finished") {
        put("addr", addr)
        put("name", name)
    }

    fun markdownClosed(): String = message("markdown.closed") {}

    /** The system's Back, for the page's overlay to close (sent only while one is open). */
    fun back(): String = message("back") {}

    /** A subscription message for a page; the body goes in as the host sent it (the page parses it). */
    fun sub(m: Subs3.Message): String {
        val head = buildJsonObject {
            put("t", m.t)
            m.epoch?.let { put("epoch", it) }
            m.rev?.let { put("rev", it) }
            m.code?.let { put("code", it) }
        }.toString()
        return """{"v":$BRIDGE_VERSION,"t":"sub","m":${head.dropLast(1)},"body":${m.body.ifBlank { "null" }}}}"""
    }

    /** The host's answer to a page's request; the body goes in as it came. */
    fun reply(id: String, rep: Subs3.Rep): String {
        val code = rep.code ?: return """{"v":$BRIDGE_VERSION,"t":"reply","id":${JsonPrimitive(id)},"ok":true,"body":${rep.body.ifBlank { "null" }}}"""
        val message = runCatching { (Protocol.json.parseToJsonElement(rep.body) as? JsonObject)?.get("message") as? JsonPrimitive }.getOrNull()?.contentOrNull
        return error(id, code, message ?: code)
    }

    /** Done, with nothing to say. */
    fun ok(id: String): String = message("reply") {
        put("id", id)
        put("ok", true)
    }

    fun error(id: String, code: String, message: String): String = message("reply") {
        put("id", id)
        put("ok", false)
        put("code", code)
        put("message", message)
    }

    private fun message(t: String, body: JsonObjectBuilder.() -> Unit): String = buildJsonObject {
        put("v", BRIDGE_VERSION)
        put("t", t)
        body()
    }.toString()
}

/** A text of a page's message; null when it is not there or not a text. */
internal fun JsonObject.str(k: String): String? = (get(k) as? JsonPrimitive)?.takeIf { it.isString }?.content
