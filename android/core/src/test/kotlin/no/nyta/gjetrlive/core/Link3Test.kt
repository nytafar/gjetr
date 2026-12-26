package no.nyta.gjetrlive.core

import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import okhttp3.Request
import okhttp3.WebSocket
import okio.ByteString
import org.junit.Assert.assertEquals
import org.junit.Test

/** What CallClient's messages are on the wire of protocol 3, and what it gets back for them. */
class Link3Test {
    private val sent = mutableListOf<Transport3.Control>()
    private val socket = object : WebSocket {
        override fun request() = Request.Builder().url("http://test").build()
        override fun queueSize() = 0L
        override fun send(text: String) = error("a text message")
        override fun send(bytes: ByteString) = sent.add(Wire3.decode(bytes.toByteArray()) as Transport3.Control)
        override fun close(code: Int, reason: String?) = true
        override fun cancel() = Unit
    }
    private val link = Link3("token", LocalDevice(DeviceKind.PHONE, "test"), Subs3(TestScope())).also { it.ws = socket }

    private fun json(text: String) = Protocol.parse(text)
    /** The messages sent since the last call: each one's header and body. */
    private fun wire(): List<Pair<JsonElement, JsonElement?>> = sent.map { m -> m.header to m.body.takeIf { it.isNotEmpty() }?.let { json(it.decodeToString()) } }.also { sent.clear() }
    private fun host(header: String, body: String) =
        Wire3.controlParts(json(header) as JsonObject, body.encodeToByteArray()).forEach(link::received)

    @Test
    fun `a file and an image of a session go as requests, and each answer comes back to its own`() = runTest {
        link.send(ClientMessage.SessionReadMarkdown("r1", "k", "notes/a.md"))
        link.send(ClientMessage.SessionReadImage("r2", "k", "u-1", 0))
        link.send(ClientMessage.SessionReadImage("r3", "k", "u-1", 7))
        assertEquals(
            listOf(
                json("""{"t":"req","rid":"r1"}""") to json("""{"t":"session.readMarkdown","sessionKey":"k","reference":"notes/a.md"}"""),
                json("""{"t":"req","rid":"r2"}""") to json("""{"t":"session.readImage","sessionKey":"k","record":"u-1","index":0}"""),
                json("""{"t":"req","rid":"r3"}""") to json("""{"t":"session.readImage","sessionKey":"k","record":"u-1","index":7}"""),
            ),
            wire(),
        )
        host("""{"t":"rep","rid":"r2"}""", """{"mediaType":"image/png","data":"iVBORw=="}""")
        host("""{"t":"rep","rid":"r1"}""", """{"name":"a.md","text":"# A"}""")
        host("""{"t":"rep","rid":"r3","code":"image-not-found"}""", """{"message":"The session has no such image."}""")
        // Nobody asked for it: a page's, for Subs3.
        host("""{"t":"rep","rid":"other"}""", """{"name":"a.md","text":"# A"}""")
        link.close()
        assertEquals(
            listOf(
                HostMessage.SessionImage("r2", "image/png", "iVBORw=="),
                HostMessage.SessionMarkdown("r1", "a.md", "# A"),
                HostMessage.Error("image-not-found", "The session has no such image.", fatal = false, reqId = "r3"),
            ),
            link.incoming.toList(),
        )
    }

    @Test
    fun `the rest go by their own names, with what they carry as the body`() = runTest {
        link.send(ClientMessage.TermLooking("t7", true))
        link.send(ClientMessage.TermDecide("r1", "t7", "q", Decision.APPROVE))
        link.send(ClientMessage.HostSetting("r2", requireTap = true))
        assertEquals(
            listOf(
                json("""{"t":"term.looking"}""") to json("""{"addr":"t7","looking":true}"""),
                json("""{"t":"term.decide"}""") to json("""{"reqId":"r1","addr":"t7","requestId":"q","decision":"approve"}"""),
                json("""{"t":"host.setting"}""") to json("""{"reqId":"r2","requireTap":true}"""),
            ),
            wire(),
        )
        host("""{"t":"ack"}""", """{"reqId":"r2"}""")
        // v1's workspace and what no version knows are nothing to CallClient.
        host("""{"t":"workspace"}""", """{"rev":1,"machines":[],"spaces":[],"terms":[]}""")
        host("""{"t":"later.thing"}""", "{}")
        link.close()
        assertEquals(listOf(HostMessage.Ack("r2")), link.incoming.toList().filter { it !is HostMessage.Workspace })
    }
}
