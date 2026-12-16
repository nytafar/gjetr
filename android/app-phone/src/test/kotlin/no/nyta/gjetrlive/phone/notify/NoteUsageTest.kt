package no.nyta.gjetrlive.phone.notify

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import no.nyta.gjetrlive.core.LinkState
import no.nyta.gjetrlive.core.UsageAge
import no.nyta.gjetrlive.core.UsageLevel
import no.nyta.gjetrlive.core.UsageView
import no.nyta.gjetrlive.phone.UiPrefs
import no.nyta.gjetrlive.phone.UsageNoteMode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Usage in the permanent notification (design 10): the fixture's view is the gallery's picture at 13:02. */
class NoteUsageTest {
    private val bridge = File(System.getProperty("gjetr.bridgeFixtures") ?: "../../fixtures/bridge")
    val view: UsageView = Json { ignoreUnknownKeys = true }.decodeFromJsonElement(
        UsageView.serializer(),
        (Json.parseToJsonElement(File(bridge, "shell/app.world.usage.json").readText()) as JsonObject).getValue("usage"),
    )

    /** The same accounts with every window under 75 %. */
    private val calm = view.copy(accounts = view.accounts.map { a ->
        a.copy(level = UsageLevel.OK, windows = a.windows.map { w -> w.copy(percent = w.percent?.coerceAtMost(40), level = if (w.percent == null) UsageLevel.UNKNOWN else UsageLevel.OK) })
    })

    @Test
    fun `folded the accounts in use, tightest first and at most three, opened in the host order`() {
        val u = NoteUsageModel.of(view, UsageNoteMode.ALWAYS, linkUp = true)!!
        assertEquals(listOf("work" to 91, "private" to 71, "private" to 17), u.folded.map { it.label to it.tight!!.percent })
        assertEquals(listOf("claude", "claude", "codex"), u.folded.map { it.provider })
        assertEquals(listOf("private", "work", "private"), u.opened.map { it.label })
        assertTrue(u.opened.all { it.inUse })
        assertFalse(u.old)
        assertEquals("13:01", u.readAt)
    }

    @Test
    fun `off says nothing about usage, near only while a window of an account in use is at 75 % or more`() {
        assertNull(NoteUsageModel.of(view, UsageNoteMode.OFF, linkUp = true))
        assertNotNull(NoteUsageModel.of(view, UsageNoteMode.NEAR, linkUp = true))
        assertNull(NoteUsageModel.of(calm, UsageNoteMode.NEAR, linkUp = true))
        assertNotNull(NoteUsageModel.of(calm, UsageNoteMode.ALWAYS, linkUp = true))
    }

    @Test
    fun `nothing read, nothing shown`() {
        assertNull(NoteUsageModel.of(UsageView.EMPTY, UsageNoteMode.ALWAYS, linkUp = true))
    }

    @Test
    fun `no link or an old picture is drawn faint`() {
        assertTrue(NoteUsageModel.of(view, UsageNoteMode.ALWAYS, linkUp = false)!!.old)
        assertTrue(NoteUsageModel.of(view.copy(age = UsageAge.OLD), UsageNoteMode.ALWAYS, linkUp = true)!!.old)
    }

    @Test
    fun `the status carries it except on a call, and the choice defaults to always`() {
        fun status(link: LinkState = LinkState.UP, onCall: Boolean = false) =
            StatusModel.of(StatusInput(link, "desktop", null, true, onCall, true, null, now = 1_000, lastUp = 500, usage = view)) { "14:20" }
        assertEquals(UsageNoteMode.ALWAYS, UiPrefs().usageNote)
        assertEquals(3, status().usage!!.folded.size)
        assertTrue(status(link = LinkState.DOWN).usage!!.old)
        assertNull(status(onCall = true).usage)
        // Muted, the row is usage, so what waits is in the head.
        val busy = no.nyta.gjetrlive.core.WorkspaceView(1, emptyList(), emptyList(), emptyList())
        val muted = StatusModel.of(StatusInput(LinkState.UP, "desktop", busy, true, false, true, 5_000, now = 1_000, lastUp = 500, usage = view)) { "14:20" }
        assertEquals("Muted until 14:20", muted.header)
        assertNull(StatusModel.of(StatusInput(LinkState.UP, "desktop", null, true, false, true, null, now = 1_000, lastUp = 500)) { "" }.usage)
    }
}
