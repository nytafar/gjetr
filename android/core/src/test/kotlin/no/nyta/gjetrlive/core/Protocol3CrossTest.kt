package no.nyta.gjetrlive.core

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import no.nyta.gjetrlive.core.testing.FakeMediaPeer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

/**
 * Protocol 3 (design 11) from :core against `gjetr-live serve --fake` over a real WebSocket, run by
 * `npm run test:cross`: CallClient on Link3 (a call, the workspace from its subscription, a terminal
 * stream, a request that goes as `req`), and the shell's store (the alert set, a page's request).
 */
class Protocol3CrossTest {
    private val endpoint = System.getenv("GJETR_LIVE_ENDPOINT").orEmpty()

    @Test
    fun `CallClient over protocol 3, and the shell's store beside it`() = runBlocking {
        assumeTrue("GJETR_LIVE_ENDPOINT is not set", endpoint.isNotEmpty())
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val subs = Subs3(scope)
        val peers = mutableListOf<FakeMediaPeer>()
        val client = CallClient(
            connector = OkHttp3Connector(subs), endpoint = endpoint, device = LocalDevice(DeviceKind.PHONE, "cross3"),
            mediaFactory = { FakeMediaPeer().also { synchronized(peers) { peers.add(it) } } }, scope = scope,
            app = AppInfo("gjetr-live-cross", "0"), features = listOf(Feature.WORKSPACE, Feature.TERM, Feature.SESSION, Feature.USAGE),
        )
        try {
            val up = withTimeout(10_000) { client.state.first { it.link == LinkState.UP && it.workspace != null } }
            println("cross3: host ${up.host}, features ${up.hostFeatures}, ${up.workspace!!.terms.size} terms")
            assertTrue(up.hostFeatures.containsAll(listOf("workspace", "term", "session", "usage")))
            assertTrue(up.workspace!!.terms.any { it.addr == "t3" })

            // A request CallClient makes goes as req and comes back as v1's ack; the workspace patch follows.
            client.markTerm("t5", unread = true)
            withTimeout(5_000) { client.state.first { s -> s.workspace?.terms?.firstOrNull { it.addr == "t5" }?.attention == TermAttention.DONE } }

            // A terminal stream: frames go and come behind type 0x01, as v1's frames to TermStreams.
            val stream = client.terms.open("t3", 52, 30, observe = false)
            withTimeout(5_000) { stream.state.first { it is TermStreamState.Live } }
            val echoed = CompletableDeferred<String>()
            val reader = scope.launch {
                stream.output.filterIsInstance<TermOutput.Data>().collect { d ->
                    stream.written(d)
                    if ("hei3" in d.bytes.decodeToString()) echoed.complete("ok")
                }
            }
            stream.input("hei3".encodeToByteArray())
            assertEquals("ok", withTimeout(5_000) { echoed.await() })
            reader.cancel()

            // The shell's store: the alert set, opened by the shell.
            val alerts = CompletableDeferred<AlertsBody>()
            val release = subs.subscribe(Protocol3.WHAT_ALERTS) { m ->
                if (m.t == "sub.snap") alerts.complete(Protocol.json.decodeFromString(AlertsBody.serializer(), m.body))
            }
            val set = withTimeout(5_000) { alerts.await() }
            println("cross3: alerts ${set.alerts.map { it.id }} summary ${set.summary}")
            assertTrue(set.alerts.all { it.usable })
            assertTrue(set.summary.needs > 0)
            // A page that comes later gets the same snapshot from the store, at once.
            val again = CompletableDeferred<Subs3.Message>()
            val release2 = subs.subscribe(Protocol3.WHAT_ALERTS) { m -> again.complete(m) }
            assertEquals("sub.snap", withTimeout(1_000) { again.await() }.t)
            release()
            release2()

            // A page's request: rid in, rep out.
            val rep = subs.request("""{"t":"term.mark","addr":"t5","pinned":true}""")
            assertNull(rep.code)
            val bad = subs.request("""{"t":"term.mark","addr":"nope","pinned":true}""")
            assertEquals("unknown-terminal", bad.code)

            // A call still works over it.
            val line = client.state.value.lines.firstOrNull { it.id == "cos" } ?: client.state.value.lines.first()
            client.dial(line.id)
            withTimeout(10_000) { client.state.first { it.call?.phase == CallPhase.CONNECTING } }
            val peer = synchronized(peers) { peers.single() }
            peer.emit(MediaState.CONNECTED)
            withTimeout(5_000) { client.state.first { it.call?.phase == CallPhase.ACTIVE } }
            client.hangUp()
            assertNull(client.state.value.lastError)
        } finally {
            client.close()
            scope.cancel()
        }
    }
}
