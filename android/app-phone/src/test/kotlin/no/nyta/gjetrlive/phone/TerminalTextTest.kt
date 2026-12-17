package no.nyta.gjetrlive.phone

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TerminalTextTest {
    @Test
    fun `a paragraph Claude Code wrapped to the phone's width comes out as one`() {
        val copied = """
            |«Interface»-menyen: den finner jeg ikke. Innstillingssiden
            |  har ingen slik meny lenger. Classic/New-valget ble
            |  fjernet i forrige runde, og strengene har bare en gammel
            |  kommentar.
        """.trimMargin()
        assertEquals(
            "«Interface»-menyen: den finner jeg ikke. Innstillingssiden har ingen slik meny lenger. " +
                "Classic/New-valget ble fjernet i forrige runde, og strengene har bare en gammel kommentar.",
            TerminalText.unwrap(copied, 60),
        )
    }

    @Test
    fun `short lines, blank lines and list items stay their own`() {
        val copied = """
            |  Status:
            |
            |  - first item that is long enough to have been wrapped by the
            |    terminal width here
            |  - second
            |  Done.
        """.trimMargin()
        assertEquals(
            "Status:\n\n- first item that is long enough to have been wrapped by the terminal width here\n- second\nDone.",
            TerminalText.unwrap(copied, 64),
        )
    }

    @Test
    fun `one line is only trimmed`() {
        assertEquals("ls -la", TerminalText.unwrap("  ls -la  ", 60))
    }

    @Test
    fun `keyboard text with a line break is a paste, a key is not`() {
        assertTrue(TerminalText.looksPasted("a\nb".toByteArray()))
        assertTrue(TerminalText.looksPasted("line\r".toByteArray()))
        assertFalse(TerminalText.looksPasted("\r".toByteArray()))
        assertFalse(TerminalText.looksPasted("hello".toByteArray()))
        assertArrayEquals("\u001b[200~a\nb\u001b[201~".toByteArray(), TerminalText.bracketed("a\nb".toByteArray()))
    }

    @Test
    fun `bracketed paste follows the program, across chunks, and a reset turns it off`() {
        val p = BracketedPaste()
        p.feed("hello \u001b[?20".toByteArray())
        assertFalse(p.on)
        p.feed("04h prompt".toByteArray())
        assertTrue(p.on)
        p.feed("\u001b[?2004l".toByteArray())
        assertFalse(p.on)
        p.feed("\u001b[?2004h".toByteArray())
        p.feed("\u001bc".toByteArray())
        assertFalse(p.on)
    }
}
