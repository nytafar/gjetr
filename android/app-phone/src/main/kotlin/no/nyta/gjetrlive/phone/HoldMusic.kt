// Hold music (issue #2): one internet radio stream, played while the line waits (Hold or parked) and
// stopped when it comes back; earpiece and Bluetooth only, never the speaker. Android's own MediaPlayer,
// on the call's route: during a call Telecom holds the audio focus and communication mode, so the stream
// plays as voice communication, as the park tones do.
package no.nyta.gjetrlive.phone

import android.media.AudioAttributes
import android.media.MediaPlayer
import android.util.Log
import no.nyta.gjetrlive.core.CallPhase
import no.nyta.gjetrlive.core.CallView

/** A ready-made stream for Settings → Hold music. HTTPS MP3, both checked to play on 2026-12-14. */
data class HoldStream(val name: String, val url: String)

object HoldStreams {
    val PRESETS = listOf(
        HoldStream("REYFM #LOFI", "https://listen.reyfm.de/lofi_320kbps.mp3"),
        HoldStream("Nightride Chillsynth", "https://stream.nightride.fm/chillsynth.mp3"),
    )
    val DEFAULT: String = PRESETS.first().url
}

/** The music's settings: on or off (also from the call screen), and the stream. */
data class HoldMusicPrefs(val on: Boolean = true, val url: String = HoldStreams.DEFAULT)

/**
 * Whether the music should play for [call]: on, a stream set, and the line waiting (held, or parked
 * with the voice let go). Not while it is resuming: the voice is on its way back. Not on the [speaker]:
 * only the earpiece and Bluetooth, so the room is spared and the parked mic does not hear it as speech.
 */
fun holdMusicWanted(call: CallView?, prefs: HoldMusicPrefs, speaker: Boolean): Boolean =
    call != null && prefs.on && prefs.url.isNotBlank() && !speaker && (call.held || call.phase == CallPhase.PARKED)

/** Plays one stream at a time; [play] with the same url keeps what plays, [stop] lets it go. Main thread. */
class HoldMusicPlayer {
    private companion object {
        const val TAG = "GjetrHoldMusic"
        /** The voice-call stream is loud on the earpiece; music sits under where speech would be. */
        const val VOLUME = 0.35f
    }

    private var player: MediaPlayer? = null
    private var playing: String? = null

    fun play(url: String) {
        if (playing == url && player != null) return
        stop()
        val p = MediaPlayer()
        try {
            p.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build(),
            )
            p.setVolume(VOLUME, VOLUME)
            p.setOnPreparedListener { if (player === it) it.start() }
            p.setOnErrorListener { mp, what, extra ->
                Log.w(TAG, "stream failed ($what/$extra): $url")
                if (player === mp) stop()
                true
            }
            p.setDataSource(url)
            p.prepareAsync()
        } catch (e: Exception) {
            Log.w(TAG, "could not start $url", e)
            p.release()
            return
        }
        player = p
        playing = url
    }

    fun stop() {
        val p = player ?: return
        player = null
        playing = null
        runCatching { p.stop() }
        p.release()
    }
}
