package no.nyta.gjetrlive.core

import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.junit.Test

/**
 * The spec-03 additions, from the spec's shapes. fixtures/protocol is owned by the host track and
 * checked by ProtocolTest; these pin the Kotlin side until (and after) those fixtures land.
 */
class Round2ProtocolTest {
    private fun host(text: String): HostMessage = Protocol.decodeHostText(text) ?: error("unknown t")
    private fun client(text: String): ClientMessage = Protocol.decodeClient(Protocol.parse(text)) ?: error("unknown t")

    private fun assertRoundTripHost(text: String) = assertEquals(Protocol.parse(text), Protocol.encodeHost(host(text)))
    private fun assertRoundTripClient(text: String) = assertEquals(Protocol.parse(text), Protocol.encodeClient(client(text)))

    private fun rejected(block: () -> Unit) {
        try {
            block()
            fail("accepted")
        } catch (_: ProtocolException) {
            // expected
        }
    }

    @Test
    fun `line info with every new field`() {
        val text = """{"v":1,"t":"lines","lines":[
            {"id":"cos","kind":"cos","title":"Chief of Staff","state":"idle","unheard":15,"pinned":true,"activity":"working"},
            {"id":"hc:a","kind":"session","title":"hvelv","state":"working","unheard":0,"machine":"lasse-x1",
             "activity":"waiting","agent":"claude-code","where":"hvelv / hvelv: workspace per vault?",
             "cwd":"/home/lasse/hvelv","changedAt":"2026-12-12T13:05:46.000Z"}]}"""
        assertRoundTripHost(text)
        val lines = (host(text) as HostMessage.Lines).lines
        assertEquals(true, lines[0].pinned)
        assertEquals(LineActivity.WAITING, lines[1].activity)
        assertEquals("hvelv / hvelv: workspace per vault?", lines[1].where)
    }

    @Test
    fun `old line info still decodes and new fields stay out on encode`() {
        assertRoundTripHost("""{"v":1,"t":"lines","lines":[{"id":"cos","kind":"cos","title":"CoS","state":"idle","unheard":0}]}""")
    }

    @Test
    fun `unknown activity is rejected`() {
        rejected { host("""{"v":1,"t":"lines","lines":[{"id":"a","kind":"session","title":"a","state":"idle","unheard":0,"activity":"sleeping"}]}""") }
        rejected { host("""{"v":1,"t":"lines","lines":[{"id":"a","kind":"session","title":"a","state":"idle","unheard":0,"pinned":"yes"}]}""") }
    }

    @Test
    fun `client requests`() {
        assertRoundTripClient("""{"v":1,"t":"line.read","reqId":"r1","lineId":"hc:a","lines":200}""")
        assertRoundTripClient("""{"v":1,"t":"line.read","reqId":"r1","lineId":"hc:a"}""")
        assertRoundTripClient("""{"v":1,"t":"line.history","reqId":"r2","lineId":"cos","limit":50}""")
        assertRoundTripClient("""{"v":1,"t":"line.history","reqId":"r2","lineId":"cos"}""")
        assertRoundTripClient("""{"v":1,"t":"line.heard","lineId":"cos","delegationIds":["d1","d2"]}""")
        assertRoundTripClient("""{"v":1,"t":"call.state","callId":"c1","held":true}""")
        assertEquals(ClientMessage.LineHistory("r2", "cos", 50), client("""{"v":1,"t":"line.history","reqId":"r2","lineId":"cos","limit":50}"""))
    }

    @Test
    fun `bad client requests are rejected`() {
        rejected { client("""{"v":1,"t":"line.read","lineId":"hc:a"}""") }
        rejected { client("""{"v":1,"t":"line.read","reqId":"","lineId":"hc:a"}""") }
        rejected { client("""{"v":1,"t":"line.read","reqId":"r","lineId":"hc:a","lines":1.5}""") }
        rejected { client("""{"v":1,"t":"line.history","reqId":"r","lineId":"cos","limit":"50"}""") }
        rejected { client("""{"v":1,"t":"line.heard","lineId":"cos"}""") }
        rejected { client("""{"v":1,"t":"line.heard","lineId":"cos","delegationIds":[""]}""") }
        rejected { client("""{"v":1,"t":"call.state","callId":"c1","held":"yes"}""") }
        rejected { client("""{"v":1,"t":"call.state","callId":"c1","held":"true"}""") }
        rejected { client("""{"v":1,"t":"line.read","reqId":"r","lineId":"hc:a","lines":"200"}""") }
        rejected { client("""{"v":1,"t":"line.read","reqId":"r","lineId":"hc:a","lines":0}""") }
    }

    @Test
    fun `host answers`() {
        assertRoundTripHost("""{"v":1,"t":"line.screen","reqId":"r1","lineId":"hc:a","text":"$ ls\nREADME.md","at":"2026-12-12T13:00:00.000Z"}""")
        val history = """{"v":1,"t":"line.history","reqId":"r2","lineId":"cos","items":[
            {"at":"2026-12-12T12:00:00.000Z","kind":"said","text":"Hvor mange filer?"},
            {"at":"2026-12-12T12:00:01.000Z","kind":"heard","text":"Jeg spør."},
            {"at":"2026-12-12T12:00:02.000Z","kind":"delegation","text":"Tell filer","delegationId":"d1"},
            {"at":"2026-12-12T12:01:00.000Z","kind":"result","text":"42 filer","delegationId":"d1","unheard":true}]}"""
        assertRoundTripHost(history)
        val items = (host(history) as HostMessage.LineHistory).items
        assertEquals(listOf(HistoryKind.SAID, HistoryKind.HEARD, HistoryKind.DELEGATION, HistoryKind.RESULT), items.map { it.kind })
        assertEquals(true, items.last().unheard)
        assertRoundTripHost("""{"v":1,"t":"error","code":"not-a-terminal","message":"CoS is not a terminal","fatal":false,"reqId":"r1"}""")
    }

    @Test
    fun `bad host answers are rejected`() {
        rejected { host("""{"v":1,"t":"line.screen","reqId":"r1","lineId":"hc:a","text":"x"}""") }
        rejected { host("""{"v":1,"t":"line.screen","lineId":"hc:a","text":"x","at":"now"}""") }
        rejected { host("""{"v":1,"t":"line.history","reqId":"r2","lineId":"cos","items":[{"at":"x","kind":"thought","text":"x"}]}""") }
        rejected { host("""{"v":1,"t":"line.history","reqId":"r2","lineId":"cos"}""") }
        rejected { host("""{"v":1,"t":"error","code":"x","message":"x","fatal":false,"reqId":""}""") }
    }
}
