// Design 06 on the device: the mic while a call is parked, and the hand-over of what it heard to the
// new WebRTC session. The decisions (voice detector, how far back, how to catch up) are :core's
// Lookback.kt; this file only moves audio.
//
// What it heard never leaves the phone unless speech starts the voice: the ring lives in memory, is
// overwritten every 4 s, and is cleared when the mic stops. On a start it goes into the new session's
// mic track, and nowhere else.
package no.nyta.gjetrlive.call

import android.annotation.SuppressLint
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.os.Process
import android.os.SystemClock
import android.util.Log
import no.nyta.gjetrlive.core.Frame
import no.nyta.gjetrlive.core.FrameRing
import no.nyta.gjetrlive.core.Lookback
import no.nyta.gjetrlive.core.LookbackFeed
import no.nyta.gjetrlive.core.Pcm
import no.nyta.gjetrlive.core.Vad
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * The WebRTC audio callback's side (JavaAudioDeviceModule.AudioBufferCallback): while a lookback is
 * armed, every 10 ms mic buffer goes into the feed and the feed's frame is sent in its place, until it
 * has caught up. Unarmed it does nothing (one volatile read per 10 ms).
 */
object MicTap {
    private const val TAG = "GjetrMicTap"

    private class Armed(val vad: Vad, val feed: LookbackFeed, val firstBuffer: () -> Unit, val since: Long) {
        var started = false
    }

    @Volatile private var armed: Armed? = null

    /** From the parked mic, at the start of speech. [firstBuffer] runs on the first WebRTC buffer. */
    fun arm(vad: Vad, feed: LookbackFeed, firstBuffer: () -> Unit) {
        armed = Armed(vad, feed, firstBuffer, SystemClock.elapsedRealtime())
    }

    fun disarm() {
        armed = null
    }

    val isArmed: Boolean get() = armed != null

    /** The WebRTC record thread. Returns [captureTimeNs] unchanged. */
    fun onBuffer(buffer: ByteBuffer, audioFormat: Int, channelCount: Int, sampleRate: Int, bytesRead: Int, captureTimeNs: Long): Long {
        val a = armed ?: return captureTimeNs
        if (!a.started) {
            a.started = true
            a.firstBuffer()
            Log.i(TAG, "first buffer ${SystemClock.elapsedRealtime() - a.since} ms after the start, backlog ${a.feed.backlogMs} ms, ${sampleRate} Hz")
        }
        if (audioFormat != AudioFormat.ENCODING_PCM_16BIT || channelCount != 1 || bytesRead <= 0) {
            Log.w(TAG, "unexpected mic format $audioFormat/$channelCount: lookback dropped")
            armed = null
            return captureTimeNs
        }
        val bytes = buffer.duplicate()
        bytes.position(0)
        val shorts = bytes.order(ByteOrder.nativeOrder()).asShortBuffer()
        val n = bytesRead / 2
        val live = ShortArray(n).also { shorts.get(it, 0, n) }
        a.feed.push(a.vad.push(live, sampleRate))
        val out = ShortArray(n)
        if (a.feed.pull(out)) {
            shorts.position(0)
            shorts.put(out, 0, n)
        }
        if (a.feed.done) {
            Log.i(TAG, "caught up ${SystemClock.elapsedRealtime() - a.since} ms after the start, ${a.feed.dropped * Pcm.FRAME_MS} ms of pauses left out")
            armed = null
        }
        return captureTimeNs
    }
}

/**
 * The mic while parked: listens for the user starting to talk, keeping the last [Lookback.RING_MS] in
 * memory. On a start it arms [MicTap] with what to play and calls [onSpeech] (once), then keeps
 * feeding the live mic into the feed until WebRTC's own recording has started, so nothing said in
 * between is lost. Same source and route as the call (VOICE_COMMUNICATION under Telecom).
 */
class ParkedMic(private val onSpeech: () -> Unit) {
    companion object {
        private const val TAG = "GjetrParkedMic"
        const val RATE = 48_000

        /** A start that never reaches WebRTC is given up after this; the backlog is dropped. */
        private const val HANDOVER_MS = 20_000L
    }

    @Volatile private var thread: Thread? = null
    @Volatile private var handover = false
    /** Between [start] and [stop]: the call is parked and the mic should be listening. */
    @Volatile private var wanted = false
    /** A start that will not reach WebRTC: drop it and listen for the next one. */
    @Volatile private var again = false

    val listening: Boolean get() = thread != null

