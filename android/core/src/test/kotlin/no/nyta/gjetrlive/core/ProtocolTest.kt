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

    /**
     * What the app neither sends nor reads, so it is not in its vocabulary: v1's workspace and session streams and
     * the pages' requests (protocol 3 passes those on unopened), `sync`, the CLI's `term.pending`/`term.answer`
     * and `agent.*` by address. They go from fixtures/protocol when the host stops speaking them (#37).
     */
    private val notThePhones = Regex("""^(client|host)\.(sync|workspace(\.(sync|patch))?|session\.(open|close|earlier|prompt|queue|answer|interrupt|setting|complete|item|job|snapshot|patch|page|closed|completions|itemData)|term\.(mark|start|started|stop|pending|answer|waiting)|agent\.(send|receipt|read|screen))(\.|$)""")

    private fun files(kind: String): List<File> =
        dir.resolve(kind).listFiles { f -> f.name.endsWith(".json") && !notThePhones.containsMatchIn(f.name) }!!.sortedBy { it.name }.also {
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
    fun `a delegation outcome is optional and an unknown one decodes as UNKNOWN`() {
        val event = """{"v":1,"t":"event","at":"x","lineId":"cos","event":{"type":"delegation","delegationId":"d1","state":"done"%s}}"""
        fun outcome(extra: String) = ((Protocol.decodeHostText(event.format(extra)) as HostMessage.Event).event as LineEvent.Delegation).outcome
        assertNull(outcome(""))
        assertEquals(DelegationOutcome.SENT, outcome(""","outcome":"sent""""))
        assertEquals(DelegationOutcome.UNKNOWN, outcome(""","outcome":"pondered""""))
        val history = """{"v":1,"t":"line.history","reqId":"r","lineId":"cos","items":[{"at":"x","kind":"result","text":"t","outcome":"later"}]}"""
        assertEquals(DelegationOutcome.UNKNOWN, (Protocol.decodeHostText(history) as HostMessage.LineHistory).items.single().outcome)
    }

    @Test
    fun `wire names of codes`() {
        assertEquals("not-logged-in", RejectCode.NOT_LOGGED_IN.wire)
        assertEquals("taken-over", EndReason.TAKEN_OVER.wire)
    }
}
