// HostConnector over an OkHttp WebSocket. Mirrors packages/transport/src/ws-client.ts: on open the
// first frame is {"auth": token, "device": {kind, name}}; the host answers {"ok": true, "deviceId"}
// or {"ok": false, "error"}; protocol messages follow. The host pings every 10 s; OkHttp answers.
package no.nyta.gjetrlive.core

import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import java.io.IOException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

class OkHttpConnector(
    private val client: OkHttpClient = defaultClient(),
    private val timeoutMs: Long = 10_000,
) : HostConnector {
    companion object {
        /** Pings every 10 s, so a dead link fails within about one interval (the host does the same). */
        fun defaultClient(): OkHttpClient = OkHttpClient.Builder()
            .pingInterval(10, TimeUnit.SECONDS)
            .connectTimeout(10, TimeUnit.SECONDS)
            .build()
    }

    override suspend fun connect(endpoint: String, device: LocalDevice): HostLink {
        val ep = Endpoint.parse(endpoint)
        require(ep.scheme == "ws" || ep.scheme == "wss") { "unsupported endpoint scheme ${ep.scheme}" }
        // A timeout is an IOException like any other failed attempt, not a CancellationException that a caller
        // could take for its own cancellation.
        return try {
            attempt(ep, device)
        } catch (e: TimeoutCancellationException) {
            throw IOException("no answer from the host within $timeoutMs ms", e)
        }
    }

    private suspend fun attempt(ep: Endpoint, device: LocalDevice): HostLink {
        return withTimeout(timeoutMs) {
            suspendCancellableCoroutine { cont ->
                val incoming = Channel<HostMessage>(Channel.UNLIMITED)
                // Bounded by hc's credit (256 KiB per stream, at most 4 streams), not by this channel.
                val binary = Channel<ByteArray>(Channel.UNLIMITED)
                val linkRef = AtomicReference<Link?>(null)
                val listener = object : WebSocketListener() {
                    override fun onOpen(webSocket: WebSocket, response: Response) {
                        val frame = buildJsonObject {
                            put("auth", ep.token)
                            put("device", buildJsonObject {
                                put("kind", Protocol.json.encodeToJsonElement(DeviceKind.serializer(), device.kind))
                                put("name", device.name)
                            })
                        }
                        webSocket.send(frame.toString())
                    }

                    override fun onMessage(webSocket: WebSocket, text: String) {
                        val current = linkRef.get()
                        if (current == null) {
                            val reply = try { Protocol.json.parseToJsonElement(text).jsonObject } catch (_: Exception) { null }
                            val ok = (reply?.get("ok") as? JsonPrimitive)?.booleanOrNull
                            if (ok == true) {
                                val l = Link(webSocket, incoming, binary)
                                linkRef.set(l)
                                if (cont.isActive) cont.resume(l) else l.close()
                            } else {
                                val error = (reply?.get("error") as? JsonPrimitive)?.content ?: "bad auth reply"
                                webSocket.cancel()
                                if (cont.isActive) cont.resumeWithException(IOException("auth refused: $error"))
                            }
                            return
                        }
                        try {
                            Protocol.decodeHostText(text)?.let { incoming.trySend(it) }
                        } catch (_: ProtocolException) {
                            // Invalid host message: ignore (nothing to answer).
                        }
                    }

                    override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                        // Binary before the auth reply means nothing; after it, terminal frames.
                        if (linkRef.get() != null) binary.trySend(bytes.toByteArray())
                    }

                    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                        webSocket.close(1000, null)
                        closed(IOException("closed during connect: $code $reason"))
                    }

                    override fun onClosed(webSocket: WebSocket, code: Int, reason: String) =
                        closed(IOException("closed during connect: $code $reason"))

                    override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) =
                        closed(IOException("websocket error: ${t.message}", t))

                    private fun closed(error: IOException) {
                        incoming.close()
                        binary.close()
                        if (linkRef.get() == null && cont.isActive) cont.resumeWithException(error)
                    }
                }
                val ws = client.newWebSocket(Request.Builder().url(ep.url).build(), listener)
                cont.invokeOnCancellation { if (linkRef.get() == null) ws.cancel() }
            }
        }
    }

    private class Link(
        private val ws: WebSocket,
        private val channel: Channel<HostMessage>,
        private val binaryChannel: Channel<ByteArray>,
    ) : HostLink {
        override val incoming: Flow<HostMessage> = channel.receiveAsFlow()
        override val binary: Flow<ByteArray> = binaryChannel.receiveAsFlow()

        override suspend fun send(message: ClientMessage) {
            if (!ws.send(Protocol.encodeClientText(message))) throw IOException("link closed")
        }

        override suspend fun sendBinary(bytes: ByteArray) {
            if (!ws.send(bytes.toByteString())) throw IOException("link closed")
        }

        override fun close() {
            ws.close(1000, "closed")
            channel.close()
            binaryChannel.close()
        }
    }
}
