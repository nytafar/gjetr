package no.nyta.gjetrlive.core

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import kotlin.random.Random

/** Design 06: the parked mic's voice detector, the lookback ring, the catch-up feed and the cues. */
class LookbackTest {
    private val rate = 48_000
    private val n = Pcm.frameLength(rate)

    /** White noise at about [db] dBFS RMS. */
    private fun noise(db: Double, rnd: Random): ShortArray {
        val amp = Math.pow(10.0, db / 20) * 32768 * Math.sqrt(3.0)
        return ShortArray(n) { (rnd.nextDouble(-1.0, 1.0) * amp).toInt().toShort() }
    }

    private fun tone(db: Double, hz: Double = 220.0, phase: Int = 0): ShortArray {
        val amp = Math.pow(10.0, db / 20) * 32768 * Math.sqrt(2.0)
        return ShortArray(n) { (sin(2 * PI * hz * (phase + it) / rate) * amp).toInt().toShort() }
    }

    private fun frame(voiced: Boolean, mark: Int = 0) = Frame(ShortArray(n) { mark.toShort() }, rate, if (voiced) -20.0 else -70.0, voiced)

    @Test
    fun `levels and resampling`() {
        assertEquals(-120.0, Pcm.levelDb(ShortArray(n)), 0.0)
        assertEquals(-23.0, Pcm.levelDb(tone(-23.0)), 0.3)
        val up = Pcm.resample(shortArrayOf(0, 100, 200), 5)
        assertArrayEquals(shortArrayOf(0, 50, 100, 150, 200), up)
        assertEquals(160, Pcm.resample(ShortArray(480), 160).size)
    }

    @Test
    fun `room noise, a hum that starts, and clicks do not start the voice`() {
        val rnd = Random(7)
        val vad = Vad()
        repeat(500) { vad.push(noise(-62.0, rnd), rate) }
        assertFalse(vad.onset)
        // A fridge starts: 10 dB louder, steady. The floor follows before it counts as speech? It must not
        // reach a start: 10 dB is under the start margin.
        repeat(500) { vad.push(noise(-52.0, rnd), rate) }
        assertFalse(vad.onset)
        // A click every 200 ms: one loud frame at a time.
        repeat(100) { i -> vad.push(if (i % 20 == 0) tone(-20.0) else noise(-52.0, rnd), rate) }
        assertFalse(vad.onset)
    }

    @Test
    fun `speech starts the voice within 150 ms, but not during the first 300 ms`() {
        val rnd = Random(3)
        val early = Vad()
        repeat(25) { early.push(tone(-25.0, phase = it * n), rate) }
        assertFalse("warm-up", early.onset)

        val vad = Vad()
        repeat(100) { vad.push(noise(-60.0, rnd), rate) }
        var at = -1
        for (i in 0 until 50) {
            vad.push(tone(-30.0, phase = i * n), rate)
            if (vad.onset && at < 0) at = i
        }
        assertEquals("frames into speech before the start", 9, at)
        vad.reset()
        assertFalse(vad.onset)
    }

    @Test
    fun `the ring keeps the last frames only`() {
        val ring = FrameRing(Lookback.RING_MS / Pcm.FRAME_MS)
        repeat(1000) { ring.add(frame(false, it)) }
        assertEquals(400, ring.size)
        assertEquals(600, ring.snapshot().first().samples[0].toInt())
        ring.clear()
        assertEquals(0, ring.size)
    }

    @Test
    fun `lookback goes back to the start of the spell of speech, keeping 200 ms of the pause before it`() {
        // 1 s quiet, «eh» 150 ms, 300 ms pause, speech 500 ms (detected at its end).
        val frames = List(100) { frame(false, 1) } + List(15) { frame(true, 2) } + List(30) { frame(false, 3) } + List(50) { frame(true, 4) }
        val picked = Lookback.select(frames)
        assertEquals(20 + 15 + 30 + 50, picked.size)
        assertEquals(1, picked.first().samples[0].toInt())
        assertEquals(2, picked[20].samples[0].toInt())
        // No pause long enough in the ring: all of it.
        val talky = List(400) { frame(it % 40 < 30) }
        assertEquals(400, Lookback.select(talky).size)
    }

