// HostConnector for protocol 3 (design 11) under the client v1 built: CallClient keeps sending and reading
// v1's messages, and this link speaks protocol 3 to the host. Calls, lines, terminals, usage and the device
// settings are v1's bodies there already (section 8), so most of it is putting `v` and `t` back or taking
// them off. What is new:
//
// - hello carries the token (no auth frame) and the subscriptions the shell's store holds (Subs3).
// - The workspace is a subscription (sub 1). Until the pages read it themselves (samling step 2, #34) the
//   link turns its snapshots and patches back into v1's `workspace` and `workspace.patch` for CallClient.
// - A request a page would make (term.mark, term.start, term.stop) goes as `req`; its `rep` comes back as
//   v1's answer to that reqId. Everything else of the store's (sessions, the pages' own requests) goes to
//   Subs3 and never through CallClient.
// - Terminal frames carry type 0x01 in front.
// - A host that answers like v1's (it waits for an auth frame) closes with 4401 after its timeout: the link
//   then says the host is too old, once, before it goes.
package no.nyta.gjetrlive.core

import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

class OkHttp3Connector(
    private val subs: Subs3,
    private val client: OkHttpClient = OkHttpConnector.defaultClient(),
    private val timeoutMs: Long = 10_000,
) : HostConnector {
    override suspend fun connect(endpoint: String, device: LocalDevice): HostLink {
        val ep = Endpoint.parse(endpoint)
        require(ep.scheme == "ws" || ep.scheme == "wss") { "unsupported endpoint scheme ${ep.scheme}" }
        return try {
            withTimeout(timeoutMs) {
                suspendCancellableCoroutine { cont ->
                    val link = Link3(ep.token, device, subs)
                    val listener = object : WebSocketListener() {
                        override fun onOpen(webSocket: WebSocket, response: Response) {
                            link.ws = webSocket
                            if (cont.isActive) cont.resume(link) else webSocket.cancel()
                        }

                        override fun onMessage(webSocket: WebSocket, text: String) = link.refuse("a text message")
                        override fun onMessage(webSocket: WebSocket, bytes: ByteString) = link.received(bytes.toByteArray())

                        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                            webSocket.close(1000, null)
                            ended(code, reason, null)
                        }

                        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = ended(code, reason, null)
                        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = ended(null, t.message ?: "", t)

                        private fun ended(code: Int?, reason: String, t: Throwable?) {
                            link.ended(code, reason)
                            if (cont.isActive) cont.resumeWithException(IOException("websocket: ${code ?: ""} $reason", t))
                        }
                    }
                    val req = Request.Builder().url(ep.url).header("Sec-WebSocket-Protocol", Wire3.SUBPROTOCOL).build()
                    val ws = client.newWebSocket(req, listener)
                    cont.invokeOnCancellation { if (link.ws == null) ws.cancel() }
                }
            }
        } catch (e: TimeoutCancellationException) {
            throw IOException("no answer from the host within $timeoutMs ms", e)
        }
    }
}

