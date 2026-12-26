package no.nyta.gjetrlive.core

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File

/**
 * Protocol 3's fixtures (design 11, `fixtures/protocol3`): every message reads back from its bytes to its
 * header and body; what the shell opens (calls, lines, terminals, alerts) decodes; what goes to the pages is
 * routed by its header alone, also when its body is a kind nobody here knows or not JSON at all.
 */
class Protocol3FixturesTest {
    private val root = File(System.getProperty("gjetr.fixtures") ?: "../../fixtures").resolve("protocol3")

    private fun hex(s: String) = ByteArray(s.length / 2) { s.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
    private fun json(f: File) = Protocol.json.parseToJsonElement(f.readText()).jsonObject
    private fun binary() = json(root.resolve("binary.json"))
    private fun sample(name: String) = json(root.resolve("valid/$name.json"))

    private fun whole(parts: JsonArray): Transport3.Control {
        val joiner = Parts3()
        var out: Transport3.Control? = null
        for (p in parts) out = joiner.add(Wire3.decode(hex(p.jsonPrimitive.content)) as Transport3.Control)
        return out ?: error("incomplete")
    }

    @Test
    fun `every message reads back to its header and body`() {
        assumeTrue("no $root", root.exists())
        for (m in binary()["messages"]!!.jsonArray) {
            val name = m.jsonObject["name"]!!.jsonPrimitive.content
            val f = sample(name)
            val c = whole(m.jsonObject["parts"]!!.jsonArray)
            assertEquals(name, f["header"], c.header)
            val text = f["bodyText"]?.jsonPrimitive?.content
            when {
                text != null -> assertEquals(name, text, c.body.decodeToString())
                c.body.isEmpty() -> assertTrue(name, f["body"] == null)
                else -> assertEquals(name, f["body"], Protocol3.body(c))
            }
        }
    }

    @Test
    fun `the shell opens calls, lines, terminals and alerts`() {
        assumeTrue("no $root", root.exists())
        var opened = 0
        for (m in binary()["messages"]!!.jsonArray) {
            val name = m.jsonObject["name"]!!.jsonPrimitive.content
            if (!name.startsWith("host.")) continue
            val f = sample(name)
            if (f["opens"]!!.jsonPrimitive.content != "shell") continue
            val c = whole(m.jsonObject["parts"]!!.jsonArray)
            when {
                c.t == "term.info" -> {
                    val info = Protocol3.termInfo(c)
                    assertEquals(name, "t7", info.addr)
                    if (name == "host.term.info.agent") {
                        assertEquals(SessionAgent.CLAUDE_CODE, info.session)
                        assertEquals("hc:t7", info.lineId)
                        assertTrue(info.isAgent && info.error)
                    }
                    opened++
                }
                c.t == "sub.snap" -> {
                    val a = Protocol3.alerts(c)
                    assertTrue(name, a.alerts.all { it.usable })
                    opened++
                }
                c.t == "lines" || c.t == "snapshot" || c.t == "event" || c.t.startsWith("call.") || c.t.startsWith("term.attached") || c.t == "term.closed" -> {
                    assertNotNull(name, Protocol3.hostV1(c))
                    opened++
                }
            }
        }
        assertTrue("only $opened opened", opened >= 9)
    }

    @Test
    fun `an alert set carries what Allow and Deny need`() {
        assumeTrue("no $root", root.exists())
        val m = binary()["messages"]!!.jsonArray.first { it.jsonObject["name"]!!.jsonPrimitive.content == "host.sub.snap.alerts" }
        val a = Protocol3.alerts(whole(m.jsonObject["parts"]!!.jsonArray))
        val p = a.alerts.first { it.kind == "permission" && it.request != null }
        assertEquals(emptyList<String>(), a.alerts.first { it.kind == "permission" && it.request == null }.actions)
        assertEquals("t7", p.addr)
        assertEquals("toolu_5", p.request!!.id)
        assertEquals(listOf("approve", "deny"), p.actions)
        assertEquals(3, a.summary.needs)
        assertEquals(setOf("permission", "question", "done", "error", "machine-down"), a.alerts.map { it.kind }.toSet())
    }

    @Test
    fun `what goes to the pages is routed by the header alone`() {
        assumeTrue("no $root", root.exists())
        for (name in listOf("host.sub.snap.session.unknown", "host.sub.event.opaque", "host.sub.snap.session.long", "host.rep.answered")) {
            val m = binary()["messages"]!!.jsonArray.first { it.jsonObject["name"]!!.jsonPrimitive.content == name }
            val parts = m.jsonObject["parts"]!!.jsonArray
            val c = whole(parts)
            // Routing reads only these; the body is passed on as the bytes that came, never parsed.
            assertTrue(name, c.sub != null || c.rid != null)
            val sent = parts.map { Wire3.decode(hex(it.jsonPrimitive.content)) as Transport3.Control }.fold(ByteArray(0)) { acc, p -> acc + p.body }
            assertArrayEquals(name, sent, c.body)
        }
    }

    @Test
    fun `frames decode and broken messages are refused`() {
        assumeTrue("no $root", root.exists())
        for (f in binary()["frames"]!!.jsonArray.map { it.jsonObject }) {
            when (val d = Wire3.decode(hex(f["hex"]!!.jsonPrimitive.content))) {
                is Transport3.Term -> {
                    assertEquals(f["streamId"]!!.jsonPrimitive.long, d.streamId)
                    assertEquals(f["kind"]!!.jsonPrimitive.long.toInt(), d.kind)
                    assertArrayEquals(hex(f["payloadHex"]!!.jsonPrimitive.content), d.payload)
                    assertArrayEquals(hex(f["hex"]!!.jsonPrimitive.content), Wire3.term(d.streamId, d.kind, d.payload))
                }
                is Transport3.Pipe -> assertArrayEquals(hex(f["payloadHex"]!!.jsonPrimitive.content), d.data)
                is Transport3.Control -> fail("a frame read as control")
            }
        }
        for (f in binary()["invalid"]!!.jsonArray.map { it.jsonObject }) {
            try {
                Wire3.decode(hex(f["hex"]!!.jsonPrimitive.content))
                fail("accepted ${f["name"]}")
            } catch (_: WireException) {
            }
        }
    }

    @Test
    fun `writes control messages and parts as the fixtures have them`() {
        assumeTrue("no $root", root.exists())
        for (name in listOf("client.ping", "host.sub.snap.session.long", "client.sub.alerts")) {
            val m = binary()["messages"]!!.jsonArray.first { it.jsonObject["name"]!!.jsonPrimitive.content == name }.jsonObject
            val f = sample(name)
            val body = f["body"]?.let { it.toString().encodeToByteArray() } ?: ByteArray(0)
            val parts = Wire3.controlParts(f["header"] as JsonObject, body)
            assertEquals(name, m["parts"]!!.jsonArray.map { it.jsonPrimitive.content }, parts.map { p -> p.joinToString("") { "%02x".format(it) } })
        }
        assertEquals(Protocol3.WHAT_ALERTS, (sample("client.sub.alerts")["body"] as JsonObject).toString())
        assertEquals(Protocol3.WHAT_WORKSPACE, (sample("client.sub.workspace")["body"] as JsonObject).toString())
        assertEquals(Protocol3.whatSession("t7"), (sample("client.sub.session")["body"] as JsonObject).toString())
        assertTrue(JsonPrimitive("x").isString)
    }
}
