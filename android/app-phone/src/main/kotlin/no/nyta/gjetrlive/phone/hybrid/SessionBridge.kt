// What the app says to the session page that is not the session itself (design 07, F2;
// apps/ui/src/native/bridge.ts is the page's end, fixtures/bridge holds what goes each way): the terminal's
// facts, Back, and a refusal. SessionBridge3 runs the bridge and reads what the page says.
package no.nyta.gjetrlive.phone.hybrid

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import no.nyta.gjetrlive.core.Protocol
import no.nyta.gjetrlive.core.TermAttention

const val BRIDGE_VERSION = 1

/** A Markdown file the page asks the app to open over it (bridge.ts `markdown`). */
data class MarkdownLink(val sessionKey: String, val reference: String)

/** The terminal's facts the view shows (bridge.ts `term`): its attention, and whether the link is up. */
data class TermFacts(val attention: TermAttention?, val link: Boolean, val name: String? = null)

object BridgeCodec {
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

    private fun message(t: String, body: JsonObjectBuilder.() -> Unit): String = buildJsonObject {
        put("v", BRIDGE_VERSION)
        put("t", t)
        body()
    }.toString()
}
