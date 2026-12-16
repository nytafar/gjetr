package no.nyta.gjetrlive.wear

import no.nyta.gjetrlive.core.CallPhase
import no.nyta.gjetrlive.core.CallView
import no.nyta.gjetrlive.core.Caption
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.core.LinkState
import no.nyta.gjetrlive.core.Role
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class WearStatusTest {
    private val up = ClientState(link = LinkState.UP)

    @Test
    fun `screen follows pairing, link and call phase`() {
        assertEquals(Screen.UNPAIRED, screenFor(false, up))
        assertEquals(Screen.UNPAIRED, screenFor(true, null))
        assertEquals(Screen.OFFLINE, screenFor(true, ClientState(link = LinkState.CONNECTING)))
        assertEquals(Screen.LINES, screenFor(true, up))
        assertEquals(Screen.CALLING, screenFor(true, up.copy(call = CallView("c", "cos", CallPhase.STARTING, false))))
        assertEquals(Screen.CONNECTING, screenFor(true, up.copy(call = CallView("c", "cos", CallPhase.CONNECTING, false))))
        // A call survives a link drop (grace), so it wins over the link state.
        assertEquals(Screen.IN_CALL, screenFor(true, ClientState(call = CallView("c", "cos", CallPhase.ACTIVE, false))))
    }

    @Test
    fun `last caption is the newest of the call's line`() {
        val a = Caption("cos", Role.USER, "hello", true)
        val b = Caption("echo", Role.ASSISTANT, "annet", true)
        assertNull(lastCaption(up.copy(captions = listOf(a))))
        assertEquals(a, lastCaption(up.copy(call = CallView("c", "cos", CallPhase.ACTIVE, false), captions = listOf(a, b))))
    }
}
