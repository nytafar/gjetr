package no.nyta.gjetrlive.phone

import no.nyta.gjetrlive.core.CallPhase
import no.nyta.gjetrlive.core.CallView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
}
