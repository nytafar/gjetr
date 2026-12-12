// The Økt list as flat rows (spec 05, 6.3), and the words the rows say, kept out of Compose so they
// are tested on the JVM: one LazyColumn row per header, prompt, item, expanded call and turn foot,
// keyed by the host's stable keys. The phone groups nothing; it only decides what is folded.
package no.nyta.gjetrlive.phone.session

import no.nyta.gjetrlive.core.Earlier
import no.nyta.gjetrlive.core.GroupState
import no.nyta.gjetrlive.core.Item
import no.nyta.gjetrlive.core.SessionView
import no.nyta.gjetrlive.core.ToolCall
import no.nyta.gjetrlive.core.ToolKind
import no.nyta.gjetrlive.core.Turn
import no.nyta.gjetrlive.core.TurnOutcome
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

sealed interface SessionRow {
    val key: String
    val contentType: String

    data object Header : SessionRow {
        override val key = "header"
        override val contentType = "header"
    }

    data class LoadEarlier(val count: Int?) : SessionRow {
        override val key = "earlier"
        override val contentType = "earlier"
    }

    data class Prompt(val turn: Turn) : SessionRow {
        override val key = "${turn.id}/prompt"
        override val contentType = "prompt"
    }

    data class Entry(val turn: Turn, val item: Item, val open: Boolean) : SessionRow {
        override val key = foldKey(turn, item)
        override val contentType = "item:" + item::class.simpleName
    }

    data class Call(val turn: Turn, val group: Item.Tools, val call: ToolCall) : SessionRow {
        override val key = "${turn.id}/${group.key}/${call.id}"
        override val contentType = "call"
    }

    data class More(val turn: Turn, val group: Item.Tools, val more: Int) : SessionRow {
        override val key = "${turn.id}/${group.key}/more"
        override val contentType = "more"
    }

    data class Foot(val turn: Turn) : SessionRow {
        override val key = "${turn.id}/foot"
        override val contentType = "foot"
    }
}

fun foldKey(turn: Turn, item: Item) = "${turn.id}/${item.key}"

object SessionRows {
    /** Whether [item] is drawn at all (U34, U64: thinking with nothing in it draws nothing). */
    fun visible(item: Item): Boolean = when (item) {
        is Item.Thinking -> !item.md.orNull.isNullOrBlank()
        is Item.Text -> item.md.isNotBlank()
        else -> true
    }

    /**
     * Whether [item] is open when the reader hasn't chosen (U41, U46): a tool group that runs or waits is
     * open, a settled one folded; the newest to-do of the session is open; the rest is folded.
     */
    fun openByDefault(item: Item, newestTodo: Boolean): Boolean = when (item) {
        is Item.Tools -> item.state != GroupState.SETTLED
        is Item.Todo -> newestTodo
        is Item.Plan -> true
        else -> false
    }

    /** The rows for [view], with the reader's own fold choices in [folds] (fold key → open). */
    fun build(view: SessionView, folds: Map<String, Boolean>): List<SessionRow> {
        val rows = ArrayList<SessionRow>(view.turns.size * 4 + 2)
        rows += SessionRow.Header
        if (view.earlier.more) rows += SessionRow.LoadEarlier((view.earlier as? Earlier.Count)?.n)
        val newestTodo = view.turns.asReversed().firstNotNullOfOrNull { t -> t.items.lastOrNull { it is Item.Todo }?.let { foldKey(t, it) } }
        for (turn in view.turns) {
            if (turn.prompt.orNull != null) rows += SessionRow.Prompt(turn)
            for (item in turn.items) {
                if (!visible(item)) continue
                val key = foldKey(turn, item)
                val open = folds[key] ?: openByDefault(item, key == newestTodo)
                rows += SessionRow.Entry(turn, item, open)
                if (item is Item.Tools && open) {
                    item.calls.forEach { rows += SessionRow.Call(turn, item, it) }
                    item.more?.takeIf { it > 0 }?.let { rows += SessionRow.More(turn, item, it) }
                }
            }
            rows += SessionRow.Foot(turn)
        }
        return rows
    }

    /** The Markdown texts of [view] that the list parses: (item key, text). */
    fun markdown(view: SessionView): List<Pair<String, String>> = view.turns.flatMap { t ->
        t.items.mapNotNull { item ->
            val k = foldKey(t, item)
            when (item) {
                is Item.Text -> k to item.md
                is Item.Thinking -> item.md.orNull?.let { k to it }
                is Item.Plan -> k to item.md
                is Item.Compaction -> item.md.orNull?.let { k to it }
                else -> null
            }
        }
    }
}

/** Norwegian words for the list (spec 05: the phone makes the sentence from the host's counts). */
object Words {
    private fun n(count: Int, one: String, many: String) = if (count == 1) one else many

