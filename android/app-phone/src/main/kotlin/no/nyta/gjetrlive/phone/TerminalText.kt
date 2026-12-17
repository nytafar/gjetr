// What a terminal copy and a keyboard paste need beyond the renderer (pure, tested on the JVM).
//
// - Copy: a TUI such as Claude Code or Codex wraps its own text to the terminal's width with real line
//   breaks and the block's indent on each line. Copied as it stands, a paragraph comes out as broken,
//   indented lines. [unwrap] joins the lines that were only broken for the width and takes off the indent
//   they share; blank lines, list items, code's own indent and lines that ended short of the width stay.
// - Paste: text a keyboard commits at once (its clipboard) goes to the program as typing, so each line
//   break is Enter and a pasted paragraph sends a prompt. [BracketedPaste] follows whether the program asked
//   for bracketed paste (DECSET 2004) so such text can go in its brackets, as a terminal's own paste does.
package no.nyta.gjetrlive.phone

object TerminalText {
    /** Within this many columns of the width, a line counts as filled (a TUI's right margin). */
    private const val SLACK = 3

    private val LIST_ITEM = Regex("""^(\s*)([-*+•●⎿]|\d+[.)])\s+""")

    /**
     * [text] as copied from a terminal [cols] wide, with the width's line breaks taken out. A line break is the
     * width's only when the line before filled the width (the next word would not have fit) and the next line
     * starts where that paragraph's text does; every other break stays. The indent the lines share goes; a
     * line's own indent beyond it (code, a nested list) stays.
     */
    fun unwrap(text: String, cols: Int): String {
        if (cols <= SLACK * 4) return text
        val lines = text.replace("\r\n", "\n").split('\n').map { it.trimEnd() }
        if (lines.size < 2) return text.trim()
        // The first line is often cut by the selection, so its indent only counts when it has one.
        val shared = lines.withIndex()
            .filter { (i, l) -> l.isNotEmpty() && (i > 0 || indentOf(l) > 0) }
            .minOfOrNull { indentOf(it.value) } ?: 0
        val out = StringBuilder()
        var para: StringBuilder? = null
        var textAt = 0 // where the paragraph's text starts, in the copy's columns
        var lastLen = 0 // the last line's length as the terminal showed it
        for ((i, line) in lines.withIndex()) {
            val body = line.trimStart()
            val indent = indentOf(line)
            val p = para
            val filled = lastLen <= cols && lastLen + 1 + body.substringBefore(' ').length > cols - SLACK
            val joins = p != null && p.isNotEmpty() && body.isNotEmpty() && filled &&
                !LIST_ITEM.containsMatchIn(line) && (indent == textAt || (i == 1 && textAt == 0 && indent == shared))
            if (joins) {
                p!!.append(' ').append(body)
                textAt = indent
            } else {
                if (p != null) out.append(p).append('\n')
                para = StringBuilder(if (body.isEmpty()) "" else line.drop(minOf(shared, indent)))
                val marker = LIST_ITEM.find(line)
                textAt = marker?.range?.last?.plus(1) ?: indent
            }
            lastLen = line.length
        }
        para?.let { out.append(it) }
        return out.toString().trim('\n')
    }

    private fun indentOf(s: String): Int = s.length - s.trimStart().length

    /**
     * Whether keyboard input [data] is a paste: text with a line break and something besides, and no escape
     * (a key's sequence such as Alt+Enter, or a paste Ghostty already put in brackets).
     */
    fun looksPasted(data: ByteArray): Boolean =
        data.none { it == ESC } &&
            data.any { it == CR || it == LF } &&
            data.any { it != CR && it != LF }

    fun bracketed(data: ByteArray): ByteArray = PASTE_START + data + PASTE_END

    private const val ESC: Byte = 0x1b
    private const val CR: Byte = 0x0d
    private const val LF: Byte = 0x0a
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
