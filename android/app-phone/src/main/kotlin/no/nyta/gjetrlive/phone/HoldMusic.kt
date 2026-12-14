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

/** A ready-made stream for the call screen's picker and Settings → Hold music. */
data class HoldStream(val name: String, val url: String)

/**
 * Ad-free stations only, each saying so itself; all three HTTPS MP3, checked to play on 2026-12-14.
 * ABM Lofi plays only openly licensed tracks and invites other apps to play its stream.
 */
object HoldStreams {
    val PRESETS = listOf(
        HoldStream("ABM Lofi", "https://stream.audiobookmanager.com/listen/lofi/radio.mp3"),
        HoldStream("Nightride Chillsynth", "https://stream.nightride.fm/chillsynth.mp3"),
        HoldStream("Ambient Sleeping Pill", "https://radio.stereoscenic.com/asp-h"),
    )
    val DEFAULT: String = PRESETS.first().url

    /** Streams once offered and dropped (REYFM plays ads): a phone that chose one gets [DEFAULT]. */
    private val RETIRED = setOf("https://listen.reyfm.de/lofi_320kbps.mp3")

    fun current(stored: String?): String = stored?.takeUnless { it in RETIRED } ?: DEFAULT

    /** The name the picker shows for [url]: the preset's, or the address's host for one's own. */
    fun label(url: String): String = PRESETS.firstOrNull { it.url == url }?.name
        ?: url.substringAfter("://").substringBefore('/').ifBlank { url }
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
