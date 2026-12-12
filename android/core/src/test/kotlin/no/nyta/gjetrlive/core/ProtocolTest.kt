package no.nyta.gjetrlive.core

import kotlinx.serialization.json.JsonElement
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File

/** Level 0 (design 02, ch. 7): every protocol fixture, as in packages/protocol. */
class ProtocolTest {
    private val dir = File(System.getProperty("gjetr.fixtures") ?: "../../fixtures", "protocol")

    private fun files(kind: String): List<File> =
        dir.resolve(kind).listFiles { f -> f.name.endsWith(".json") }!!.sortedBy { it.name }.also {
            assertTrue("no fixtures in ${dir.resolve(kind)}", it.isNotEmpty())
        }

    private fun roundTrip(file: File): JsonElement {
        val element = Protocol.parse(file.readText())
        return if (file.name.startsWith("client.")) {
            Protocol.encodeClient(Protocol.decodeClient(element) ?: error("${file.name}: unknown t"))
        } else {
            Protocol.encodeHost(Protocol.decodeHost(element) ?: error("${file.name}: unknown t"))
        }
    }

    @Test
    fun `every valid fixture decodes and re-encodes to equal JSON`() {
        for (file in files("valid")) {
            assertEquals(file.name, Protocol.parse(file.readText()), roundTrip(file))
        }
    }

    @Test
    fun `every invalid fixture is rejected`() {
        for (file in files("invalid")) {
            try {
                roundTrip(file)
                fail("${file.name} was accepted")
            } catch (_: ProtocolException) {
                // expected
            }
        }
    }

    @Test
    fun `unknown message types decode to null and unknown fields are ignored`() {
        assertNull(Protocol.decodeHostText("""{"v":1,"t":"future.thing","x":1}"""))
        val m = Protocol.decodeHostText("""{"v":1,"t":"lines","lines":[],"extra":true}""")
        assertEquals(HostMessage.Lines(emptyList()), m)
    }

    @Test
    fun `wire names of codes`() {
        assertEquals("not-logged-in", RejectCode.NOT_LOGGED_IN.wire)
        assertEquals("taken-over", EndReason.TAKEN_OVER.wire)
    }
}