    /** «Leste 3 filer, kjørte 2 kommandoer» from a group's counts (U37), in a stable kind order. */
    fun groupSentence(counts: Map<ToolKind, Int>): String {
        val parts = ToolKind.entries.mapNotNull { kind ->
            val c = counts[kind]?.takeIf { it > 0 } ?: return@mapNotNull null
            when (kind) {
                ToolKind.READ -> "leste $c " + n(c, "fil", "filer")
                ToolKind.SEARCH -> "søkte $c " + n(c, "gang", "ganger")
                ToolKind.EDIT -> "endret $c " + n(c, "fil", "filer")
                ToolKind.WRITE -> "skrev $c " + n(c, "fil", "filer")
                ToolKind.COMMAND -> "kjørte $c " + n(c, "kommando", "kommandoer")
                ToolKind.WEB -> "$c " + n(c, "nettoppslag", "nettoppslag")
                ToolKind.AGENT -> "$c " + n(c, "underagent", "underagenter")
                ToolKind.TODO -> "oppdaterte to-do-lista"
                ToolKind.QUESTION -> "$c " + n(c, "spørsmål", "spørsmål")
                ToolKind.MCP -> "$c MCP-" + n(c, "kall", "kall")
                ToolKind.OTHER -> "$c " + n(c, "annet kall", "andre kall")
            }
        }
        if (parts.isEmpty()) return "Ingen kall"
        return parts.joinToString(", ").replaceFirstChar { it.uppercase() }
    }

    /** «· 2 feilet», which is never cut (U40); null when nothing failed. */
    fun failed(n: Int): String? = if (n > 0) "$n feilet" else null

    /** The group's state word (U40). */
    fun groupState(state: GroupState, durationMs: Long?): String = when (state) {
        GroupState.RUNNING -> "Jobber…"
        GroupState.WAITING -> "Venter på deg"
        GroupState.SETTLED -> durationMs?.let { "Jobbet " + duration(it) } ?: "Ferdig"
    }

    /** «1 m 18 s», «18 s», «2 t 5 m». */
    fun duration(ms: Long): String {
        val s = (ms.coerceAtLeast(0) + 500) / 1000
        val h = s / 3600
        val m = (s % 3600) / 60
        val sec = s % 60
        return when {
            h > 0 -> "$h t $m m"
            m > 0 -> "$m m $sec s"
            else -> "$sec s"
        }
    }

    private val clock = DateTimeFormatter.ofPattern("HH.mm", Locale.ROOT)

    /** An ISO time as «11.18» in [zone]; null when it doesn't parse. */
    fun clock(iso: String?, zone: ZoneId = ZoneId.systemDefault()): String? =
        iso?.let { runCatching { clock.format(OffsetDateTime.parse(it).atZoneSameInstant(zone)) }.getOrNull() }

    /** The turn foot (U30, U65): «Jobbet 1 m 18 s · 11.18 · ventet 18 s på deg · 1 bakgrunnsagent kjører». */
    fun foot(turn: Turn, zone: ZoneId = ZoneId.systemDefault()): String {
        val parts = mutableListOf<String>()
        when {
            turn.live -> parts += "Jobber…"
            turn.outcome == TurnOutcome.ABORTED -> parts += "Avbrutt"
            turn.outcome == TurnOutcome.FAILED -> parts += "Feilet"
        }
        if (!turn.live) turn.workedMs?.let { parts += "Jobbet " + duration(it) }
        clock(turn.endedAt ?: turn.startedAt, zone)?.let { parts += it }
        turn.waitedMs?.takeIf { it > 10_000 }?.let { parts += "ventet " + duration(it) + " på deg" }
        turn.backgroundRunning?.takeIf { it > 0 }?.let { parts += "$it " + n(it, "bakgrunnsagent kjører", "bakgrunnsagenter kjører") }
        return parts.joinToString(" · ")
    }

    /** «Opprettet/Endret/Slettet». */
    fun changeVerb(op: no.nyta.gjetrlive.core.ChangeOp): String = when (op) {
        no.nyta.gjetrlive.core.ChangeOp.CREATED -> "Opprettet"
        no.nyta.gjetrlive.core.ChangeOp.EDITED -> "Endret"
        no.nyta.gjetrlive.core.ChangeOp.DELETED -> "Slettet"
    }

    /** Tokens short: 950 → «950», 23 400 → «23k», 1 000 000 → «1M». */
    fun tokens(n: Long): String = when {
        n >= 1_000_000 -> trim(n / 1_000_000.0) + "M"
        n >= 1_000 -> (n / 1000).toString() + "k"
        else -> n.toString()
    }

    private fun trim(d: Double): String = if (d == Math.floor(d)) d.toLong().toString() else String.format(Locale.ROOT, "%.1f", d)

    /** The context reading (U80, U83): «23k / 1M · 2 %» with a window, else «23k». */
    fun context(used: Long, window: Long?): String {
        if (window == null || window <= 0) return tokens(used)
        val pct = (used * 100 / window).coerceIn(0, 999)
        return "${tokens(used)} / ${tokens(window)} · $pct %"
    }

