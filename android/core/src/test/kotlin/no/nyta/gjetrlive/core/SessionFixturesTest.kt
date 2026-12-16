package no.nyta.gjetrlive.core

import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File

/**
 * The host's session fixtures (design 05, 4.9 and 8), read the way the phone reads them: each case's
 * `open.json` snapshot, then its script, through SessionReducer; and the turns every conversation
 * fixture projects. Skipped when the fixtures dir has no `session/` (before the host contract lands
 * on this branch); point at a host checkout with `-Pgjetr.fixtures=<dir>`.
 */
class SessionFixturesTest {
    private val root = File(System.getProperty("gjetr.fixtures") ?: "../../fixtures")

    private fun cases(): List<File> {
        val dir = root.resolve("session")
        assumeTrue("no session fixtures in $root", dir.isDirectory)
        return dir.listFiles { f -> f.isDirectory }!!.sortedBy { it.name }.also { assertTrue(it.isNotEmpty()) }
    }

    /** `$reqId`, `$promptId`, `$text` stand for the request's values. */
    private fun fill(text: String) = text.replace("\$reqId", "r-1").replace("\$promptId", "p-1").replace("\$text", "hello")

    private fun host(element: JsonElement, where: String): HostMessage {
        val m = Protocol.decodeHost(Protocol.parse(fill(element.toString()))) ?: error("$where: unknown t")
        assertEquals("$where re-encodes", Protocol.parse(fill(element.toString())), Protocol.encodeHost(m))
        return m
    }

    private class Line(val on: String?, val msg: JsonObject)

    private fun script(case: File): List<Line> = case.resolve("script.jsonl").takeIf { it.exists() }?.readLines().orEmpty()
        .filter { it.isNotBlank() }
        .map { Protocol.parse(it).jsonObject }
        .map { Line(it["on"]?.jsonPrimitive?.content, it["msg"]!!.jsonObject) }

    /** Plays [lines] from [start] as the phone would: patches by rev, a snapshot replaces (rotation). */
    private fun play(case: String, start: SessionView, lines: List<Line>): SessionView {
        var view = start
        for ((i, line) in lines.withIndex()) {
            val where = "$case line ${i + 1}"
            when (val m = host(line.msg, where)) {
                is HostMessage.SessionPatch -> {
                    // A replaying host renumbers sessionKey after a rotation; the script keeps the original.
                    val p = if (m.sessionKey != view.sessionKey) m.copy(sessionKey = view.sessionKey) else m
                    view = SessionReducer.patched(view, p) ?: throw AssertionError("$where: rev ${m.rev} after ${view.rev}")
                }
                is HostMessage.SessionSnapshot -> {
                    if (m.replaces != null) assertEquals("$where: replaces", view.sessionKey, m.replaces)
                    view = SessionView.of(m)
                }
                is HostMessage.SessionPage -> view = SessionReducer.paged(view, m)
                else -> Unit // ack, session.answered, error: the request's answer, not view state
            }
        }
        return view
    }

    @Test
    fun `every session case opens and plays its script`() {
        for (case in cases()) {
            val open = Protocol.parse(case.resolve("open.json").readText())
            val snapshot = host(open, "${case.name}/open.json") as HostMessage.SessionSnapshot
            val start = SessionView.of(snapshot)
            val lines = script(case)
            play(case.name, start, lines.filter { it.on == null })
            for ((on, reactions) in lines.filter { it.on != null }.groupBy { it.on!! }) play("${case.name} on $on", start, reactions)
        }
    }

    @Test
    fun `the cases the phone relies on say what the README says`() {
        val byName = cases().associateBy { it.name }
        fun snap(name: String) = host(Protocol.parse(byName.getValue(name).resolve("open.json").readText()), name) as HostMessage.SessionSnapshot
        byName["codex-approval"]?.let {
            val p = snap("codex-approval").pending
            assertTrue("codex-approval pending", p is Opt.Some && p.value is PendingRequest.CodexCommand)
        }
        byName["codex-first-message"]?.let {
            val s = snap("codex-first-message")
            assertTrue(s.turns.isEmpty())
            assertEquals(Earlier.Count(0), s.earlier)
        }
        byName["long-500"]?.let {
            val s = snap("long-500")
            assertEquals(Earlier.Count(480), s.earlier)
            assertEquals(20, s.turns.size)
        }
    }

    // turns.json also holds the parser's own state (facts, raw, pending as the agent sent it); only turns is wire.
    @Test
    fun `every conversation fixture's turns decode and re-encode`() {
        val dir = root.resolve("conversation")
        assumeTrue("no conversation fixtures in $root", dir.isDirectory)
        val files = dir.walkTopDown().filter { it.name == "turns.json" }.sortedBy { it.path }.toList()
        assertTrue(files.isNotEmpty())
        val turns = ListSerializer(Turn.serializer())
        val failures = files.mapNotNull { f ->
            try {
                val obj = Protocol.parse(f.readText()).jsonObject
                val raw = obj["turns"]!!.jsonArray
                val decoded = Protocol.json.decodeFromJsonElement(turns, raw)
                val again = Protocol.json.encodeToJsonElement(turns, decoded)
                if (again != raw) "${f.parentFile.name}: re-encoded differently" else null
            } catch (e: Exception) {
                "${f.parentFile.parentFile.name}/${f.parentFile.name}: ${e.message?.lineSequence()?.firstOrNull()}"
            }
        }
        assertTrue(failures.joinToString("\n"), failures.isEmpty())
    }

    @Suppress("unused")
    private fun JsonArray.objects() = map { it.jsonObject }
}
