// Design 06, the phone's side of parking, as pure logic: voice activity on the parked mic, the few
// seconds kept from before the user started to talk, and the feed that plays them into the new WebRTC
// session's mic track and then catches up with the live mic. The Android parts (AudioRecord, the
// WebRTC audio callback, tones on the call's route) are thin adapters in :android-call and :app-phone.
//
// Why the track: GPT-Live v3 over WebRTC refuses audio sent any other way. Measured against codex
// 0.174 (design 06): `thread/realtime/appendAudio` from the host and `input_audio.append` on the data
// channel both get "Invalid value: 'input_audio.append'", and `response.item.create` takes text only.
// Speech played into the track after connecting is heard and transcribed in full.
//
// Audio is 16-bit mono PCM in 10 ms frames, the WebRTC audio callback's size.
package no.nyta.gjetrlive.core

import kotlin.math.PI
import kotlin.math.log10
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

object Pcm {
    const val FRAME_MS = 10

    /** Samples in one 10 ms frame at [rate]. */
    fun frameLength(rate: Int): Int = rate / (1000 / FRAME_MS)

    /** The frame's RMS in dBFS; -120 for digital silence. */
    fun levelDb(frame: ShortArray, off: Int = 0, len: Int = frame.size - off): Double {
        if (len <= 0) return -120.0
        var sum = 0.0
        for (i in off until off + len) {
            val v = frame[i] / 32768.0
            sum += v * v
        }
        val rms = sqrt(sum / len)
        return if (rms <= 1e-6) -120.0 else 20 * log10(rms)
    }

    /** [src] stretched or squeezed to [outLength] samples by linear interpolation (one frame to another rate). */
    fun resample(src: ShortArray, outLength: Int): ShortArray {
        if (outLength == src.size) return src.copyOf()
        val out = ShortArray(outLength)
        if (src.isEmpty() || outLength == 0) return out
        if (src.size == 1) return out.also { it.fill(src[0]) }
        val step = (src.size - 1).toDouble() / (outLength - 1).coerceAtLeast(1)
        for (i in 0 until outLength) {
            val x = i * step
            val j = x.toInt().coerceAtMost(src.size - 2)
            val f = x - j
            out[i] = (src[j] * (1 - f) + src[j + 1] * f).roundToInt().coerceIn(-32768, 32767).toShort()
        }
        return out
    }
}

/** One 10 ms frame and what the [Vad] made of it. */
class Frame(val samples: ShortArray, val rate: Int, val levelDb: Double, val voiced: Boolean)

/**
 * Thresholds of the parked mic's voice detector. Energy against an adaptive noise floor: cheap enough
 * to run for an hour on a phone, and the cost of a false start is small (the voice comes back, hears
 * nothing, and the call parks again), while a missed start costs the user their first words.
 *
 * @param startMarginDb a frame this far above the floor counts toward a start.
 * @param voicedMarginDb a frame this far above the floor counts as speech for the lookback and the
 *   catch-up (lower, so soft word ends and quiet first words are kept).
 * @param minLevelDb nothing quieter than this is speech, whatever the floor (a dead-quiet room).
 * @param onsetFrames, onsetWindow a start is this many loud frames within the last [onsetWindow]:
 *   100 ms of speech within 150 ms, so a click or a cough's tail does not start the voice.
 * @param warmupFrames no start in the first frames; the floor is learnt from them (300 ms).
 */
data class VadConfig(
    val startMarginDb: Double = 12.0,
    val voicedMarginDb: Double = 6.0,
    val minLevelDb: Double = -50.0,
    val onsetFrames: Int = 10,
    val onsetWindow: Int = 15,
    val warmupFrames: Int = 30,
    val minFloorDb: Double = -90.0,
    val maxFloorDb: Double = -35.0,
    /** Per frame toward a quieter level (fast) or a louder one (slow: ~3 s, and ~20 s while loud). */
    val floorFall: Double = 0.2,
    val floorRise: Double = 0.003,
    val floorRiseLoud: Double = 0.0005,
)

class Vad(private val config: VadConfig = VadConfig()) {
    var floorDb: Double = Double.NaN
        private set
    private var frames = 0
    private val recent = ArrayDeque<Boolean>()
    private var loudInWindow = 0

