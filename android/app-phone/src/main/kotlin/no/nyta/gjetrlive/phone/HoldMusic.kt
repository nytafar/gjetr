// Hold music (issue #2): one internet radio stream, played while the line waits (Hold or parked) and
// stopped when it comes back; also, after a few quiet seconds, while the agent works on what the voice
// handed it (issue #9); earpiece and Bluetooth only, never the speaker. Android's own MediaPlayer,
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

/**
 * The music's settings: on or off (also from the call screen), the stream, and whether it also plays
 * while the agent works ([whileWorking] counts only when [on]).
 */
data class HoldMusicPrefs(val on: Boolean = true, val url: String = HoldStreams.DEFAULT, val whileWorking: Boolean = true)

/** What the music should do: play [url] from [at] ([Clock.now] millis; 0 is at once). */
data class MusicCue(val url: String, val at: Long = 0)

/** How long the line is quiet, while the agent works, before the music starts (issue #9). */
const val WORK_QUIET_MS = 4_000L

/**
 * The music for [call]: at once while the line waits ([holdMusicWanted]); while the agent works on a
 * handoff and the voice is there, once nobody has spoken for [WORK_QUIET_MS], so a quick answer gets no
 * snatch of music and speech on the line stops it. The host's say for the call ([CallView.workMusic])
 * goes before the phone's own "also while the agent works". Null: quiet.
 */
fun musicCue(call: CallView?, prefs: HoldMusicPrefs, speaker: Boolean): MusicCue? = when {
    holdMusicWanted(call, prefs, speaker) -> MusicCue(prefs.url)
    call != null && prefs.on && (call.workMusic ?: prefs.whileWorking) && prefs.url.isNotBlank() && !speaker &&
        call.phase == CallPhase.ACTIVE && !call.held && call.working.isNotEmpty() ->
        MusicCue(prefs.url, call.spokeAt?.plus(WORK_QUIET_MS) ?: 0L)
    else -> null
}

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