    @Test
    fun `the feed plays the backlog, shortens pauses to 120 ms, never drops speech, and then lets the live mic through`() {
        val feed = LookbackFeed()
        // Backlog: 300 ms speech, 500 ms pause, 300 ms speech.
        feed.start(List(30) { frame(true, 1) } + List(50) { frame(false, 2) } + List(30) { frame(true, 3) })
        val out = ShortArray(n)
        val sent = mutableListOf<Int>()
        var live = 0
        // The live mic: 1 s of pause, which also gets dropped while there is a backlog.
        while (true) {
            feed.push(frame(false, 9))
            live++
            if (!feed.pull(out)) break
            sent += out[0].toInt()
        }
        assertEquals(30, sent.count { it == 1 })
        assertEquals(12, sent.count { it == 2 })
        assertEquals(30, sent.count { it == 3 })
        // The live pause behind the backlog is shortened the same way, and then it is caught up.
        assertEquals(12, sent.count { it == 9 })
        assertTrue(feed.done)
        assertEquals(0, feed.backlogMs)
        assertEquals(30 + 12 + 30 + 12 + 1, live)
        val untouched = ShortArray(n) { 5 }
        assertFalse(feed.pull(untouched))
        assertEquals(5, untouched[0].toInt())
    }

    @Test
    fun `the feed bounds its backlog and resamples to the callback's rate`() {
        val feed = LookbackFeed(maxMs = 1_000)
        feed.start(List(300) { frame(true, it) })
        assertEquals(99 * 10, feed.backlogMs)
        assertEquals(200, feed.dropped)
        feed.push(frame(true))
        val out16k = ShortArray(Pcm.frameLength(16_000))
        assertTrue(feed.pull(out16k))
        assertEquals(201, out16k[0].toInt())
    }

    @Test
    fun `tones are short, soft and fade in and out`() {
        for (t in listOf(Tones.park(rate), Tones.listening(rate))) {
            assertEquals(0.26, t.size.toDouble() / rate, 0.001)
            val peak = t.maxOf { abs(it.toInt()) } / 32767.0
            assertTrue(peak <= Tones.AMPLITUDE + 1e-6 && peak > Tones.AMPLITUDE * 0.9)
            assertTrue(abs(t.first().toInt()) < 50 && abs(t.last().toInt()) < 50)
        }
    }

    @Test
    fun `cues follow the call in and out of parking`() {
        val cues = ParkCues()
        val c = CallView("c1", "cos", CallPhase.ACTIVE, muted = false)
        assertEquals(emptyList<ParkCue>(), cues.next(c.copy(phase = CallPhase.STARTING)))
        assertEquals(emptyList<ParkCue>(), cues.next(c))
        assertEquals(listOf(ParkCue.PARK_TONE, ParkCue.MIC_ON), cues.next(c.copy(phase = CallPhase.PARKED)))
        assertEquals(listOf(ParkCue.MIC_OFF), cues.next(c.copy(phase = CallPhase.PARKED, muted = true)))
        assertEquals(listOf(ParkCue.MIC_ON), cues.next(c.copy(phase = CallPhase.PARKED)))
        assertEquals(listOf(ParkCue.MIC_OFF), cues.next(c.copy(phase = CallPhase.PARKED, held = true)))
        assertEquals(listOf(ParkCue.MIC_ON), cues.next(c.copy(phase = CallPhase.PARKED)))
        assertEquals(listOf(ParkCue.MIC_OFF), cues.next(c.copy(phase = CallPhase.RESUMING)))
        assertEquals(emptyList<ParkCue>(), cues.next(c.copy(phase = CallPhase.CONNECTING)))
        assertEquals(listOf(ParkCue.LISTEN_TONE), cues.next(c))
        assertEquals(emptyList<ParkCue>(), cues.next(c.copy(muted = true)))
        assertEquals(listOf(ParkCue.PARK_TONE), cues.next(c.copy(phase = CallPhase.PARKED, muted = true)))
        assertEquals(emptyList<ParkCue>(), cues.next(null))
    }