    /** Whether the frames so far hold a start of speech (latched until [reset]). */
    var onset: Boolean = false
        private set

    fun push(samples: ShortArray, rate: Int): Frame {
        val level = Pcm.levelDb(samples)
        frames++
        if (floorDb.isNaN()) floorDb = level.coerceIn(config.minFloorDb, config.maxFloorDb)
        val loud = frames > config.warmupFrames && level >= config.minLevelDb && level >= floorDb + config.startMarginDb
        val voiced = level >= config.minLevelDb && level >= floorDb + config.voicedMarginDb
        recent.addLast(loud)
        if (loud) loudInWindow++
        if (recent.size > config.onsetWindow && recent.removeFirst()) loudInWindow--
        if (loudInWindow >= config.onsetFrames) onset = true
        val rate1 = when {
            frames <= config.warmupFrames -> 0.3
            level < floorDb -> config.floorFall
            loud -> config.floorRiseLoud
            else -> config.floorRise
        }
        floorDb = (floorDb + (level - floorDb) * rate1).coerceIn(config.minFloorDb, config.maxFloorDb)
        return Frame(samples, rate, level, voiced)
    }

    fun reset() {
        onset = false
        recent.clear()
        loudInWindow = 0
    }
}

/** The last [capacity] frames, oldest first. Overwritten as it goes; nothing is kept once cleared. */
class FrameRing(val capacity: Int) {
    private val frames = ArrayDeque<Frame>(capacity)

    val size: Int get() = frames.size

    fun add(frame: Frame) {
        if (frames.size == capacity) frames.removeFirst()
        frames.addLast(frame)
    }

    fun snapshot(): List<Frame> = frames.toList()

    fun clear() = frames.clear()
}

object Lookback {
    /**
     * The ring's length. Speech is detected within ~150 ms of its start, but a quiet first word, an «eh»
     * or a breath before the sentence can come a second or two earlier and not reach the start
     * threshold. 4 s keeps that with room to spare, costs 384 KB at 48 kHz, and [select] trims it to
     * the spell of speech, so the extra seconds are not played when they hold nothing.
     */
    const val RING_MS = 4_000

    /** A pause this long ends a spell of speech. */
    const val GAP_MS = 600

    /** Kept of that pause before the first word, so its onset is not clipped. */
    const val PAD_MS = 200

    /**
     * What to play from the ring at a start: back to the start of the current spell of speech, i.e. to
     * the last [gapMs] without voiced frames, keeping [padMs] of that pause. The whole ring when there is
     * no such pause.
     */
    fun select(frames: List<Frame>, gapMs: Int = GAP_MS, padMs: Int = PAD_MS): List<Frame> {
        val gap = gapMs / Pcm.FRAME_MS
        val pad = min(padMs / Pcm.FRAME_MS, gap)
        var run = 0
        for (i in frames.indices.reversed()) {
            if (frames[i].voiced) run = 0 else run++
            if (run >= gap) return frames.subList(i + run - pad, frames.size).toList()
        }
        return frames.toList()
    }
}

/**
 * The frames from before the new session plus the live mic, as one stream into the session's mic
 * track. Each 10 ms the audio callback [push]es the live frame and [pull]s the frame to send instead.
 * The backlog shrinks by leaving out what is not speech beyond [keepPauseMs] of each pause; speech is
 * never sped up or cut. Once only the live frame is left, the feed is done and the live mic goes
 * straight through. Thread-safe (the parked mic's thread pushes until the WebRTC callback takes over).
 *
 * @param maxMs the backlog is never longer: if the session is slow to come, the oldest frames go.
 */
class LookbackFeed(private val keepPauseMs: Int = 120, private val maxMs: Int = 12_000) {
    private val queue = ArrayDeque<Frame>()
    private var pauseRun = 0

    /** Frames left out to catch up (for the log). */
    var dropped: Int = 0
        private set

    /** Caught up: [pull] leaves the live frame alone from now on. */
    var done: Boolean = false
        private set

    @Synchronized
    fun start(frames: List<Frame>) {
        queue.clear()
        frames.forEach(::enqueue)
    }

    @Synchronized
    fun push(frame: Frame) {
        if (!done) enqueue(frame)
    }

    private fun enqueue(frame: Frame) {
        queue.addLast(frame)
        while (queue.size * Pcm.FRAME_MS > maxMs) {
            queue.removeFirst()
            dropped++
        }
    }

