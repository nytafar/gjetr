package no.nyta.gjetrlive.core

import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class SmallPartsTest {
    @Test
    fun `endpoint parses url and decodes the token like decodeURIComponent`() {
        val ep = Endpoint.parse("ws://100.64.0.1:7421/v1#a%2Bb+c%C3%A6")
        assertEquals("ws", ep.scheme)
        assertEquals("ws://100.64.0.1:7421/v1", ep.url)
        assertEquals("a+b+cæ", ep.token)
        assertEquals("100.64.0.1:7421", ep.address)
    }

    @Test
    fun `endpoint without token is refused`() {
        assertThrows(IllegalArgumentException::class.java) { Endpoint.parse("ws://h:1/v1") }
        assertThrows(IllegalArgumentException::class.java) { Endpoint.parse("ws://h:1/v1#") }
        assertThrows(IllegalArgumentException::class.java) { Endpoint.parse("h:1/v1#t") }
        assertThrows(IllegalArgumentException::class.java) { Endpoint.parse("ws://h:1/v1#%zz") }
        assertNull(Endpoint.parseOrNull("nope"))
    }

    @Test
    fun `complete offer waits for gathering and needs a candidate`() = runTest {
        val sdp = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=candidate:1 1 udp 1 10.0.0.2 5000 typ host\r\n"
        val offer = CompleteOffer()
        offer.gathered()
        assertEquals(sdp, offer.await({ sdp }))

        val bare = CompleteOffer()
        bare.gathered()
        assertThrows(NoCandidatesException::class.java) { kotlinx.coroutines.runBlocking { bare.await({ "v=0\r\n" }) } }

        val never = CompleteOffer()
        try {
            never.await({ sdp }, timeoutMs = 100)
            throw AssertionError("expected a timeout")
        } catch (_: TimeoutCancellationException) {
            // expected
        }
    }
}
