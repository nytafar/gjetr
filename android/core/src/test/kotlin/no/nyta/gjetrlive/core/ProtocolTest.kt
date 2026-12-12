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

    // Both collect every failing fixture, so a new contract shows all its differences in one run.
    @Test
    fun `every valid fixture decodes and re-encodes to equal JSON`() {
        val failures = files("valid").mapNotNull { file ->
            try {
                val want = Protocol.parse(file.readText())
                val got = roundTrip(file)
                if (want == got) null else "${file.name}: re-encoded differently\n  want $want\n  got  $got"
            } catch (e: Exception) {
                "${file.name}: ${e.message}"
            }
        }
        if (failures.isNotEmpty()) fail(failures.joinToString("\n"))
    }

    @Test
    fun `every invalid fixture is rejected`() {
        val accepted = files("invalid").mapNotNull { file ->
            try {
                roundTrip(file)
                "${file.name} was accepted"
            } catch (_: ProtocolException) {
                null
            } catch (e: IllegalStateException) {
                "${file.name}: ${e.message}"
            }
        }
        if (accepted.isNotEmpty()) fail(accepted.joinToString("\n"))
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