    @Test
    fun `no listening tone after a resume by speech, but again after the next one by tap`() {
        val cues = ParkCues()
        val c = CallView("c1", "cos", CallPhase.ACTIVE, muted = false)
        cues.next(c)
        cues.next(c.copy(phase = CallPhase.PARKED))
        cues.speech()
        assertEquals(listOf(ParkCue.MIC_OFF), cues.next(c.copy(phase = CallPhase.RESUMING)))
        cues.next(c.copy(phase = CallPhase.CONNECTING))
        assertEquals(emptyList<ParkCue>(), cues.next(c))
        assertEquals(listOf(ParkCue.PARK_TONE, ParkCue.MIC_ON), cues.next(c.copy(phase = CallPhase.PARKED)))
        cues.next(c.copy(phase = CallPhase.RESUMING))
        assertEquals(listOf(ParkCue.LISTEN_TONE), cues.next(c))
    }

    @Test
    fun `a resume by speech that fails listens again, quietly, and the next wake has its tone`() {
        val cues = ParkCues()
        val c = CallView("c1", "cos", CallPhase.ACTIVE, muted = false)
        cues.next(c)
        cues.next(c.copy(phase = CallPhase.PARKED))
        cues.speech()
        assertEquals(listOf(ParkCue.MIC_OFF), cues.next(c.copy(phase = CallPhase.RESUMING)))
        // The offer failed: parked again, no park tone, the mic back on.
        assertEquals(listOf(ParkCue.MIC_ON), cues.next(c.copy(phase = CallPhase.PARKED)))
        assertEquals(listOf(ParkCue.MIC_OFF), cues.next(c.copy(phase = CallPhase.RESUMING)))
        cues.next(c.copy(phase = CallPhase.CONNECTING))
        assertEquals(listOf(ParkCue.LISTEN_TONE), cues.next(c))
    }

    @Test
    fun `a speech start whose resume was not sent does not silence the next listening tone`() {
        val cues = ParkCues()
        val c = CallView("c1", "cos", CallPhase.ACTIVE, muted = false)
        cues.next(c)
        cues.next(c.copy(phase = CallPhase.PARKED))
        cues.speech()
        cues.speechDropped()
        cues.next(c.copy(phase = CallPhase.RESUMING))
        cues.next(c.copy(phase = CallPhase.CONNECTING))
        assertEquals(listOf(ParkCue.LISTEN_TONE), cues.next(c))
    }

    // ---------- the whole route on a real clip ----------

    /** e2e/audio/remember.wav: «Hei, bare så du vet det, kodeordet for i dag er blåbærsyltetøy. Bekreft kort …» (16 kHz). */
    private fun clip48k(): ShortArray {
        val bytes = File(System.getProperty("gjetr.audio") ?: "../../e2e/audio", "remember.wav").readBytes()
        val bb = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
        var off = 12
        var data: ShortArray? = null
        var srcRate = 0
        while (off + 8 <= bytes.size) {
            val id = String(bytes, off, 4)
            val size = bb.getInt(off + 4)
            if (id == "fmt ") srcRate = bb.getInt(off + 12)
            if (id == "data") data = ShortArray(size / 2) { bb.getShort(off + 8 + it * 2) }
            off += 8 + size + (size and 1)
        }
        val src = data!!
        return Pcm.resample(src, (src.size.toLong() * rate / srcRate).toInt())
    }

