package no.nyta.gjetrlive.phone

import no.nyta.gjetrlive.core.CallPhase
import no.nyta.gjetrlive.core.CallView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HoldMusicTest {
    private fun call(phase: CallPhase, held: Boolean = false) = CallView("c", "l", phase, muted = false, held = held)

    @Test
    fun `plays while the line waits`() {
        val on = HoldMusicPrefs()
        assertTrue(holdMusicWanted(call(CallPhase.ACTIVE, held = true), on, speaker = false))
        assertTrue(holdMusicWanted(call(CallPhase.PARKED), on, speaker = false))
        assertTrue(holdMusicWanted(call(CallPhase.PARKED, held = true), on, speaker = false))
    }

    @Test
    fun `quiet while the voice is there or on its way back`() {
        val on = HoldMusicPrefs()
        assertFalse(holdMusicWanted(call(CallPhase.ACTIVE), on, speaker = false))
        assertFalse(holdMusicWanted(call(CallPhase.RESUMING), on, speaker = false))
        assertFalse(holdMusicWanted(null, on, speaker = false))
    }

    @Test
    fun `never on the speaker`() {
        assertFalse(holdMusicWanted(call(CallPhase.ACTIVE, held = true), HoldMusicPrefs(), speaker = true))
        assertFalse(holdMusicWanted(call(CallPhase.PARKED), HoldMusicPrefs(), speaker = true))
    }

    @Test
    fun `off, or no stream, is quiet`() {
        val held = call(CallPhase.ACTIVE, held = true)
        assertFalse(holdMusicWanted(held, HoldMusicPrefs(on = false), speaker = false))
        assertFalse(holdMusicWanted(held, HoldMusicPrefs(url = " "), speaker = false))
    }

    @Test
    fun `a dropped stream with ads falls back to the default`() {
        assertEquals(HoldStreams.DEFAULT, HoldStreams.current("https://listen.reyfm.de/lofi_320kbps.mp3"))
        assertEquals(HoldStreams.DEFAULT, HoldStreams.current(null))
        assertEquals("https://example.org/x.mp3", HoldStreams.current("https://example.org/x.mp3"))
    }

    @Test
    fun `the picker names presets, and one's own by its host`() {
        assertEquals("Nightride Chillsynth", HoldStreams.label("https://stream.nightride.fm/chillsynth.mp3"))
        assertEquals("example.org", HoldStreams.label("https://example.org/x.mp3"))
    }

    private fun working(spokeAt: Long? = 1_000L, held: Boolean = false, phase: CallPhase = CallPhase.ACTIVE) =
        CallView("c", "l", phase, muted = false, held = held, working = setOf("d1"), spokeAt = spokeAt)

    @Test
    fun `while the agent works it plays once the line has been quiet a while`() {
        assertEquals(MusicCue(HoldMusicPrefs().url, 1_000L + WORK_QUIET_MS), musicCue(working(), HoldMusicPrefs(), speaker = false))
        assertEquals(MusicCue(HoldMusicPrefs().url, 0L), musicCue(working(spokeAt = null), HoldMusicPrefs(), speaker = false))
    }

    @Test
    fun `the host's say for the call goes before the phone's work switch`() {
        val off = HoldMusicPrefs(whileWorking = false)
        assertEquals(MusicCue(off.url, 1_000L + WORK_QUIET_MS), musicCue(working().copy(workMusic = true), off, speaker = false))
        assertNull(musicCue(working().copy(workMusic = false), HoldMusicPrefs(), speaker = false))
        assertNull(musicCue(working().copy(workMusic = true), HoldMusicPrefs(on = false), speaker = false))
        assertNull(musicCue(working().copy(workMusic = true), off, speaker = true))
    }

    @Test
    fun `nothing in flight, or the work switch or music off, or the speaker, is quiet`() {
        assertNull(musicCue(call(CallPhase.ACTIVE), HoldMusicPrefs(), speaker = false))
        assertNull(musicCue(working(), HoldMusicPrefs(whileWorking = false), speaker = false))
        assertNull(musicCue(working(), HoldMusicPrefs(on = false), speaker = false))
        assertNull(musicCue(working(), HoldMusicPrefs(), speaker = true))
        assertNull(musicCue(working(phase = CallPhase.RESUMING), HoldMusicPrefs(), speaker = false))
    }

    @Test
    fun `a held line plays at once, work or not`() {
        assertEquals(MusicCue(HoldMusicPrefs().url), musicCue(working(held = true), HoldMusicPrefs(), speaker = false))
        assertEquals(MusicCue(HoldMusicPrefs().url), musicCue(call(CallPhase.PARKED), HoldMusicPrefs(whileWorking = false), speaker = false))
    }
}
