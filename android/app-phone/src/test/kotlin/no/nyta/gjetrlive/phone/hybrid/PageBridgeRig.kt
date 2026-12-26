// What the tests of both pages' bridges (SessionPageBridgeTest, ShellPageBridgeTest) stand on: the host as the
// store sees it, a page as one load of it, and the messages between them.
package no.nyta.gjetrlive.phone.hybrid

import java.io.File
import kotlinx.coroutines.test.TestScope
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import no.nyta.gjetrlive.core.Subs3
import no.nyta.gjetrlive.core.Transport3

/** fixtures/bridge: a sample of every message, which the pages' tests read too. */
internal val bridgeFixtures = File(System.getProperty("gjetr.bridgeFixtures") ?: "../../fixtures/bridge")

internal fun json(text: String): JsonElement = Json.parseToJsonElement(text)
internal fun JsonObject.field(k: String): String? = (get(k) as? JsonPrimitive)?.content

/** The host as the store sees it: what it was sent, and what it says. */
internal class StoreHost(val subs: Subs3) {
    val wire = mutableListOf<Pair<JsonObject, String?>>()
    /** The subscriptions the last hello named. */
    var held = emptyList<JsonObject>()
    private val port = Subs3.Port { h, b -> wire += h to b; true }

    fun up() = subs.attach(port) { held = it; true }
    fun down() = subs.detach(port)
    fun sent(t: String) = wire.filter { it.first.field("t") == t }

    private fun control(body: String, vararg header: Pair<String, JsonPrimitive>) {
        subs.onControl(Transport3.Control(0, JsonObject(header.toMap()), body.encodeToByteArray()))
    }

    /** A message of the subscription last asked for. */
    fun says(t: String, rev: Long, body: String = body(t, rev)) =
        control(body, "t" to JsonPrimitive(t), "sub" to JsonPrimitive(sent("sub").last().first.field("sub")!!.toInt()), "epoch" to JsonPrimitive("e1"), "rev" to JsonPrimitive(rev))

    /** Ends the subscription last asked for. */
    fun ends(code: String) =
        control("{}", "t" to JsonPrimitive("sub.end"), "sub" to JsonPrimitive(sent("sub").last().first.field("sub")!!.toInt()), "code" to JsonPrimitive(code))

    /** Answers the last request. */
    fun rep(body: String, code: String? = null) {
        val rid = "rid" to JsonPrimitive(sent("req").last().first.field("rid"))
        if (code == null) control(body, "t" to JsonPrimitive("rep"), rid) else control(body, "t" to JsonPrimitive("rep"), rid, "code" to JsonPrimitive(code))
    }
}

internal fun TestScope.host(): StoreHost = StoreHost(Subs3(backgroundScope)).also { it.up() }

/** What one loaded page is sent. */
internal class Loaded {
    val got = mutableListOf<String>()
}

/** A sample body; a snapshot's is long, since the store asks for the whole again once its patches outweigh it. */
private fun body(t: String, rev: Long) = if (t == "sub.snap") """{"rev":$rev,"all":"${"x".repeat(200)}"}""" else """{"rev":$rev}"""

/** What the page is sent when the host [StoreHost.says] it. */
internal fun sub(t: String, rev: Long) = """{"v":1,"t":"sub","m":{"t":"$t","epoch":"e1","rev":$rev,"body":${body(t, rev)}}}"""
internal fun req(body: String, id: String = "q1") = """{"v":1,"t":"req","id":"$id","body":$body}"""
internal fun failed(id: String, code: String, message: String) = json("""{"v":1,"t":"reply","id":"$id","ok":false,"code":"$code","message":"$message"}""")