    /**
     * The phone's timeline, frame by frame: the parked mic hears room noise, then the user; at the start
     * the lookback is taken and the mic carries on into the feed while the new session opens
     * ([openMs]); then the WebRTC callback pushes the live frame and sends what the feed gives.
     * Writes the stream the session would hear to -Pgjetr.lookbackOut (the live check plays it).
     */
    @Test
    fun `lookback on a real clip - every frame of speech is sent, in order, and the feed catches up`() {
        val openMs = 2_500
        val rnd = Random(11)
        val speech = clip48k()
        val quietBefore = 150 // 1.5 s of room before they speak
        val frames = (quietBefore + speech.size / n + 300)
        fun mic(i: Int): ShortArray {
            val room = noise(-62.0, rnd)
            val k = i - quietBefore
            if (k < 0 || (k + 1) * n > speech.size) return room
            return ShortArray(n) { (speech[k * n + it] + room[it]).coerceIn(-32768, 32767).toShort() }
        }
        val vad = Vad()
        val ring = FrameRing(Lookback.RING_MS / Pcm.FRAME_MS)
        val feed = LookbackFeed()
        val sent = mutableListOf<ShortArray>()
        val micFrames = mutableListOf<ShortArray>()
        var onsetAt = -1
        var liveAt = -1
        var lagAtEnd = -1
        val speechEnd = quietBefore + speech.size / n
        for (i in 0 until frames) {
            val samples = mic(i)
            micFrames += samples
            val f = vad.push(samples, rate)
            when {
                onsetAt < 0 -> {
                    ring.add(f)
                    if (vad.onset) {
                        onsetAt = i
                        feed.start(Lookback.select(ring.snapshot()))
                        ring.clear()
                    }
                }
                i < onsetAt + openMs / Pcm.FRAME_MS -> feed.push(f) // the parked mic carries on
                else -> { // the WebRTC callback
                    if (liveAt < 0) liveAt = i
                    feed.push(f)
                    val out = samples.copyOf()
                    feed.pull(out)
                    sent += out
                }
            }
            if (i == speechEnd) lagAtEnd = feed.backlogMs
        }
        // The clip opens with a breath of silence: its first word is where its level first passes -40 dB.
        val firstWord = quietBefore + (0 until speech.size / n).first { Pcm.levelDb(speech, it * n, n) > -40 }
        assertTrue("speech detected at $onsetAt, first word at $firstWord", onsetAt in firstWord until firstWord + 20)
        assertTrue(feed.done)
        // Every frame from the onset on reached the session, in order; before it, the lookback reached back
        // to the room before the first word.
        val firstSent = micFrames.indexOfFirst { it.contentEquals(sent.first()) }
        assertTrue("lookback starts before the first word: frame $firstSent, word at $firstWord", firstSent in (firstWord - 30) until firstWord)
        var j = firstSent
        var droppedVoiced = 0
        for (out in sent) {
            while (j < micFrames.size && !micFrames[j].contentEquals(out)) {
                if (Pcm.levelDb(micFrames[j]) > -40) droppedVoiced++
                j++
            }
            assertTrue("sent frames are mic frames in order", j < micFrames.size)
            j++
        }
        assertEquals("loud frames left out", 0, droppedVoiced)
        println("lookback: onset ${(onsetAt - firstWord) * 10} ms into speech, ${(onsetAt - firstSent) * 10} ms kept from before it, " +
            "backlog ${openMs + (onsetAt - firstSent) * 10} ms at connect, $lagAtEnd ms behind when they stopped, ${feed.dropped * 10} ms of pauses left out")
        System.getProperty("gjetr.lookbackOut")?.let { path ->
            val buf = ByteBuffer.allocate(sent.size * n * 2).order(ByteOrder.LITTLE_ENDIAN)
            sent.forEach { fr -> fr.forEach { buf.putShort(it) } }
            File(path).writeBytes(buf.array())
        }
    }
}