    /** The first line of a text, for the table of contents and notifications. */
    fun firstLine(text: String, max: Int = 120): String {
        val line = text.lineSequence().map { it.trim() }.firstOrNull { it.isNotEmpty() }.orEmpty()
        return if (line.length > max) line.take(max - 1).trimEnd() + "…" else line
    }

    /** Markdown as plain text for «Kopier som tekst»: markers out, words in. */
    fun plain(md: String): String = md.lineSequence().joinToString("\n") { raw ->
        raw.replace(Regex("^\\s{0,3}#{1,6}\\s+"), "")
            .replace(Regex("^(\\s*)[-*+]\\s+\\[( |x|X)]\\s+"), "$1")
            .replace(Regex("^\\s{0,3}>\\s?"), "")
            .replace(Regex("!?\\[([^\\]]*)]\\(([^)]*)\\)"), "$1")
            .replace(Regex("(\\*\\*|__)(.+?)\\1"), "$2")
            .replace(Regex("(?<![*\\w])([*_])(?!\\s)(.+?)(?<!\\s)\\1(?![*\\w])"), "$2")
            .replace(Regex("~~(.+?)~~"), "$1")
            .replace(Regex("`([^`]+)`"), "$1")
    }.replace(Regex("(?m)^```.*$\\n?"), "")
}

/** Folding long text (Ovis O4, O5, O6): what to show, and whether «Vis alle» has anything to add. */
object Fold {
    const val PROMPT_LINES = 12
    const val PROMPT_CHARS = 900
    const val LONG_LINES = 30
    const val SHOWN_LINES = 20
    const val LONG_CHARS = 1000
    const val DIFF_LINES = 400

    data class Cut(val text: String, val hidden: Int, val total: Int)

    /** The head of a prompt or steer: 900 characters at most (the 12 lines are measured on screen). */
    fun prompt(text: String): Cut =
        if (text.length > PROMPT_CHARS) Cut(text.take(PROMPT_CHARS).trimEnd() + "…", text.length - PROMPT_CHARS, text.length)
        else Cut(text, 0, text.length)

    /** Output (a tail): over 30 lines shows the last 20, over 1000 characters the last 1000. */
    fun tail(text: String): Cut {
        val lines = text.trimEnd('\n').split('\n')
        if (lines.size > LONG_LINES) return Cut(lines.takeLast(SHOWN_LINES).joinToString("\n"), lines.size - SHOWN_LINES, lines.size)
        if (text.length > LONG_CHARS) return Cut("…" + text.takeLast(LONG_CHARS), 0, lines.size).let { it.copy(hidden = maxOf(1, it.hidden)) }
        return Cut(text.trimEnd('\n'), 0, lines.size)
    }

    /** Code (a head): over 30 lines shows the first 20. */
    fun head(text: String, long: Int = LONG_LINES, shown: Int = SHOWN_LINES): Cut {
        val lines = text.trimEnd('\n').split('\n')
        return if (lines.size > long) Cut(lines.take(shown).joinToString("\n"), lines.size - shown, lines.size)
        else Cut(text.trimEnd('\n'), 0, lines.size)
    }
}

/** A unified diff split per file, with +N −M (spec 05, 6.5). */
data class DiffFile(val name: String, val lines: List<String>, val added: Int, val removed: Int)

object Diffs {
    fun split(unified: String): List<DiffFile> {
        val lines = unified.trimEnd('\n').split('\n')
        var starts = lines.indices.filter { lines[it].startsWith("diff --git ") }
        if (starts.isEmpty()) starts = lines.indices.filter { lines[it].startsWith("--- ") && lines.getOrNull(it + 1)?.startsWith("+++ ") == true }
        if (starts.isEmpty()) return if (unified.isBlank()) emptyList() else listOf(file("", lines))
        val bounds = starts.mapIndexed { i, s -> (if (i == 0) 0 else s) until (starts.getOrNull(i + 1) ?: lines.size) }
        return bounds.map { r -> lines.subList(r.first, r.last + 1) }.map { chunk -> file(nameOf(chunk), chunk) }
    }

    private fun nameOf(chunk: List<String>): String {
        chunk.firstOrNull { it.startsWith("+++ ") }?.removePrefix("+++ ")?.trim()?.takeIf { it != "/dev/null" }?.let { return it.removePrefix("b/") }
        chunk.firstOrNull { it.startsWith("--- ") }?.removePrefix("--- ")?.trim()?.takeIf { it != "/dev/null" }?.let { return it.removePrefix("a/") }
        return chunk.firstOrNull { it.startsWith("diff --git ") }?.substringAfterLast(" b/", "").orEmpty()
    }

    private fun file(name: String, lines: List<String>) = DiffFile(
        name,
        lines,
        lines.count { it.startsWith("+") && !it.startsWith("+++") },
        lines.count { it.startsWith("-") && !it.startsWith("---") },
    )
}
