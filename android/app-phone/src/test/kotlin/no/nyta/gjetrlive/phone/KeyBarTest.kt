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
        val pressed = mutableListOf<Pair<BarKey, Mods>>()
        var keyboard = 0
        val keys = TerminalKeys { k, m -> pressed += k to m }
        pressRailKey(BarKey.CTRL, latches, keys, { keyboard++ })
        pressRailKey(BarKey.ALT, latches, keys, { keyboard++ })
        pressRailKey(BarKey.ALT, latches, keys, { keyboard++ })
        pressRailKey(BarKey.UP, latches, keys, { keyboard++ })
        pressRailKey(BarKey.DOWN, latches, keys, { keyboard++ })
        pressRailKey(BarKey.KEYBOARD, latches, keys, { keyboard++ })
        assertEquals(listOf(BarKey.UP to Mods(ctrl = true, alt = true), BarKey.DOWN to Mods(alt = true)), pressed)
        assertEquals(Latch.OFF, latches.ctrl)
        assertEquals(Latch.LOCKED, latches.alt)
        assertEquals(1, keyboard)
    }

    @Test
    fun `xterm bytes for rail keys`() {
        assertEquals("\u001b[A", s(xtermBytes(BarKey.UP, Mods())))
        assertEquals("\u001bOA", s(xtermBytes(BarKey.UP, Mods(), applicationCursorKeys = true)))
        assertEquals("\u001b[1;5D", s(xtermBytes(BarKey.LEFT, Mods(ctrl = true))))
        assertEquals("\u001b[1;7C", s(xtermBytes(BarKey.RIGHT, Mods(ctrl = true, alt = true))))
        assertEquals("\u001b[5~", s(xtermBytes(BarKey.PGUP, Mods())))
        assertEquals("\u001b[6;3~", s(xtermBytes(BarKey.PGDN, Mods(alt = true))))
        assertEquals("\u001b\r", s(xtermBytes(BarKey.ENTER, Mods(alt = true))))
        assertEquals("\u001f", s(xtermBytes(BarKey.SLASH, Mods(ctrl = true))))
        assertEquals("\u001b[Z", s(xtermBytes(BarKey.SHIFT_TAB, Mods())))
        assertEquals("\u001b\u001b", s(xtermBytes(BarKey.ESC_ESC, Mods())))
        assertNull(xtermBytes(BarKey.CTRL, Mods()))
        assertFalse(BarKey.KEYBOARD.sends())
        assertTrue(BarKey.TAB.sends())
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
