package no.nyta.gjetrlive.core

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import no.nyta.gjetrlive.core.testing.FakeMediaPeer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assume.assumeTrue
import org.junit.Test

/**
 * Level 4 (design 02, ch. 7): Kotlin CallClient + OkHttpConnector over a real WebSocket against
 * `gjetr-live serve --fake`. Run by `npm run test:cross` (scripts/test-cross.mjs), which sets
 * GJETR_LIVE_ENDPOINT. The fake host plays: user transcript, delegation, answer, assistant transcript.
 */
class CrossTest {
    private val endpoint = System.getenv("GJETR_LIVE_ENDPOINT").orEmpty()

    // apps/host/src/fake.ts
    private val utterance = "How many terminals are running?"
    private val answerPrefix = "Fake CoS answers"

    @Test
    fun `a full call against the fake host`() = runBlocking {
        assumeTrue("GJETR_LIVE_ENDPOINT is not set", endpoint.isNotEmpty())
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val peers = mutableListOf<FakeMediaPeer>()
        val client = CallClient(
            connector = OkHttpConnector(), endpoint = endpoint, device = LocalDevice(DeviceKind.PHONE, "cross"),
            mediaFactory = { FakeMediaPeer().also { synchronized(peers) { peers.add(it) } } }, scope = scope,
            app = AppInfo("gjetr-live-cross", "0"),
        )
        try {
            val up = withTimeout(10_000) { client.state.first { it.link == LinkState.UP && it.lines.isNotEmpty() } }
            val line = up.lines.firstOrNull { it.id == "cos" } ?: up.lines.first()
            println("cross: host ${up.host}, dialing ${line.id}")

            client.dial(line.id)
            withTimeout(10_000) { client.state.first { it.call?.phase == CallPhase.CONNECTING } }
            val peer = synchronized(peers) { peers.single() }
            assertEquals(MediaKind.WEBRTC, peer.plan?.kind)
            peer.emit(MediaState.CONNECTED)
            withTimeout(5_000) { client.state.first { it.call?.phase == CallPhase.ACTIVE } }

            val done = withTimeout(20_000) {
                client.state.first { s ->
                    s.captions.any { it.role == Role.USER && it.final && it.text == utterance } &&
                        s.captions.any { it.role == Role.ASSISTANT && it.final && answerPrefix in it.text }
                }
            }
            println("cross: captions ${done.captions}")
            assertNull(done.lastError)
            // The fake CoS reports what it did; the history carries it for the app.
            val result = client.history(line.id).last { it.kind == HistoryKind.RESULT }
            assertEquals(DelegationOutcome.CHECKED, result.outcome)

            client.hangUp()
            val after = client.state.value
            assertNull(after.call)
            assertNull(after.lastError)
            assertEquals(true, peer.closed)
        } finally {
            client.close()
            scope.cancel()
        }
    }

