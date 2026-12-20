package no.nyta.gjetrlive.core

import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.junit.Test

/** Design 06 (call parking) on the wire; fixtures/protocol has a valid and an invalid sample of each. */
class ParkProtocolTest {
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
    fun `park, wake, resume and resumed`() {
        assertRoundTripHost("""{"v":1,"t":"call.parked","callId":"c1"}""")
        assertRoundTripHost("""{"v":1,"t":"call.wake","callId":"c1"}""")
        assertRoundTripHost("""{"v":1,"t":"call.resumed","callId":"c1","media":{"kind":"webrtc","sdp":"v=0 a"}}""")
        assertRoundTripClient("""{"v":1,"t":"call.resume","callId":"c1","media":{"kind":"webrtc","sdp":"v=0 o"},"why":"speech"}""")
        assertRoundTripClient("""{"v":1,"t":"call.resume","callId":"c1","media":{"kind":"webrtc","sdp":"v=0 o"},"why":"tap"}""")
        rejected { client("""{"v":1,"t":"call.resume","callId":"c1","media":{"kind":"webrtc","sdp":"v=0 o"},"why":"loud"}""") }
        rejected { host("""{"v":1,"t":"call.parked"}""") }
        assertEquals(ResumeWhy.WAKE, (client("""{"v":1,"t":"call.resume","callId":"c1","media":{"kind":"webrtc","sdp":"v=0 o"},"why":"wake"}""") as ClientMessage.CallResume).why)
    }

    @Test
    fun `the park setting rides beside requireTap, each optional`() {
        assertRoundTripClient("""{"v":1,"t":"host.setting","reqId":"r","parkAfterSec":30}""")
        assertRoundTripClient("""{"v":1,"t":"host.setting","reqId":"r","requireTap":true}""")
        assertEquals("""{"v":1,"t":"host.setting","reqId":"r","parkAfterSec":0}""", Protocol.encodeClientText(ClientMessage.HostSetting("r", parkAfterSec = 0)))
        rejected { client("""{"v":1,"t":"host.setting","reqId":"r","parkAfterSec":601}""") }
        rejected { client("""{"v":1,"t":"host.setting","reqId":"r","parkAfterSec":"15"}""") }
        assertRoundTripHost("""{"v":1,"t":"host.settings","requireTap":false,"parkAfterSec":15}""")
        // A host from before design 06 says nothing about parking.
        assertEquals(null, (host("""{"v":1,"t":"host.settings","requireTap":false}""") as HostMessage.HostSettings).parkAfterSec)
        assertEquals("park", Feature.PARK.wire)
    }

    @Test
    fun `the live provider per kind of line rides with the host settings, its names as the host sends them`() {
        val settings = """{"v":1,"t":"host.settings","requireTap":false,"parkAfterSec":15,""" +
            """"live":{"cos":"fused","codex":"stock-music","claude":"mediated"},""" +
            """"liveOptions":{"cos":["fused","stock"],"codex":["fused","stock","stock-music","mediated"],"claude":["mediated"]}}"""
        assertRoundTripHost(settings)
        val s = host(settings) as HostMessage.HostSettings
        assertEquals("stock-music", s.live?.get(LiveKind.CODEX))
        assertEquals(listOf("mediated"), s.liveOptions?.get(LiveKind.CLAUDE))
        // A host that offers no choice says nothing of it.
        assertEquals(null, (host("""{"v":1,"t":"host.settings","requireTap":false,"parkAfterSec":15}""") as HostMessage.HostSettings).live)
        assertRoundTripClient("""{"v":1,"t":"host.setting","reqId":"r","live":{"kind":"codex","provider":"stock"}}""")
        assertEquals(
            """{"v":1,"t":"host.setting","reqId":"r","live":{"kind":"cos","provider":"some-new-one"}}""",
            Protocol.encodeClientText(ClientMessage.HostSetting("r", live = LiveChoice(LiveKind.COS, "some-new-one"))),
        )
        rejected { client("""{"v":1,"t":"host.setting","reqId":"r","live":{"kind":"watch","provider":"stock"}}""") }
        rejected { client("""{"v":1,"t":"host.setting","reqId":"r","live":{"kind":"cos","provider":"Stock!"}}""") }
    }
}
