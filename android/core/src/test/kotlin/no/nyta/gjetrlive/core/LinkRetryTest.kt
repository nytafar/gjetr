package no.nyta.gjetrlive.core

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeout
import no.nyta.gjetrlive.core.testing.FakeConnector
import no.nyta.gjetrlive.core.testing.FakeMediaPeer
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The link keeps trying whatever way an attempt fails. Seen on a Galaxy S22+: an attempt that ran into the
 * connector's own timeout ended the retry loop, and the phone stayed on «Reconnecting…» with no attempts at all.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class LinkRetryTest {
    private fun TestScope.client(conn: HostConnector): CallClient {
        val clock = object : Clock {
            override fun now(): Long = testScheduler.currentTime
            override suspend fun sleep(ms: Long) = delay(ms)
        }
        return CallClient(
            connector = conn, endpoint = "ws://test#t", device = LocalDevice(DeviceKind.PHONE, "test"),
            mediaFactory = { FakeMediaPeer() }, scope = backgroundScope, clock = clock, app = AppInfo("test", "0"),
        )
    }

    /** Hangs until its own timeout, as OkHttp3Connector does when the host does not answer. */
    private class HangingConnector(val inner: FakeConnector) : HostConnector {
        @Volatile var hang = true
        @Volatile var attempts = 0
        override suspend fun connect(endpoint: String, device: LocalDevice): HostLink {
            attempts++
            if (hang) withTimeout(10_000) { awaitCancellation() }
            return inner.connect(endpoint, device)
        }
    }

    @Test
    fun `an attempt that times out is followed by another`() = runTest {
        val conn = HangingConnector(FakeConnector())
        val c = client(conn)
        runCurrent()
        assertEquals(1, conn.attempts)
        advanceTimeBy(10_100) // the attempt times out
        advanceTimeBy(1_100) // 1 s wait
        runCurrent()
        assertEquals(2, conn.attempts)
        assertEquals(LinkState.CONNECTING, c.state.value.link)
        conn.hang = false
        advanceTimeBy(10_000 + 2_100)
        runCurrent()
        assertEquals(3, conn.attempts)
        assertEquals(true, conn.inner.connected)
    }

    @Test
    fun `retry now works after an attempt timed out`() = runTest {
        val conn = HangingConnector(FakeConnector())
        val c = client(conn)
        runCurrent()
        advanceTimeBy(10_100)
        runCurrent()
        conn.hang = false
        c.retryNow()
        runCurrent()
        assertEquals(2, conn.attempts)
        assertEquals(true, conn.inner.connected)
    }
}
