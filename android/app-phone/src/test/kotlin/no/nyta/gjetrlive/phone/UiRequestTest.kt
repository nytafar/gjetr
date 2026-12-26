package no.nyta.gjetrlive.phone

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UiRequestTest {
    private val term = UiRequest.OpenTerm("t7", null, 1)

    @Test
    fun `a tapped notification brings the main screen forward from any other`() {
        for (route in listOf(Screens.SETTINGS, Screens.USAGE, Screens.PAIR, Screens.WATCH, Screens.CALL)) {
            assertTrue(route, opensMainFirst(term, route))
            assertTrue(route, opensMainFirst(UiRequest.Assist(1), route))
        }
    }

    @Test
    fun `the main screen takes it itself, and the usage page opens over any screen`() {
        assertFalse(opensMainFirst(term, Screens.MAIN))
        assertFalse(opensMainFirst(term, null))
        assertFalse(opensMainFirst(UiRequest.OpenUsage(1), Screens.SETTINGS))
    }
}
