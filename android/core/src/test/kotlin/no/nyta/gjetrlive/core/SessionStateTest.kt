package no.nyta.gjetrlive.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** SessionReducer: rev rule, held turns, item edits by key, removed, pages (spec 05, 4.6). */
class SessionStateTest {
    private val picker = Picker(Opt.Null, options = emptyList(), scopes = emptyList(), enabled = false)
    private val info = SessionInfo(SessionAgent.CLAUDE_CODE, cwd = "/home/user/x", model = picker, effort = Opt.Null, mode = picker)

    private fun text(key: String, md: String = key) = Item.Text(key, md)
    private fun turn(id: String, n: Int, vararg items: Item, live: Boolean = false) =
        Turn(id, n, Opt.Some(TurnPrompt("p$n")), items.toList(), live)

    private fun snapshot(vararg turns: Turn, rev: Int = 1) = SessionView.of(
        HostMessage.SessionSnapshot(
            sessionKey = "claude:s", addr = "t1", agent = SessionAgent.CLAUDE_CODE, rev = rev, info = info,
            turns = turns.toList(), earlier = Earlier.Count(5), pending = Opt.Null, rows = emptyList(),
        ),
    )

    private fun patch(rev: Int, vararg turns: TurnPatch, removed: List<String>? = null, pending: Opt<PendingRequest> = Opt.Absent, problem: Opt<String> = Opt.Absent) =
        HostMessage.SessionPatch("claude:s", rev, turns = turns.toList().ifEmpty { null }, removed = removed, pending = pending, problem = problem)

    @Test
    fun `a patch applies only at rev plus one`() {
        val v = snapshot(turn("a", 1))
        assertNull(SessionReducer.patched(v, patch(3)))
        assertNull(SessionReducer.patched(v, patch(1)))
        assertNull(SessionReducer.patched(v, HostMessage.SessionPatch("claude:other", 2)))
        assertEquals(2, SessionReducer.patched(v, patch(2))!!.rev)
    }

    @Test
    fun `set replaces by key and adds, drop removes, order orders`() {
        val v = snapshot(turn("a", 1, text("x"), text("y"), text("z"), live = true))
        val next = SessionReducer.patched(
            v,
            patch(2, TurnPatch.Edit("a", head = TurnHead(live = false, outcome = TurnOutcome.COMPLETED), set = listOf(text("y", "Y"), text("w")), drop = listOf("z"), order = listOf("w", "x", "y"))),
        )!!
        val t = next.turn("a")!!
        assertEquals(listOf("w", "x", "y"), t.items.map { it.key })
        assertEquals("Y", (t.items[2] as Item.Text).md)
        assertEquals(false, t.live)
        assertEquals(TurnOutcome.COMPLETED, t.outcome)
        assertEquals("p1", t.prompt.orNull?.text) // head without prompt keeps it
    }

    @Test
    fun `a whole new turn is appended, an older one the phone doesn't hold is ignored`() {
        val v = snapshot(turn("c", 3), turn("d", 4))
        val next = SessionReducer.patched(v, patch(2, TurnPatch.Full(turn("e", 5, text("k"))), TurnPatch.Full(turn("a", 1)), TurnPatch.Edit("b", set = listOf(text("q")))))!!
        assertEquals(listOf("c", "d", "e"), next.turns.map { it.id })
        val replaced = SessionReducer.patched(next, patch(3, TurnPatch.Full(turn("d", 4, text("new")))))!!
        assertEquals(listOf("new"), replaced.turn("d")!!.items.map { it.key })
    }

    @Test
    fun `removed always applies, pending and problem keep missing apart from null`() {
        val withPending = snapshot(turn("a", 1), turn("b", 2)).copy(
            pending = PendingRequest.Trust("tr", Answerable(AnswerableNow.YES, voice = true), "/x"),
            problem = "Not connected to herdr",
        )
        val same = SessionReducer.patched(withPending, patch(2, removed = listOf("b", "zz")))!!
        assertEquals(listOf("a"), same.turns.map { it.id })
        assertEquals("tr", same.pending?.id)
        assertEquals("Not connected to herdr", same.problem)
        val cleared = SessionReducer.patched(same, patch(3, pending = Opt.Null, problem = Opt.Null))!!
        assertNull(cleared.pending)
        assertNull(cleared.problem)
    }

    @Test
    fun `a page goes in front, without duplicates`() {
        val v = snapshot(turn("c", 3), turn("d", 4))
        val paged = SessionReducer.paged(v, HostMessage.SessionPage("r", "claude:s", listOf(turn("a", 1), turn("b", 2), turn("c", 3, text("dup"))), Earlier.Count(0)))
        assertEquals(listOf("a", "b", "c", "d"), paged.turns.map { it.id })
        assertEquals(emptyList<Item>(), paged.turn("c")!!.items)
        assertEquals(Earlier.Count(0), paged.earlier)
        assertEquals(false, paged.earlier.more)
    }
}
