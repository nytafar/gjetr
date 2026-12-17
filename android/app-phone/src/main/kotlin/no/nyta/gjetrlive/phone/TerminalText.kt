// What a terminal copy and a keyboard paste need beyond the renderer (pure, tested on the JVM).
//
// - Copy: a TUI such as Claude Code or Codex wraps its own text to the terminal's width with real line
//   breaks and the block's indent on each line. Copied as it stands, a paragraph comes out as broken,
//   indented lines. [unwrap] joins the lines that were only broken for the width and takes off the indent;
//   blank lines, list items and lines that ended well short of the width stay their own.
// - Paste: text a keyboard commits at once (its clipboard) goes to the program as typing, so each line
//   break is Enter and a pasted paragraph sends a prompt. [BracketedPaste] follows whether the program asked
//   for bracketed paste (DECSET 2004) so such text can go in its brackets, as a terminal's own paste does.
package no.nyta.gjetrlive.phone

object TerminalText {
    /** Within this many columns of the width, a line counts as filled (a TUI's margin and padding). */
    private const val SLACK = 6

    private val LIST_ITEM = Regex("""^(\s*)([-*+•●⎿]|\d+[.)])\s""")

    /** [text] as copied from a terminal [cols] wide, with the width's line breaks and indents taken out. */
    fun unwrap(text: String, cols: Int): String {
        if (cols <= SLACK * 2) return text
        val lines = text.replace("\r\n", "\n").split('\n').map { it.trimEnd() }
        if (lines.size < 2) return text.trim()
        val out = StringBuilder()
        var current: String? = null
        var currentWidth = 0
        for (line in lines) {
            val body = line.trimStart()
            val prev = current
            val joins = prev != null && body.isNotEmpty() && !LIST_ITEM.containsMatchIn(line) &&
                currentWidth + 1 + firstWord(body).length > cols - SLACK
            if (joins) {
                current = "$prev $body"
                currentWidth = line.length
                continue
            }
            if (prev != null) out.append(prev).append('\n')
            current = body
            currentWidth = line.length
        }
        current?.let { out.append(it) }
        return out.toString().trim('\n')
    }

    private fun firstWord(s: String): String = s.substringBefore(' ')

    /** Whether keyboard input [data] is a paste: more than one character with a line break in it. */
    fun looksPasted(data: ByteArray): Boolean = data.size > 1 && data.any { it == '\r'.code.toByte() || it == '\n'.code.toByte() }

    fun bracketed(data: ByteArray): ByteArray = PASTE_START + data + PASTE_END

    private val PASTE_START = "\u001b[200~".toByteArray()
    private val PASTE_END = "\u001b[201~".toByteArray()
}

/** Follows DECSET/DECRST 2004 in a terminal's output, also across chunk boundaries; RIS turns it off. */
class BracketedPaste {
    @Volatile var on = false
        private set
    private var tail = ""

    fun feed(bytes: ByteArray) {
        val text = tail + String(bytes, Charsets.ISO_8859_1)
        var at = 0
        while (true) {
            val i = text.indexOf('\u001b', at)
            if (i < 0) break
            when {
                text.startsWith(SET, i) -> { on = true; at = i + SET.length }
                text.startsWith(RESET, i) -> { on = false; at = i + RESET.length }
                text.startsWith(RIS, i) -> { on = false; at = i + RIS.length }
                else -> at = i + 1
            }
        }
        // Keep what could be the start of a sequence cut by the chunk.
        val esc = text.lastIndexOf('\u001b')
        tail = if (esc >= 0 && text.length - esc < SET.length) text.substring(esc) else ""
    }

    fun reset() {
        on = false
        tail = ""
    }

    private companion object {
        const val SET = "\u001b[?2004h"
        const val RESET = "\u001b[?2004l"
        const val RIS = "\u001bc"
    }
}
