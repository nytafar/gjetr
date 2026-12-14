package no.nyta.gjetrlive.phone

import no.nyta.gjetrlive.core.CallPhase
import no.nyta.gjetrlive.core.CallView
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HoldMusicTest {
    private fun call(phase: CallPhase, held: Boolean = false) = CallView("c", "l", phase, muted = false, held = held)

    @Test
    fun `plays while the line waits`() {
        val on = HoldMusicPrefs()
        assertTrue(holdMusicWanted(call(CallPhase.ACTIVE, held = true), on))
        assertTrue(holdMusicWanted(call(CallPhase.PARKED), on))
        assertTrue(holdMusicWanted(call(CallPhase.PARKED, held = true), on))
    }

    @Test
    fun `quiet while the voice is there or on its way back`() {
        val on = HoldMusicPrefs()
        assertFalse(holdMusicWanted(call(CallPhase.ACTIVE), on))
        assertFalse(holdMusicWanted(call(CallPhase.RESUMING), on))
        assertFalse(holdMusicWanted(null, on))
    }

    @Test
    fun `off, or no stream, is quiet`() {
        val held = call(CallPhase.ACTIVE, held = true)
        assertFalse(holdMusicWanted(held, HoldMusicPrefs(on = false)))
        assertFalse(holdMusicWanted(held, HoldMusicPrefs(url = " ")))
    }
}