    /** The backlog behind the live mic, in ms. */
    val backlogMs: Int @Synchronized get() = (queue.size - 1).coerceAtLeast(0) * Pcm.FRAME_MS

    /**
     * Writes the next frame into [out] (10 ms at the callback's rate, resampled if need be). Returns
     * false, with [out] untouched, once caught up.
     */
    @Synchronized
    fun pull(out: ShortArray): Boolean {
        if (done) return false
        while (true) {
            if (queue.size <= 1) {
                done = true
                queue.clear()
                return false
            }
            val head = queue.first()
            if (!head.voiced && pauseRun >= keepPauseMs / Pcm.FRAME_MS) {
                queue.removeFirst()
                dropped++
                continue
            }
            pauseRun = if (head.voiced) 0 else pauseRun + 1
            queue.removeFirst()
            val samples = if (head.samples.size == out.size) head.samples else Pcm.resample(head.samples, out.size)
            samples.copyInto(out)
            return true
        }
    }
}

/** The short soft tones of parking: down when the voice goes, up when it listens again. */
object Tones {
    /** About -18 dBFS: heard over the call route without startling. */
    const val AMPLITUDE = 0.12

    fun park(rate: Int): ShortArray = notes(rate, listOf(660.0, 440.0))
    fun listening(rate: Int): ShortArray = notes(rate, listOf(440.0, 660.0))

    private fun notes(rate: Int, freqs: List<Double>, noteMs: Int = 110, gapMs: Int = 40, fadeMs: Int = 12): ShortArray {
        val note = rate * noteMs / 1000
        val gap = rate * gapMs / 1000
        val fade = rate * fadeMs / 1000
        val out = ShortArray(freqs.size * note + (freqs.size - 1) * gap)
        freqs.forEachIndexed { k, f ->
            val base = k * (note + gap)
            for (i in 0 until note) {
                val env = min(1.0, min(i, note - 1 - i).toDouble() / fade)
                out[base + i] = (sin(2 * PI * f * i / rate) * AMPLITUDE * env * 32767).roundToInt().toShort()
            }
        }
        return out
    }
}

/** What the phone does as a call goes in and out of parking. */
enum class ParkCue { PARK_TONE, LISTEN_TONE, MIC_ON, MIC_OFF }

/**
 * Turns the call's views into cues: the park tone on parking, the listening tone when the voice is
 * connected again after a resume, and the parked mic on while parked and neither muted nor held. No
 * listening tone after a resume by speech: The user is already talking, and the tone would be in what
 * the voice hears.
 */
class ParkCues {
    private var phase: CallPhase? = null
    private var callId: String? = null
    private var resumed = false
    private var mic = false
    @Volatile private var bySpeech = false

    /** The parked mic heard the user start to talk (any thread). */
    fun speech() {
        bySpeech = true
    }

    /** That start did not bring the voice back (the resume was not sent): the next resume is not theirs. */
    fun speechDropped() {
        bySpeech = false
    }

    fun next(call: CallView?): List<ParkCue> {
        val out = mutableListOf<ParkCue>()
        if (call?.callId != callId) {
            phase = null
            resumed = false
            callId = call?.callId
        }
        val p = call?.phase
        if (p == CallPhase.PARKED && phase != CallPhase.PARKED && phase != CallPhase.RESUMING) out += ParkCue.PARK_TONE
        if (p == CallPhase.RESUMING) resumed = true
        // A resume that failed parks the call again: listen again, and the next resume starts afresh.
        if (p == CallPhase.PARKED && phase == CallPhase.RESUMING) {
            resumed = false
            bySpeech = false
        }
        if (p == CallPhase.ACTIVE && phase != CallPhase.ACTIVE && resumed) {
            if (!bySpeech) out += ParkCue.LISTEN_TONE
            resumed = false
        }
        if (p != CallPhase.PARKED && p != CallPhase.RESUMING && p != CallPhase.CONNECTING) bySpeech = false
        val listen = p == CallPhase.PARKED && call.muted.not() && call.held.not()
        if (listen && !mic) out += ParkCue.MIC_ON
        if (!listen && mic) out += ParkCue.MIC_OFF
        mic = listen
        phase = p
        return out
    }
}
