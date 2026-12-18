package no.nyta.gjetrlive.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * What the phone still reads and sends of the spec-05 messages (protocol 3 hands the pages the session
 * itself): the pending requests a notification answers, the answers, the host's settings, start/stop
 * and focus. These pin the Kotlin side's shapes and its closed unions.
 */
class SessionProtocolTest {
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

    private val pendings = listOf(
        """{"kind":"question","id":"q1","answerable":{"now":"later","why":"fase 3","voice":true},"questions":[{"header":"H","question":"Q?",
            "multiSelect":false,"options":[{"label":"A","description":"a","recommended":true},{"label":"B"}]}],"allowOther":true}""",
        """{"kind":"permission","id":"p1","answerable":{"now":"later","voice":true},"tool":"Bash","title":"rm -rf build","command":"rm -rf build",
            "body":"…","bodyCut":{"omitted":5},"reason":"clean","options":[{"id":"allow","label":"Yes"},{"id":"allow-always","label":"Yes, and don't ask again"},{"id":"deny","label":"No"}]}""",
        """{"kind":"plan","id":"pl1","answerable":{"now":"later","voice":false},"md":"# Plan","slug":"x"}""",
        """{"kind":"trust","id":"tr1","answerable":{"now":"yes","voice":true},"folder":"/home/user/new"}""",
        """{"kind":"codex-command","id":"b:1:r7","answerable":{"now":"yes","voice":true},"command":"npm test","cwd":"/rig","reason":"run tests",
            "decisions":["accept","acceptForSession","decline"],"state":"open"}""",
        """{"kind":"other","id":"o1","answerable":{"now":"terminal","voice":false},"label":"Filendring","msg":"approve edit"}""",
    )

    private fun pendingRoundTrip(text: String) {
        val decoded = Protocol.json.decodeFromString(PendingRequest.serializer(), text)
        assertEquals(Protocol.parse(text), Protocol.json.encodeToJsonElement(PendingRequest.serializer(), decoded))
    }

    @Test
    fun `every pending kind round-trips, and the closed union rejects what it does not know`() {
        for (p in pendings) pendingRoundTrip(p)
        val bad = """{"kind":"codex-command","id":"x","answerable":{"now":"maybe","voice":true},"command":"c","cwd":"/","decisions":[],"state":"open"}"""
        try {
            Protocol.json.decodeFromString(PendingRequest.serializer(), bad)
            fail("accepted")
        } catch (_: IllegalArgumentException) {
            // expected (SerializationException is one)
        }
    }

    @Test
    fun `answered, settings, started`() {
        assertRoundTripHost("""{"v":1,"t":"session.answered","reqId":"r3","ok":true,"sent":"Allow (accept)","outcome":"sent"}""")
        assertRoundTripHost("""{"v":1,"t":"session.answered","reqId":"r3","ok":false,"outcome":"gone","error":"request-gone"}""")
        assertRoundTripHost("""{"v":1,"t":"host.settings","requireTap":true}""")
        assertRoundTripHost("""{"v":1,"t":"session.image","reqId":"r5","mediaType":"image/png","data":"iVBORw=="}""")
        rejected { host("""{"v":1,"t":"session.image","reqId":"r5","mediaType":"","data":"iVBORw=="}""") }
        rejected { host("""{"v":1,"t":"host.settings","requireTap":"yes"}""") }
        assertRoundTripHost("""{"v":1,"t":"term.started","reqId":"r4","addr":"t12","lineId":"hc:t12"}""")
        assertRoundTripHost("""{"v":1,"t":"term.started","reqId":"r4","addr":"t12"}""")
    }

    @Test
    fun `client messages`() {
        assertRoundTripClient("""{"v":1,"t":"session.readMarkdown","reqId":"r","sessionKey":"k","reference":"notes/a.md"}""")
        assertRoundTripClient("""{"v":1,"t":"session.readImage","reqId":"r","sessionKey":"k","record":"u-1","index":0}""")
        rejected { client("""{"v":1,"t":"session.readImage","reqId":"r","sessionKey":"k","record":"","index":0}""") }
        rejected { client("""{"v":1,"t":"session.readImage","reqId":"r","sessionKey":"k","record":"u-1","index":-1}""") }
        assertRoundTripClient("""{"v":1,"t":"term.decide","reqId":"r","addr":"t7","requestId":"b:1:r7","decision":"approve"}""")
        rejected { client("""{"v":1,"t":"term.decide","reqId":"r","addr":"t7","requestId":"b:1:r7","decision":"maybe"}""") }
        assertRoundTripClient("""{"v":1,"t":"host.setting","reqId":"r","requireTap":false}""")
    }

    @Test
    fun `start, stop, focus and the new Term fields`() {
        assertRoundTripClient("""{"v":1,"t":"term.start","reqId":"r","machine":"mac","cwd":"/home/user/x","agent":"codex","spaceId":"s1","name":"fix","prompt":"hei"}""")
        assertRoundTripClient("""{"v":1,"t":"term.start","reqId":"r","cwd":"/home/user/x","agent":"shell"}""")
        rejected { client("""{"v":1,"t":"term.start","reqId":"r","cwd":"/x","agent":"gemini"}""") }
        rejected { client("""{"v":1,"t":"term.start","reqId":"r","agent":"claude"}""") }
        assertRoundTripClient("""{"v":1,"t":"term.stop","reqId":"r","addr":"t7","how":"kill"}""")
        assertRoundTripClient("""{"v":1,"t":"term.stop","reqId":"r","addr":"t7","how":"interrupt"}""")
        assertRoundTripClient("""{"v":1,"t":"ui.focus","rev":3,"view":"session","addr":"t7","lineId":"hc:t7","turnId":"u14","requestId":"b:1:r7","following":true}""")
        assertRoundTripClient("""{"v":1,"t":"ui.focus","rev":0,"view":"cos","lineId":"cos"}""")
        rejected { client("""{"v":1,"t":"ui.focus","rev":1,"view":"sideways"}""") }
        assertRoundTripClient("""{"v":1,"t":"claude.hook","reqId":"r","machine":"mac","action":"install"}""")
        assertRoundTripClient("""{"v":1,"t":"claude.hook","reqId":"r","action":"check"}""")
        assertRoundTripHost("""{"v":1,"t":"claude.hook.state","reqId":"r","machine":"mac","state":"refused","why":"settings.json is not JSON"}""")
        assertRoundTripClient("""{"v":1,"t":"term.start","reqId":"r","cwd":"/x","agent":"codex-plain"}""")
        rejected { client("""{"v":1,"t":"claude.hook","reqId":"r","action":"remove"}""") }

        val term = """{"v":1,"t":"workspace.patch","rev":4,"terms":[{"addr":"t7","machine":"x","agent":"codex","isAgent":true,"cwd":"/","attention":"blocked",
            "turn":2,"pinned":false,"session":"codex","request":{"id":"b:1:r7","kind":"codex-command","summary":"npm test","decidable":true}},
            {"addr":"t8","machine":"x","agent":"codex","isAgent":true,"cwd":"/","attention":"idle","turn":0,"pinned":false,
             "sessionWhy":"Codex started outside Gjetr. Start it as Codex (managed) for the session view."}]}"""
        assertRoundTripHost(term)
        val t = (host(term) as HostMessage.WorkspacePatch).terms!!
        assertEquals(SessionAgent.CODEX, t[0].session)
        assertEquals(true, t[0].request?.decidable)
        rejected { host(term.replace("\"decidable\":true", "\"decidable\":1")) }
    }
}
