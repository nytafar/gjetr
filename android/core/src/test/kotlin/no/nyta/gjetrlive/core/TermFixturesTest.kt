package no.nyta.gjetrlive.core

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import no.nyta.gjetrlive.core.testing.FakeConnector
import no.nyta.gjetrlive.core.testing.FakeMediaPeer
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * The host track's terminal fixtures (spec 04, 4.4): the byte-exact frame samples in
 * `fixtures/protocol/binary/frames.json`, and real attach recordings (`fixtures/terminal/<name>.bin`) replayed
 * through TermStreams as the host would send them. Skipped while the fixtures dir doesn't have them.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class TermFixturesTest {
    private val root = File(System.getProperty("gjetr.fixtures") ?: "../../fixtures")

    private fun hex(s: String) = ByteArray(s.length / 2) { s.substring(it * 2, it * 2 + 2).toInt(16).toByte() }

    @Test
    fun `frame samples decode to their parts and encode to the same bytes`() {
        val file = root.resolve("protocol/binary/frames.json")
        assumeTrue("no $file", file.exists())
        val samples = Json.parseToJsonElement(file.readText()).jsonArray
        assertTrue(samples.isNotEmpty())
        for (s in samples.map { it.jsonObject }) {
            val name = s["name"]!!.jsonPrimitive.content
            val bytes = hex(s["hex"]!!.jsonPrimitive.content)
            val streamId = s["streamId"]!!.jsonPrimitive.long
            val kind = s["kind"]!!.jsonPrimitive.int
            val frame = TermFrames.decode(bytes) ?: error("$name: does not decode")
            assertEquals(name, streamId, frame.streamId)
            assertEquals(name, kind, frame.kind)
            val encoded = when {
                s["credit"] != null -> {
                    assertEquals(name, s["credit"]!!.jsonPrimitive.long, TermFrames.readCredit(frame.payload))
                    TermFrames.credit(streamId, s["credit"]!!.jsonPrimitive.long)
                }
                s["cols"] != null -> {
                    val size = s["cols"]!!.jsonPrimitive.int to s["rows"]!!.jsonPrimitive.int
                    assertEquals(name, size, TermFrames.readResize(frame.payload))
                    TermFrames.resize(streamId, size.first, size.second)
                }
                kind == TermFrames.FOCUS -> TermFrames.focus(streamId, frame.payload.contentEquals(byteArrayOf(1)))
                else -> {
                    assertArrayEquals(name, hex(s["payloadHex"]!!.jsonPrimitive.content), frame.payload)
                    TermFrames.encode(streamId, kind, frame.payload)
                }
            }
            assertArrayEquals(name, bytes, encoded)
        }
    }

    /** hc's framed recording: `[channel u32 LE][kind u8][len u32 LE][payload]`. */
    private fun hcFrames(file: File): List<Pair<Int, ByteArray>> {
        val b = ByteBuffer.wrap(file.readBytes()).order(ByteOrder.LITTLE_ENDIAN)
        return buildList {
            while (b.remaining() >= 9) {
                b.int
                val kind = b.get().toInt() and 0xff
                val payload = ByteArray(b.int).also { b.get(it) }
                add(kind to payload)
            }
            assertEquals("trailing bytes in $file", 0, b.remaining())
        }
    }

    @Test
    fun `recorded attach streams replay through TermStreams in order with full credit`() = runTest {
        val dir = root.resolve("terminal")
        val recordings = listOf("claude-code", "codex").map { dir.resolve("$it.bin") }.filter { it.exists() }
        assumeTrue("no recordings in $dir", recordings.isNotEmpty())
        for (rec in recordings) {
            val conn = FakeConnector()
            val clock = object : Clock {
                override fun now(): Long = testScheduler.currentTime
                override suspend fun sleep(ms: Long) = delay(ms)
            }
            var n = 0
            val client = CallClient(
                connector = conn, endpoint = "ws://test#t", device = LocalDevice(DeviceKind.PHONE, "test"),
                mediaFactory = { FakeMediaPeer() }, scope = backgroundScope, clock = clock,
                app = AppInfo("test", "0"), newId = { "r${++n}" }, features = listOf(Feature.WORKSPACE, Feature.TERM),
            )
            runCurrent()
            conn.deliver(
                HostMessage.Welcome(
                    1, HostInfo("h", "x1", "0"), MediaPlan(MediaKind.WEBRTC, listOf("oai-events")), Limits(30_000),
                    Snapshot(emptyList(), emptyList()), features = listOf("workspace", "term"),
                ),
            )
            runCurrent()
            val s = client.terms.open("t1", cols = 52, rows = 30, observe = false)
            val got = ByteArrayOutputStream()
            var resizes = 0
            backgroundScope.launch {
                s.output.collect {
                    when (it) {
                        is TermOutput.Data -> {
                            got.write(it.bytes)
                            s.written(it)
                        }
                        is TermOutput.Resize -> resizes++
                        is TermOutput.Start -> Unit
                    }
                }
            }
            runCurrent()
            conn.deliver(HostMessage.TermAttached("r1", 7, "t1", observe = false, automaticInput = false, resizeNotifications = false))
            runCurrent()

            // As the host relays it: DATA cut at 64 KiB, RESIZE as is, CLOSE ends the stream (term.closed).
            val want = ByteArrayOutputStream()
            var wantResizes = 0
            for ((kind, payload) in hcFrames(rec)) {
                when (kind) {
                    0 -> {
                        want.write(payload)
                        payload.toList().chunked(64 * 1024).ifEmpty { listOf(emptyList()) }.forEach {
                            conn.deliverBinary(TermFrames.encode(7, TermFrames.DATA, it.toByteArray()))
                        }
                    }
                    3 -> {
                        wantResizes++
                        conn.deliverBinary(TermFrames.encode(7, TermFrames.RESIZE, payload))
                    }
                }
                runCurrent()
            }
            assertTrue("${rec.name}: empty recording", want.size() > 0)
            assertArrayEquals("${rec.name}: bytes reach the emulator in order", want.toByteArray(), got.toByteArray())
            assertEquals("${rec.name}: resizes", wantResizes, resizes)
            val credited = conn.sentBinary.map { TermFrames.decode(it)!! }
                .filter { it.kind == TermFrames.CREDIT }
                .onEach { assertEquals(7L, it.streamId) }
                .sumOf { TermFrames.readCredit(it.payload)!! }
            assertEquals("${rec.name}: every byte fed is credited", want.size().toLong(), credited)

            conn.deliver(HostMessage.TermClosed(7, "exited"))
            runCurrent()
            assertTrue("${rec.name}: ${s.state.value}", s.state.value is TermStreamState.Closed)
        }
    }
}