/** One protocol 3 link, seen by CallClient as a v1 [HostLink]. */
class Link3 internal constructor(
    private val token: String,
    private val device: LocalDevice,
    private val subs: Subs3,
) : HostLink {
    companion object {
        const val WORKSPACE_SUB = 1
        /**
         * Requests a page makes that CallClient still makes (#34 moves them), and the v1 answer each waits
         * for: they go as `req`, and the `rep` comes back as that answer (`ack` when none is named).
         */
        private val PAGE_REQUESTS = mapOf(
            "term.mark" to "ack", "term.start" to "term.started", "term.stop" to "ack",
            "session.answer" to "session.answered", "session.readMarkdown" to "session.markdown",
            "session.complete" to "session.completions", "session.item" to "session.itemData",
        )
        /** v1 messages protocol 3 carries as they are (messages.ts `SHELL_FROM_CLIENT`). */
        private val SHELL = setOf(
            "call.start", "call.state", "call.end", "call.resume", "line.send", "line.read", "line.history", "line.heard",
            "sync", "term.looking", "term.attach", "term.detach", "term.decide", "host.setting", "claude.hook", "ui.focus",
        )
        /** The most terminal bytes one frame carries (framing.ts `MAX_TERM_DATA`). */
        private const val MAX_TERM_DATA = 60 * 1024
    }

    @Volatile internal var ws: WebSocket? = null
    private val channel = Channel<HostMessage>(Channel.UNLIMITED)
    private val binaryChannel = Channel<ByteArray>(Channel.UNLIMITED)
    private val parts = Parts3()
    /** CallClient's requests sent as `req`: rid → the request's name. */
    private val asked = ConcurrentHashMap<String, String>()
    @Volatile private var features: List<String> = emptyList()
    @Volatile private var welcomed = false
    @Volatile private var closed = false

    override val incoming: Flow<HostMessage> = channel.receiveAsFlow()
    override val binary: Flow<ByteArray> = binaryChannel.receiveAsFlow()

    private val sending = Any()

    /** One control message, in parts when it is long; the parts of two messages never interleave. */
    private fun put(header: JsonObject, body: String?): Boolean {
        val w = ws ?: return false
        val bytes = body?.encodeToByteArray() ?: ByteArray(0)
        return try {
            val parts = Wire3.controlParts(header, bytes)
            synchronized(sending) { parts.all { w.send(it.toByteString()) } }
        } catch (_: WireException) {
            false
        }
    }

    private fun head(t: String, vararg more: Pair<String, JsonElement>) = JsonObject(mapOf("t" to JsonPrimitive(t)) + more)

    override suspend fun send(message: ClientMessage) {
        val obj = Protocol.encodeClient(message)
        val t = (obj["t"] as JsonPrimitive).content
        val reqId = (obj["reqId"] as? JsonPrimitive)?.contentOrNull
        val ok = when {
            message is ClientMessage.Hello -> hello(message)
            message is ClientMessage.WorkspaceSync -> put(head("sub", "sub" to JsonPrimitive(WORKSPACE_SUB)), """{"kind":"workspace"}""")
            t in PAGE_REQUESTS && reqId != null -> {
                asked[reqId] = t
                put(head("req", "rid" to JsonPrimitive(reqId)), JsonObject(obj - "v" - "reqId").toString())
            }
            t in SHELL -> put(head(t), JsonObject(obj - "v" - "t").takeIf { it.isNotEmpty() }?.toString())
            else -> {
                // v1's sessions (session.open and the rest) and term.pending are not carried: the pages
                // subscribe themselves. A request gets its answer here rather than waiting for a timeout.
                if (reqId != null) {
                    v1("error", JsonObject(mapOf("code" to JsonPrimitive("unsupported"), "message" to JsonPrimitive("$t is not carried by protocol 3"), "fatal" to JsonPrimitive(false))), "reqId" to JsonPrimitive(reqId))
                        ?.let { channel.trySend(it) }
                }
                true
            }
        }
        if (!ok) throw IOException("link closed")
    }

    private fun hello(h: ClientMessage.Hello): Boolean {
        features = h.features ?: emptyList()
        val caps = buildList {
            add("calls")
            add("alerts")
            if ("term" in features) add("term")
            if (features.any { it == "workspace" || it == "session" || it == "ui" }) add("subs")
            if ("usage" in features) add("usage")
            if ("park" in features) add("park")
            if ("session-markdown" in features) add("session-markdown")
        }
        val body = buildJsonObject {
            put("token", token)
            put("device", buildJsonObject {
                put("kind", Protocol.json.encodeToJsonElement(DeviceKind.serializer(), device.kind))
                put("name", device.name.take(100))
            })
            put("app", buildJsonObject { put("name", h.app.name); put("version", h.app.version) })
            put("caps", JsonArray(caps.map(::JsonPrimitive)))
        }
        return subs.attach(port) { held ->
            val withSubs = if (held.isEmpty()) body else JsonObject(body + ("subs" to JsonArray(held)))
            put(head("hello"), withSubs.toString())
        }
    }

    private val port = Subs3.Port { header, b -> put(header, b) }

    override suspend fun sendBinary(bytes: ByteArray) {
        val w = ws ?: throw IOException("link closed")
        val h = TermFrames.HEADER
        val pieces = if (bytes.size <= h + MAX_TERM_DATA) listOf(bytes) else {
            // v1's DATA may be 64 KiB; protocol 3's message is a little smaller: the same frame in pieces.
            (h until bytes.size step MAX_TERM_DATA).map { at ->
                bytes.copyOfRange(0, h) + bytes.copyOfRange(at, minOf(bytes.size, at + MAX_TERM_DATA))
            }
        }
        for (p in pieces) {
            val out = ByteArray(p.size + 1)
            out[0] = Wire3.T_TERM.toByte()
            p.copyInto(out, 1)
            if (!w.send(out.toByteString())) throw IOException("link closed")
        }
    }

    override fun close() {
        ws?.close(1000, "closed")
        finish()
    }

    internal fun refuse(why: String) {
        ws?.close(Close3.PROTOCOL_ERROR, why.take(100))
    }

    internal fun received(bytes: ByteArray) {
        val m = try {
            Wire3.decode(bytes)
        } catch (e: WireException) {
            return refuse(e.message ?: "bad message")
        }
        when (m) {
            is Transport3.Term -> {
                // CallClient's frames are v1's: the type byte goes.
                binaryChannel.trySend(bytes.copyOfRange(1, bytes.size))
            }
            is Transport3.Pipe -> Unit
            is Transport3.Control -> {
                val whole = try {
                    parts.add(m)
                } catch (e: WireException) {
                    return refuse(e.message ?: "parts")
                } ?: return
                control(whole)
            }
        }
    }

    private fun v1(t: String, body: JsonObject, vararg more: Pair<String, JsonElement>): HostMessage? = try {
        Protocol.decodeHost(JsonObject(body + mapOf("v" to JsonPrimitive(PROTOCOL), "t" to JsonPrimitive(t)) + more))
    } catch (_: ProtocolException) {
        null
    }

    private fun bodyOf(m: Transport3.Control): JsonObject =
        if (m.body.isEmpty()) JsonObject(emptyMap()) else (Protocol3.body(m) as? JsonObject) ?: JsonObject(emptyMap())

    private fun control(m: Transport3.Control) {
        when (m.t) {
            "welcome" -> {
                val body = bodyOf(m)
                val caps = (body["caps"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }?.toSet() ?: emptySet()
                val granted = features.filter { f ->
                    when (f) {
                        "workspace", "session", "ui" -> "subs" in caps
                        else -> f in caps
                    }
                }
                welcomed = true
                v1("welcome", JsonObject(body - "caps"), "protocol" to JsonPrimitive(PROTOCOL), "features" to JsonArray(granted.map(::JsonPrimitive)))
                    ?.let { channel.trySend(it) }
                if ("workspace" in granted) put(head("sub", "sub" to JsonPrimitive(WORKSPACE_SUB)), """{"kind":"workspace"}""")
            }
            "sub.snap", "sub.patch" -> {
                if (m.sub == WORKSPACE_SUB) {
                    val rev = m.rev ?: return
                    val t = if (m.t == "sub.snap") "workspace" else "workspace.patch"
                    v1(t, bodyOf(m), "rev" to JsonPrimitive(rev))?.let { channel.trySend(it) }
                } else subs.onControl(m, port)
            }
            "sub.end" -> if (m.sub != WORKSPACE_SUB) subs.onControl(m, port)
            "rep" -> {
                val rid = m.rid ?: return
                val t = asked.remove(rid) ?: return void(subs.onControl(m, port))
                val body = bodyOf(m)
                val answer = when {
                    m.code != null -> v1("error", JsonObject(mapOf("code" to JsonPrimitive(m.code), "message" to (body["message"] ?: JsonPrimitive("")), "fatal" to JsonPrimitive(false))), "reqId" to JsonPrimitive(rid))
                    else -> {
                        val answer = PAGE_REQUESTS[t] ?: "ack"
                        v1(answer, if (answer == "ack") JsonObject(emptyMap()) else body, "reqId" to JsonPrimitive(rid))
                    }
                }
                answer?.let { channel.trySend(it) }
            }
            "ping" -> put(head("pong"), m.body.takeIf { it.isNotEmpty() }?.decodeToString())
            "term.info" -> subs.onControl(m, port)
            "pong" -> Unit
            else -> v1(m.t, bodyOf(m))?.let { channel.trySend(it) }
        }
    }

    private fun void(@Suppress("UNUSED_PARAMETER") x: Any?) = Unit

    internal fun ended(code: Int?, reason: String) {
        if (closed) return
        if (!welcomed) {
            val why = when {
                code == 4401 && reason.contains("auth timeout") ->
                    "host-too-old" to "The host does not speak protocol 3 yet. Update the host."
                code == Close3.NOT_PAIRED -> "not-paired" to "The host does not know this device. Pair it again."
                else -> null
            }
            if (why != null) {
                v1("error", JsonObject(mapOf("code" to JsonPrimitive(why.first), "message" to JsonPrimitive(why.second), "fatal" to JsonPrimitive(false))))
                    ?.let { channel.trySend(it) }
            }
        }
        finish()
    }

    private fun finish() {
        if (closed) return
        closed = true
        subs.detach(port)
        channel.close()
        binaryChannel.close()
    }
}

object Close3 {
    const val NOT_PAIRED = 4001
    const val PROTOCOL_ERROR = 4400
}
