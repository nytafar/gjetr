package no.nyta.gjetrlive.phone.frame

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import no.nyta.gjetrlive.phone.DrawerSide
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Kotlin port of the frame's layout policy, against fixtures/frame/layout.json (layout.test.ts reads the same file). */
class FrameLayoutTest {
    private val file = File(System.getProperty("gjetr.frameFixtures") ?: "../../fixtures/frame", "layout.json")
    private val root = Json.parseToJsonElement(file.readText()).jsonObject

    private fun JsonElement.obj() = jsonObject
    private fun JsonObject.int(k: String) = getValue(k).jsonPrimitive.int
    private fun JsonObject.str(k: String) = getValue(k).jsonPrimitive.content
    private fun side(wire: String) = FramePrefs.sideOf(wire)!!

    private fun prefs(o: JsonObject): FramePrefs {
        val dock = o.getValue("dock").obj()
        val width = o.getValue("width").obj()
        return FramePrefs(
            dockWorkspace = dock.getValue("workspace").jsonPrimitive.boolean,
            dockAgents = dock.getValue("agents").jsonPrimitive.boolean,
            widthWorkspace = width.int("workspace"),
            widthAgents = width.int("agents"),
            last = side(o.str("last")),
        )
    }

    /** The layout in the fixture's shape, so a case compares as one value and a miss shows all of it. */
    private fun json(l: FrameLayout): JsonObject = buildJsonObject {
        fun place(p: PanelPlace) = buildJsonObject {
            when (p) {
                is PanelPlace.Docked -> {
                    put("mode", "docked")
                    put("width", p.width)
                }
                is PanelPlace.Overlay -> {
                    put("mode", "overlay")
                    put("width", p.width)
                    put("why", p.why.wire)
                }
            }
        }
        put("workspace", place(l.workspace))
        put("agents", place(l.agents))
        put("middle", l.middle)
        put("canDock", l.canDock)
        put("settings", l.settings.wire)
    }

    @Test
    fun `every layout case in the fixture`() {
        val cases = root.getValue("cases") as JsonArray
        assertTrue(cases.size >= 9)
        for (c in cases.map { it.obj() }) {
            val name = c.str("name")
            val got = frameLayout(c.getValue("window").obj().int("width"), prefs(c.getValue("prefs").obj()))
            assertEquals(name, c.getValue("expect"), json(got))
            (c["call"] as? JsonObject)?.let { call ->
                assertEquals(name, call.str("chief"), callPlace(got, CallLine.CHIEF).wire)
                assertEquals(name, call.str("agent"), callPlace(got, CallLine.AGENT).wire)
            }
        }
    }

    @Test
    fun `every pin case in the fixture`() {
        val pins = root.getValue("pins") as JsonArray
        assertTrue(pins.isNotEmpty())
        for (c in pins.map { it.obj() }) {
            val name = c.str("name")
            val before = prefs(c.getValue("prefs").obj())
            val layout = frameLayout(c.getValue("window").obj().int("width"), before)
            val s = side(c.str("side"))
            val offer = c.getValue("offer")
            if (offer is JsonNull) assertNull(name, pinOffer(layout, s)) else assertEquals(name, (offer as JsonPrimitive).content, pinOffer(layout, s)?.wire)
            assertEquals(name, prefs(c.getValue("then").obj()), pin(before, layout, s))
        }
    }

    @Test
    fun `a dragged width snaps within reach and clamps`() {
        assertEquals(DragWidth(340, true), dragWidth(330f))
        assertEquals(DragWidth(310, false), dragWidth(310f))
        assertEquals(DragWidth(240, false), dragWidth(100f))
        assertEquals(DragWidth(480, false), dragWidth(900f))
    }

    @Test
    fun `a docked panel can be dragged as wide as leaves the middle its 320`() {
        val both = frameLayout(1000, FramePrefs())
        assertEquals(340, maxDockWidth(1000, both, DrawerSide.WORKSPACE))
        assertEquals(360, maxDockWidth(1000, both, DrawerSide.AGENTS))
        val alone = frameLayout(1000, FramePrefs(dockAgents = false))
        assertEquals(480, maxDockWidth(1000, alone, DrawerSide.WORKSPACE))
    }

    @Test
    fun `the picks read back as themselves, and a bad one does not land`() {
        val all = FramePrefs(dockWorkspace = false, dockAgents = true, widthWorkspace = 280, widthAgents = 420, last = DrawerSide.AGENTS)
        assertEquals(all, all.wires().entries.fold(FramePrefs()) { acc, (k, v) -> acc.with(k, v)!! })
        assertNull(FramePrefs().with("widthAgents", "900"))
        assertNull(FramePrefs().with("last", "middle"))
        assertNull(FramePrefs().with("dock", "true"))
    }
}
