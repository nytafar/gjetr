package no.nyta.gjetrlive.phone

import no.nyta.gjetrlive.core.AgentRow
import no.nyta.gjetrlive.core.TermAttention
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class KeyBarTest {
    private fun s(b: ByteArray?) = b?.let(::String)

    @Test
    fun `a latch goes off, once, locked, off and a once latch is spent by one key`() {
        assertEquals(Latch.ONCE, Latch.OFF.tap())
        assertEquals(Latch.LOCKED, Latch.ONCE.tap())
        assertEquals(Latch.OFF, Latch.LOCKED.tap())
        assertEquals(Latch.OFF, Latch.ONCE.spend())
        assertEquals(Latch.LOCKED, Latch.LOCKED.spend())
        assertFalse(Latch.OFF.active)
    }

    @Test
    fun `the rail types with the latched modifiers and spends them`() {
        val latches = KeyLatches()
        val sent = mutableListOf<Pair<Any, Mods>>()
        val keys = object : TerminalKeys {
            override fun press(key: BarKey, mods: Mods) {
                sent += key to mods
            }

            override fun type(text: String, mods: Mods) {
                sent += text to mods
            }
        }
        val input = RailInput(latches) { keys }
        latches.ctrl = latches.ctrl.tap()
        latches.alt = latches.alt.tap().tap()
        input.press(BarKey.UP)
        input.press(BarKey.DOWN)
        latches.shift = latches.shift.tap()
        input.press(BarKey.TAB)
        input.type("/")
        assertEquals(
            listOf(BarKey.UP to Mods(ctrl = true, alt = true), BarKey.DOWN to Mods(alt = true), BarKey.TAB to Mods(alt = true, shift = true), "/" to Mods(alt = true)),
            sent,
        )
        assertEquals(Latch.OFF, latches.ctrl)
        assertEquals(Latch.LOCKED, latches.alt)
        assertEquals(Latch.OFF, latches.shift)

        // A Once Ctrl, then a held Home in the cross: every repeat is Ctrl+Home, and the next key is plain.
        sent.clear()
        latches.alt = Latch.OFF
        latches.ctrl = latches.ctrl.tap()
        val mods = input.press(BarKey.HOME)
        input.repeat(BarKey.HOME, mods)
        input.repeat(BarKey.HOME, mods)
        input.press(BarKey.END)
        assertEquals(listOf(BarKey.HOME to Mods(ctrl = true), BarKey.HOME to Mods(ctrl = true), BarKey.HOME to Mods(ctrl = true), BarKey.END to Mods()), sent)
    }

    @Test
    fun `xterm bytes for rail keys`() {
        assertEquals("\u001b[A", s(xtermBytes(BarKey.UP, Mods())))
        assertEquals("\u001bOA", s(xtermBytes(BarKey.UP, Mods(), applicationCursorKeys = true)))
        assertEquals("\u001b[1;5D", s(xtermBytes(BarKey.LEFT, Mods(ctrl = true))))
        assertEquals("\u001b[1;7C", s(xtermBytes(BarKey.RIGHT, Mods(ctrl = true, alt = true))))
        assertEquals("\u001b[1;2A", s(xtermBytes(BarKey.UP, Mods(shift = true))))
        assertEquals("\u001b[5~", s(xtermBytes(BarKey.PGUP, Mods())))
        assertEquals("\u001b[6;3~", s(xtermBytes(BarKey.PGDN, Mods(alt = true))))
        assertEquals("\u001b[H", s(xtermBytes(BarKey.HOME, Mods())))
        assertEquals("\u001b[F", s(xtermBytes(BarKey.END, Mods())))
        // Claude Code's top and bottom of the conversation.
        assertEquals("\u001b[1;5H", s(xtermBytes(BarKey.HOME, Mods(ctrl = true))))
        assertEquals("\u001b[1;5F", s(xtermBytes(BarKey.END, Mods(ctrl = true))))
        assertEquals("\u001b[5;2~", s(xtermBytes(BarKey.PGUP, Mods(shift = true))))
        assertEquals("\u001b\r", s(xtermBytes(BarKey.ENTER, Mods(alt = true))))
        // Shift, then Tab, is Shift-Tab; Esc twice is Esc Esc, with no key of its own.
        assertEquals("\u001b[Z", s(xtermBytes(BarKey.TAB, Mods(shift = true))))
        assertEquals("\u0001", s(xtermBytes(BarKey.BOL, Mods())))
        assertEquals("\u0005", s(xtermBytes(BarKey.EOL, Mods())))
    }

    @Test
    fun `the rail has ten or eleven keys and as many rare characters`() {
        assertEquals(
            listOf(RailSlot.CTRL, RailSlot.ALT, RailSlot.SHIFT, RailSlot.ESC, RailSlot.TAB, RailSlot.DIR, RailSlot.SYM, RailSlot.TILDE, RailSlot.MINUS, RailSlot.ENTER, RailSlot.KEYBOARD),
            Rail.slots(11),
        )
        assertEquals(5, Rail.slots(11).indexOf(RailSlot.DIR)) // dead centre
        assertEquals(Rail.slots(11) - RailSlot.MINUS, Rail.slots(10))
        assertEquals(11, Rail.rare(11).size)
        assertEquals(10, Rail.rare(10).size)
        assertTrue("-" in Rail.rare(10))
        assertFalse("-" in Rail.rare(11))
    }

    @Test
    fun `a key keeps its shape - narrower is shorter`() {
        val (w10, h10) = Rail.keySize(412f, 10)
        assertEquals(36.4f, w10, 0.01f)
        assertEquals(44f, h10, 0.01f)
        val (w11, h11) = Rail.keySize(412f, 11)
        assertEquals(32.73f, w11, 0.01f)
        assertEquals(w11 * 1.22f, h11, 0.01f)
    }

    @Test
    fun `the cross - where a finger is, and its keys`() {
        assertEquals(CrossKey.MID, CrossKey.under(10f, -10f, 48f))
        assertEquals(CrossKey.LEFT, CrossKey.under(-48f, 0f, 48f))
        assertEquals(CrossKey.BOL, CrossKey.under(-96f, 5f, 48f))
        assertEquals(CrossKey.BOL, CrossKey.under(-300f, 0f, 48f))
        assertEquals(CrossKey.PGUP, CrossKey.under(-50f, -50f, 48f))
        assertEquals(CrossKey.UP, CrossKey.under(0f, -48f, 48f))
        assertEquals(CrossKey.HOME, CrossKey.under(96f, -60f, 48f))
        assertEquals(CrossKey.END, CrossKey.under(50f, 200f, 48f))
        assertEquals(CrossKey.DOWN, CrossKey.under(0f, 30f, 48f))
        assertEquals(CrossKey.EOL, CrossKey.under(100f, 0f, 48f))
        assertTrue(CrossKey.PGUP.quiet && CrossKey.BOL.quiet && !CrossKey.UP.quiet)
        assertEquals(11, CrossKey.entries.size)
    }

    @Test
    fun `control characters and typed text with modifiers`() {
        assertEquals("\u0003", controlCharacter('c'))
        assertEquals("\u0003", controlCharacter('C'))
        assertEquals("\u0000", controlCharacter(' '))
        assertEquals("\u001b", controlCharacter('['))
        assertEquals("\u007f", controlCharacter('?'))
        assertNull(controlCharacter('é'))
        assertEquals("\u0003x", withModifiers("cx", Mods(ctrl = true)))
        assertEquals("Ab", withModifiers("ab", Mods(shift = true)))
        assertEquals("\u001bb", withModifiers("b", Mods(alt = true)))
        assertEquals("\u001b\u0001", withModifiers("a", Mods(ctrl = true, alt = true)))
        assertEquals("", withModifiers("", Mods(ctrl = true)))
    }
}

class CenterTest {
    @Test
    fun `the middle survives a save as one string`() {
        for (c in listOf(Center.Cos("cos"), Center.Terminal("mac/t7", "hc:mac/t7"), Center.Terminal("t1", null), Center.Terminal(null, "hc:t2"))) {
            assertEquals(c, Center.decode(c.encode()))
        }
        assertNull(Center.decode(null))
        assertNull(Center.decode("junk"))
        assertNull(Center.decode("term\u0000\u0000"))
    }

    @Test
    fun `an agent row leads to cos or its terminal`() {
        fun row(isCos: Boolean, addr: String?, lineId: String?) = AgentRow(
            key = addr ?: lineId ?: "x", title = "x", isCos = isCos, addr = addr, lineId = lineId,
            machine = null, where = null, attention = TermAttention.IDLE, msg = null, pinned = false, agent = null, changedAtMs = null,
        )
        assertEquals(Center.Cos("cos"), Center.of(row(true, null, "cos")))
        assertEquals(Center.Terminal("t1", "hc:t1"), Center.of(row(false, "t1", "hc:t1")))
        assertNull(Center.of(row(false, null, null)))
    }
}
