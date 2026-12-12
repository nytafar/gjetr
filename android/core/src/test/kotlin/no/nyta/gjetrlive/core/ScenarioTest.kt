package no.nyta.gjetrlive.core

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import no.nyta.gjetrlive.core.testing.FAKE_OFFER_SDP
import no.nyta.gjetrlive.core.testing.FakeConnector
import no.nyta.gjetrlive.core.testing.FakeMediaPeer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.Parameterized
import java.io.File

/**
 * Level 3 (design 02, ch. 7): runs every fixtures/client-scenarios/\*.jsonl against CallClient, with
 * the format in that folder's README. Same rules as packages/client/test/scenarios.test.ts.
 * The fake clock is the test scheduler's virtual time.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(Parameterized::class)
class ScenarioTest(private val name: String) {
    companion object {
        private val dir = File(System.getProperty("gjetr.fixtures") ?: "../../fixtures", "client-scenarios")

        @JvmStatic
        @Parameterized.Parameters(name = "{0}")
        fun scenarios(): List<String> = dir.listFiles { f -> f.name.endsWith(".jsonl") }!!.map { it.name }.sorted().also {
            assertTrue("no scenarios in $dir", it.isNotEmpty())
        }
    }

    private val stateJson = Json { encodeDefaults = true; explicitNulls = true }

    @Test
    fun scenario() = run(File(dir, name))

    private class Bindings {
        var callId: String? = null

        fun fill(v: JsonElement): JsonElement = when {
            v is JsonPrimitive && v.isString && v.content == "\$callId" -> JsonPrimitive(callId ?: error("\$callId used before it was bound"))
            v is JsonPrimitive && v.isString && v.content == "\$offer" -> JsonPrimitive(FAKE_OFFER_SDP)
            v is JsonArray -> JsonArray(v.map(::fill))
            v is JsonObject -> JsonObject(v.mapValues { fill(it.value) })
            else -> v
        }

        /** Exact match with placeholders (for `out`). */
        fun match(expected: JsonElement, actual: JsonElement?, path: String) {
            if (expected.isPlaceholder("\$any")) return
            if (expected.isPlaceholder("\$offer")) return check(actual == JsonPrimitive(FAKE_OFFER_SDP), path, expected, actual)
            if (expected.isPlaceholder("\$callId")) {
                check(actual is JsonPrimitive && actual.isString, path, expected, actual)
                if (callId == null) callId = (actual as JsonPrimitive).content
                return check(actual == JsonPrimitive(callId), path, expected, actual)
            }
            when (expected) {
                is JsonArray -> {
                    check(actual is JsonArray && actual.size == expected.size, path, expected, actual)
                    expected.forEachIndexed { i, e -> match(e, (actual as JsonArray)[i], "$path[$i]") }
                }
                is JsonObject -> {
                    check(actual is JsonObject && actual.keys == expected.keys, path, expected, actual)
                    for ((k, e) in expected) match(e, (actual as JsonObject)[k], "$path.$k")
                }
                else -> check(actual == expected, path, expected, actual)
            }
        }

        /** Subset match (for `state`). */
        fun subset(expected: JsonElement, actual: JsonElement?, path: String) {
            if (expected.isPlaceholder("\$any")) return
            if (expected.isPlaceholder("\$callId")) return check(actual == JsonPrimitive(callId), path, expected, actual)
            when (expected) {
                is JsonNull -> check(actual == JsonNull, path, expected, actual)
                is JsonArray -> {
                    check(actual is JsonArray && actual.size == expected.size, path, expected, actual)
                    expected.forEachIndexed { i, e -> subset(e, (actual as JsonArray)[i], "$path[$i]") }
                }
                is JsonObject -> {
                    check(actual is JsonObject, path, expected, actual)
                    for ((k, e) in expected) subset(e, (actual as JsonObject)[k], "$path.$k")
                }
                else -> check(actual == expected, path, expected, actual)
            }
        }

        private fun JsonElement.isPlaceholder(name: String) = this is JsonPrimitive && isString && content == name
        private fun check(ok: Boolean, path: String, expected: JsonElement, actual: JsonElement?) {
            if (!ok) throw AssertionError("$path: expected $expected, got $actual")
        }
    }

    private fun run(file: File): Unit = runTest {
        val steps = file.readLines().filter { it.isNotBlank() }.map { Json.parseToJsonElement(it).jsonObject }
        val conn = FakeConnector()
        val peers = mutableListOf<FakeMediaPeer>()
        val client = CallClient(
            connector = conn, endpoint = "ws://test#t", device = LocalDevice(DeviceKind.PHONE, "test"),
            mediaFactory = { FakeMediaPeer().also(peers::add) }, scope = backgroundScope,
            app = AppInfo("test", "0"),
        )
        val b = Bindings()
        var consumed = 0
        settle()
        for ((i, step) in steps.withIndex()) {
            val where = "${file.name}:${i + 1}"
            step["out"]?.let { out ->
                val actual = conn.sent.getOrNull(consumed) ?: throw AssertionError("$where: expected a sent message $out")
                b.match(out, Protocol.encodeClient(actual), where)
                consumed++
            }
            step["in"]?.let { conn.deliver(Protocol.decodeHost(b.fill(it)) ?: error("$where: unknown t")) }
            step["do"]?.jsonObject?.let { d ->
                when {
                    "dial" in d -> backgroundScope.launch { client.dial(d.getValue("dial").jsonPrimitive.content) }
                    "hangUp" in d -> backgroundScope.launch { client.hangUp() }
                    "mute" in d -> client.setMuted(d.getValue("mute").jsonPrimitive.boolean)
                    // Spec 03 verbs (host track: `hold`, `markHeard`). The markHeard argument's keys aren't
                    // in the README yet, so both spellings of each are taken.
                    "hold" in d -> client.setHeld(d.getValue("hold").jsonPrimitive.boolean)
                    "markHeard" in d -> {
                        val h = d.getValue("markHeard").jsonObject
                        val line = (h["line"] ?: h.getValue("lineId")).jsonPrimitive.content
                        val ids = (h["delegationIds"] ?: h.getValue("ids")).jsonArray.map { it.jsonPrimitive.content }
                        backgroundScope.launch { client.markHeard(line, ids) }
                    }
                    "sendText" in d -> {
                        val s = d.getValue("sendText").jsonObject
                        backgroundScope.launch { client.sendText(s.getValue("line").jsonPrimitive.content, s.getValue("text").jsonPrimitive.content) }
                    }
                    "media" in d -> peers.last().emit(Protocol.json.decodeFromJsonElement(MediaState.serializer(), d.getValue("media")))
                    "link" in d -> if (d.getValue("link").jsonPrimitive.content == "down") conn.drop() else conn.up = true
                    "advance" in d -> advanceTimeBy(d.getValue("advance").jsonPrimitive.long)
                    else -> error("$where: unknown do $d")
                }
            }
            step["state"]?.let { b.subset(it, stateJson.encodeToJsonElement(ClientState.serializer(), client.state.value), "$where state") }
            settle()
        }
        assertEquals("${file.name}: unconsumed sent messages", emptyList<ClientMessage>(), conn.sent.drop(consumed))
        client.close()
        settle()
    }

    private fun TestScope.settle() = runCurrent()
}