    /**
     * Listens. While a start is still being handed over (the call went back to parked because the
     * resume failed), that start is dropped and the mic listens again: speech must still wake the call.
     */
    @Synchronized
    fun start() {
        wanted = true
        if (thread != null) {
            if (handover) again = true
            return
        }
        handover = false
        again = false
        thread = Thread(::run, "gjetr-parked-mic").also { it.start() }
    }

    /** The start just heard did not send a resume (no host, on hold): listen for the next one. */
    @Synchronized
    fun relisten() {
        if (thread != null && handover && wanted) again = true
    }

    /**
     * Stops listening. A start already handed over keeps feeding until WebRTC takes over; [force] (the
     * call ended) drops it too.
     */
    @Synchronized
    fun stop(force: Boolean = false) {
        wanted = false
        again = false
        if (force) {
            MicTap.disarm()
            handover = false
        }
        if (!handover) thread = null
    }

    @SuppressLint("MissingPermission") // the call's service runs only with RECORD_AUDIO granted
    private fun run() {
        Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
        val me = Thread.currentThread()
        val n = Pcm.frameLength(RATE)
        val min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val record = try {
            AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min, n * 2 * 10))
        } catch (e: Exception) {
            Log.w(TAG, "no mic", e)
            thread = null
            return
        }
        var vad = Vad()
        val ring = FrameRing(Lookback.RING_MS / Pcm.FRAME_MS)
        var feed: LookbackFeed? = null
        var handedAt = 0L
        try {
            if (record.state != AudioRecord.STATE_INITIALIZED) {
                Log.w(TAG, "mic not initialised")
                return
            }
            record.startRecording()
            while (thread === me) {
                if (again) {
                    // The start went nowhere: back to listening, with a fresh detector and an empty ring.
                    MicTap.disarm()
                    synchronized(this) { again = false; handover = false }
                    feed = null
                    ring.clear()
                    vad = Vad()
                    Log.i(TAG, "listening again")
                }
                val samples = ShortArray(n)
                var got = 0
                while (got < n) {
                    val r = record.read(samples, got, n - got)
                    if (r <= 0) {
                        Log.w(TAG, "mic read $r")
                        return
                    }
                    got += r
                }
                val frame: Frame = vad.push(samples, RATE)
                val f = feed
                if (f == null) {
                    ring.add(frame)
                    if (vad.onset) {
                        val picked = Lookback.select(ring.snapshot())
                        ring.clear()
                        val started = LookbackFeed().also { it.start(picked) }
                        feed = started
                        handover = true
                        handedAt = SystemClock.elapsedRealtime()
                        // From here on the WebRTC thread pushes; this one stops at its first buffer.
                        MicTap.arm(vad, started) { synchronized(this) { handover = false; if (thread === me) { if (wanted) again = true else thread = null } } }
                        Log.i(TAG, "speech: ${picked.size * Pcm.FRAME_MS} ms kept from before it")
                        onSpeech()
                    }
                } else if (thread === me) { // not once WebRTC has started pushing
                    f.push(frame)
                    if (SystemClock.elapsedRealtime() - handedAt > HANDOVER_MS) {
                        Log.w(TAG, "the voice did not come back in time: lookback dropped")
                        // Still parked: listen again rather than leave the call deaf to speech.
                        synchronized(this) { if (wanted) again = true else { MicTap.disarm(); handover = false; if (thread === me) thread = null } }
                    }
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "parked mic", e)
        } finally {
            ring.clear()
            runCatching { record.stop() }
            record.release()
            synchronized(this) { if (thread === me) thread = null }
        }
    }
}

/** Plays the parking tones on the call's route (Telecom has it in communication mode). */
object ParkTones {
    private const val RATE = 48_000

    fun play(samples: ShortArray) {
        val track = try {
            AudioTrack.Builder()
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build(),
                )
                .setAudioFormat(AudioFormat.Builder().setSampleRate(RATE).setEncoding(AudioFormat.ENCODING_PCM_16BIT).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
                .setTransferMode(AudioTrack.MODE_STATIC)
                .setBufferSizeInBytes(samples.size * 2)
                .build()
        } catch (e: Exception) {
            Log.w("GjetrParkTones", "no tone", e)
            return
        }
        track.write(samples, 0, samples.size)
        track.setNotificationMarkerPosition(samples.size)
        track.setPlaybackPositionUpdateListener(object : AudioTrack.OnPlaybackPositionUpdateListener {
            override fun onMarkerReached(t: AudioTrack) = t.release()
            override fun onPeriodicNotification(t: AudioTrack) = Unit
        })
        track.play()
    }

    fun rate(): Int = RATE
}
