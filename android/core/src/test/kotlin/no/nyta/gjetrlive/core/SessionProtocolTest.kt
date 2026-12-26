package no.nyta.gjetrlive.core

import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.junit.Test

/**
 * What the phone still reads and sends of the spec-05 messages (protocol 3 hands the pages the session
 * itself): a notification's answer, the host's settings, a file or an image of a session, Claude's hook and
 * focus. These pin the Kotlin side's shapes and its closed unions.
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

    @Test
    fun `answered, settings, image`() {
        assertRoundTripHost("""{"v":1,"t":"session.answered","reqId":"r3","ok":true,"sent":"Allow (accept)","outcome":"sent"}""")
        assertRoundTripHost("""{"v":1,"t":"session.answered","reqId":"r3","ok":false,"outcome":"gone","error":"request-gone"}""")
        assertRoundTripHost("""{"v":1,"t":"host.settings","requireTap":true}""")
        assertRoundTripHost("""{"v":1,"t":"session.image","reqId":"r5","mediaType":"image/png","data":"iVBORw=="}""")
        rejected { host("""{"v":1,"t":"session.image","reqId":"r5","mediaType":"","data":"iVBORw=="}""") }
        rejected { host("""{"v":1,"t":"host.settings","requireTap":"yes"}""") }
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
    fun `focus and Claude's hook`() {
        assertRoundTripClient("""{"v":1,"t":"ui.focus","rev":3,"view":"session","addr":"t7","lineId":"hc:t7","turnId":"u14","requestId":"b:1:r7","following":true}""")
        assertRoundTripClient("""{"v":1,"t":"ui.focus","rev":0,"view":"cos","lineId":"cos"}""")
        rejected { client("""{"v":1,"t":"ui.focus","rev":1,"view":"sideways"}""") }
        assertRoundTripClient("""{"v":1,"t":"claude.hook","reqId":"r","machine":"mac","action":"install"}""")
        assertRoundTripClient("""{"v":1,"t":"claude.hook","reqId":"r","action":"check"}""")
        assertRoundTripHost("""{"v":1,"t":"claude.hook.state","reqId":"r","machine":"mac","state":"refused","why":"settings.json is not JSON"}""")
        rejected { client("""{"v":1,"t":"claude.hook","reqId":"r","action":"remove"}""") }
    }
}