    /**
     * Design 06: the fake host's slow line answers after 20 s. With "Park the call after" at 10 s the
     * call parks, the answer wakes it, the client resumes with a new peer, and the answer is said on it.
     */
    @Test
    fun `a call parks while the slow line works and comes back with its answer`() = runBlocking {
        assumeTrue("GJETR_LIVE_ENDPOINT is not set", endpoint.isNotEmpty())
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val peers = mutableListOf<FakeMediaPeer>()
        val client = CallClient(
            connector = OkHttpConnector(), endpoint = endpoint, device = LocalDevice(DeviceKind.PHONE, "cross-park"),
            mediaFactory = { FakeMediaPeer().also { synchronized(peers) { peers.add(it) } } }, scope = scope,
            app = AppInfo("gjetr-live-cross", "0"), features = listOf(Feature.SESSION, Feature.PARK), // the settings come with session
        )
        try {
            val up = withTimeout(10_000) { client.state.first { it.link == LinkState.UP && it.parkAfterSec != null && it.lines.any { l -> l.id == "slow" } } }
            println("cross: park after ${up.parkAfterSec} s by default")
            client.setParkAfter(10)
            withTimeout(5_000) { client.state.first { it.parkAfterSec == 10 } }

            client.dial("slow")
            withTimeout(10_000) { client.state.first { it.call?.phase == CallPhase.CONNECTING } }
            synchronized(peers) { peers.single() }.emit(MediaState.CONNECTED)
            withTimeout(5_000) { client.state.first { it.call?.phase == CallPhase.ACTIVE } }
            val t0 = System.currentTimeMillis()

            withTimeout(15_000) { client.state.first { it.call?.phase == CallPhase.PARKED } }
            println("cross: parked after ${System.currentTimeMillis() - t0} ms")
            assertEquals(true, synchronized(peers) { peers.single() }.closed)

            // The answer wakes it; the client answers call.wake with a fresh offer by itself.
            withTimeout(20_000) { client.state.first { it.call?.phase == CallPhase.CONNECTING && synchronized(peers) { peers.size } == 2 } }
            val second = synchronized(peers) { peers[1] }
            assertEquals(true, second.answer != null)
            second.emit(MediaState.CONNECTED)
            val said = withTimeout(10_000) {
                client.state.first { s -> s.captions.any { it.role == Role.ASSISTANT && it.final && it.lineId == "slow" && answerPrefix in it.text } }
            }
            println("cross: resumed after ${System.currentTimeMillis() - t0} ms, said ${said.captions.last { it.role == Role.ASSISTANT }.text}")
            assertEquals(CallPhase.ACTIVE, said.call?.phase)
            assertNull(said.lastError)

            client.setParkAfter(15) // the fake host's default, for whatever runs next
            client.hangUp()
            assertNull(client.state.value.call)
        } finally {
            client.close()
            scope.cancel()
        }
    }

    /**
     * Design 10 against the fake host's demo accounts: `usage` lands on the shelf, and the workspace's agents
     * carry their account. Skipped against a host without `usage`.
     */
    @Test
    fun `usage reaches the shelf from the fake host`() = runBlocking {
        assumeTrue("GJETR_LIVE_ENDPOINT is not set", endpoint.isNotEmpty())
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val shelf = UsageShelf(java.nio.file.Files.createTempDirectory("cross-usage").toFile(), SystemClock, scope)
        val client = CallClient(
            connector = OkHttpConnector(), endpoint = endpoint, device = LocalDevice(DeviceKind.PHONE, "cross"),
            mediaFactory = { FakeMediaPeer() }, scope = scope,
            app = AppInfo("gjetr-live-cross", "0"), features = listOf(Feature.WORKSPACE, Feature.USAGE), usage = shelf,
        )
        try {
            val up = withTimeout(10_000) { client.state.first { it.link == LinkState.UP } }
            assumeTrue("host without usage: ${up.hostFeatures}", Feature.USAGE.wire in up.hostFeatures)
            val view = withTimeout(10_000) { shelf.view.first { it.total > 0 } }
            println("cross: usage ${view.accounts.map { "${it.provider} ${it.label} ${it.state}" }}, read ${view.readAt}")
            assertEquals(5, view.total)
            assertEquals(3, view.accounts.count { it.inUse })
            assertEquals(listOf(AccountViewState.BLOCKED, AccountViewState.RELOGIN), view.accounts.filter { !it.inUse }.map { it.state })
            val ws = withTimeout(10_000) { client.state.first { it.workspace != null } }.workspace!!
            assertEquals("private", view.account(ws.terms.first { it.addr == "t1" }.account)?.label)
            assertEquals(shelf.current().total, 5)
        } finally {
            client.close()
            scope.cancel()
        }
    }

