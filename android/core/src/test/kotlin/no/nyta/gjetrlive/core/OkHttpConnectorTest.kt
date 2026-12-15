package no.nyta.gjetrlive.core

import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

class OkHttpConnectorTest {
    private val server = MockWebServer()
    private val received = LinkedBlockingQueue<String>()

    @After
    fun tearDown() = server.shutdown()

    private val welcome = """{"v":1,"t":"welcome","protocol":1,"host":{"id":"h","name":"h","version":"0"},""" +
        """"mediaPlan":{"kind":"webrtc","dataChannels":["oai-events"]},"limits":{"linkGraceMs":30000},"snapshot":{"lines":[],"calls":[]}}"""

    private fun host(accept: Boolean, closeAfterWelcome: Boolean = false) {
        server.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                received.add(text)
                if (received.size == 1) {
                    if (accept) {
                        webSocket.send("""{"ok":true,"deviceId":"d-1"}""")
                        webSocket.send("""{"v":1,"t":"bogus"}""")
                        webSocket.send("""{"v":1,"t":"lines","lines":[{"id":"x"}]}""")
                        webSocket.send(welcome)
                        if (closeAfterWelcome) webSocket.close(1000, "bye")
                    } else {
                        webSocket.send("""{"ok":false,"error":"unknown device"}""")
                    }
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
            }

            override fun onOpen(webSocket: WebSocket, response: Response) = Unit
        }))
        server.start()
    }

    private fun endpoint() = "ws://${server.hostName}:${server.port}/v1#tok%2Fen"

    @Test
    fun `a host that never answers the auth frame fails the attempt with an IOException`() = runBlocking {
        server.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {}))
        server.start()
        val error = try {
            OkHttpConnector(timeoutMs = 300).connect(endpoint(), LocalDevice(DeviceKind.PHONE, "p"))
            null
        } catch (e: Throwable) {
            e
        }
        assertTrue("expected an IOException, got $error", error is IOException)
    }

    @Test
    fun `authenticates, delivers valid messages and sends protocol JSON`() = runBlocking {
        host(accept = true)
        val link = withTimeout(5_000) { OkHttpConnector().connect(endpoint(), LocalDevice(DeviceKind.WATCH, "klokke")) }
        val auth = Protocol.json.parseToJsonElement(received.poll(5, TimeUnit.SECONDS)!!).jsonObject
        assertEquals("tok/en", auth["auth"]!!.jsonPrimitive.content)
        assertEquals("watch", auth["device"]!!.jsonObject["kind"]!!.jsonPrimitive.content)
        assertEquals("klokke", auth["device"]!!.jsonObject["name"]!!.jsonPrimitive.content)

        val first = withTimeout(5_000) { link.incoming.first() }
        assertTrue(first is HostMessage.Welcome)

        link.send(ClientMessage.Sync)
        assertEquals("""{"v":1,"t":"sync"}""", received.poll(5, TimeUnit.SECONDS))

        link.close()
        assertEquals(emptyList<HostMessage>(), withTimeout(5_000) { link.incoming.toList() })
    }

    @Test
    fun `the host closing the socket ends incoming`() = runBlocking {
        host(accept = true, closeAfterWelcome = true)
        val link = withTimeout(5_000) { OkHttpConnector().connect(endpoint(), LocalDevice(DeviceKind.PHONE, "p")) }
        val all = withTimeout(5_000) { link.incoming.toList() }
        assertTrue(all.single() is HostMessage.Welcome)
    }

    @Test
    fun `refused auth fails the connect`() = runBlocking {
        host(accept = false)
        try {
            withTimeout(5_000) { OkHttpConnector().connect(endpoint(), LocalDevice(DeviceKind.PHONE, "p")) }
            throw AssertionError("expected a refusal")
        } catch (e: IOException) {
            assertTrue(e.message!!, e.message!!.contains("unknown device"))
        }
    }
}
