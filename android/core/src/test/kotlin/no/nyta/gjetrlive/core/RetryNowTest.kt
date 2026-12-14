package no.nyta.gjetrlive.core

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import no.nyta.gjetrlive.core.testing.FakeConnector
import no.nyta.gjetrlive.core.testing.FakeMediaPeer
import org.junit.Assert.assertEquals
import org.junit.Test

/** «Retry now» from the permanent notification (design 07, F3b): the next attempt without the wait. */
@OptIn(ExperimentalCoroutinesApi::class)
class RetryNowTest {
    private fun TestScope.client(conn: FakeConnector): CallClient {
        val clock = object : Clock {
            override fun now(): Long = testScheduler.currentTime
            override suspend fun sleep(ms: Long) = delay(ms)
        }
        return CallClient(
            connector = conn, endpoint = "ws://test#t", device = LocalDevice(DeviceKind.PHONE, "test"),
            mediaFactory = { FakeMediaPeer() }, scope = backgroundScope, clock = clock, app = AppInfo("test", "0"),
        )
    }

    @Test
    fun `retry now skips the wait, and the waits start over`() = runTest {
        val conn = FakeConnector().apply { up = false }
        val c = client(conn)
        runCurrent()
        assertEquals(1, conn.attempts)
        advanceTimeBy(1_100) // 1 s
        advanceTimeBy(2_100) // 2 s
        runCurrent()
        assertEquals(3, conn.attempts) // now waiting 5 s
        c.retryNow()
        runCurrent()
        assertEquals(4, conn.attempts)
        // Started over: the next wait is 1 s again, not 5.
        advanceTimeBy(1_100)
        runCurrent()
        assertEquals(5, conn.attempts)
        conn.up = true
        c.retryNow()
        runCurrent()
        assertEquals(6, conn.attempts)
        assertEquals(LinkState.CONNECTING, c.state.value.link) // connected; up once welcome comes
    }

    @Test
    fun `retry now does nothing while the link is up`() = runTest {
        val conn = FakeConnector()
        val c = client(conn)
        runCurrent()
        assertEquals(1, conn.attempts)
        c.retryNow()
        runCurrent()
        assertEquals(1, conn.attempts)
    }
}