    /**
     * Spec 04 phase 1 against the fake host's herdr side: the workspace arrives, `t1` (a Claude Code
     * recording) streams over binary frames with credit, and typed keys come back. Skipped against a
     * host without `workspace`/`term`.
     */
    @Test
    fun `workspace and a terminal stream against the fake host`() = runBlocking {
        assumeTrue("GJETR_LIVE_ENDPOINT is not set", endpoint.isNotEmpty())
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val client = CallClient(
            connector = OkHttpConnector(), endpoint = endpoint, device = LocalDevice(DeviceKind.PHONE, "cross"),
            mediaFactory = { FakeMediaPeer() }, scope = scope,
            app = AppInfo("gjetr-live-cross", "0"), features = listOf(Feature.WORKSPACE, Feature.TERM),
        )
        try {
            val up = withTimeout(10_000) { client.state.first { it.link == LinkState.UP } }
            assumeTrue("host without term: ${up.hostFeatures}", Feature.TERM.wire in up.hostFeatures)
            val view = withTimeout(10_000) { client.state.first { it.workspace != null } }.workspace!!
            println("cross: workspace rev ${view.rev}, ${view.machines.size} machines, ${view.spaces.size} spaces, ${view.terms.map { it.addr }}")
            val t1 = view.terms.first { it.addr == "t1" }

            val stream = client.terms.open(t1.addr, cols = 52, rows = 30, observe = false)
            val got = java.io.ByteArrayOutputStream()
            val reader = scope.launch {
                stream.output.collect {
                    if (it is TermOutput.Data) {
                        synchronized(got) { got.write(it.bytes) }
                        stream.written(it)
                    }
                }
            }
            withTimeout(10_000) { stream.state.first { it is TermStreamState.Live } }
            withTimeout(10_000) { while (synchronized(got) { got.size() } == 0) delay(50) }
            stream.input("gjetr-cross".toByteArray())
            withTimeout(10_000) { while ("gjetr-cross" !in synchronized(got) { got.toString(Charsets.UTF_8) }) delay(50) }
            println("cross: t1 sent ${got.size()} bytes, echo seen")

            stream.close()
            reader.cancel()
            assertNull(client.state.value.lastError)
        } finally {
            client.close()
            scope.cancel()
        }
    }

    /**
     * Spec 05 against the fake host's scripted sessions (fixtures/session): the Codex approval on `t2`
     * answered from the card, the turn running on to its end; a Claude prompt on `t6` whose row lands.
     * Skipped against a host without `session`.
     */
    @Test
    fun `sessions against the fake host`() = runBlocking {
        assumeTrue("GJETR_LIVE_ENDPOINT is not set", endpoint.isNotEmpty())
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val client = CallClient(
            connector = OkHttpConnector(), endpoint = endpoint, device = LocalDevice(DeviceKind.PHONE, "cross"),
            mediaFactory = { FakeMediaPeer() }, scope = scope,
            app = AppInfo("gjetr-live-cross", "0"), features = listOf(Feature.WORKSPACE, Feature.TERM, Feature.SESSION, Feature.UI),
        )
        try {
            val up = withTimeout(10_000) { client.state.first { it.link == LinkState.UP } }
            assumeTrue("host without session: ${up.hostFeatures}", Feature.SESSION.wire in up.hostFeatures)
            val ws = withTimeout(10_000) { client.state.first { it.workspace != null } }.workspace!!
            assertEquals(SessionAgent.CODEX, ws.term("t2")?.session)
            withTimeout(5_000) { client.state.first { it.requireTap != null } }

            // Codex approval: answer from the card, then the turn settles with nothing pending.
            val codex = client.sessions.open("t2")
            val open = withTimeout(10_000) { codex.state.first { it.view != null } }.view!!
            val pending = open.pending as PendingRequest.CodexCommand
            println("cross: t2 ${open.sessionKey} rev ${open.rev}, pending ${pending.command}")
            val answered = codex.answer(pending.id, WaitingAnswer.Codex(CodexDecision.ACCEPT))
            assertEquals(true, answered.ok)
            println("cross: answered «${answered.sent}»")
            val settled = withTimeout(15_000) { codex.state.first { s -> s.view?.let { v -> v.pending == null && v.turns.lastOrNull()?.live == false } == true } }
            println("cross: t2 settled at rev ${settled.view!!.rev}")
            codex.release(linger = false)

            // Claude prompt: the local row goes once the host's rows and turn take over.
            val claude = client.sessions.open("t6")
            withTimeout(10_000) { claude.state.first { it.view != null } }
            claude.prompt("gjetr-cross", PromptWhen.STEER)
            val landed = withTimeout(15_000) {
                claude.state.first { s -> s.local.isEmpty() && s.view?.rows?.isEmpty() == true && s.view.turns.any { it.prompt.orNull?.text == "gjetr-cross" } }
            }
            println("cross: t6 rev ${landed.view!!.rev}, ${landed.view.turns.size} turns")
            claude.release(linger = false)

            client.setFocus(Focus(FocusView.SESSION, addr = "t6", following = true))
            delay(500)
            assertNull(client.state.value.lastError)
        } finally {
            client.close()
            scope.cancel()
        }
    }
}
