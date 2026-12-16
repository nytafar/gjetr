// What a notification says about an answer sent from it, and the plain words it shows (spec 05, 4.3, 4.8).
package no.nyta.gjetrlive.phone.notify

import no.nyta.gjetrlive.core.AnswerOutcome
import no.nyta.gjetrlive.core.HostMessage
import no.nyta.gjetrlive.core.RequestException

/** What became of an answer, from the host's reply. */
sealed interface AnswerResult {
    /** It went to the agent; [what] says what in words ("Allow (accept)"), when the host said. */
    data class Sent(val what: String?) : AnswerResult
    /** Someone answered first, or the request is no longer the one waiting: already answered. */
    data object Gone : AnswerResult
    /** Not sent; [why] is the host's reason, when it gave one. */
    data class Failed(val why: String?) : AnswerResult

    companion object {
        /** `session.answered`: sent only when ok; `gone` is already answered; anything else failed. */
        fun of(m: HostMessage.SessionAnswered): AnswerResult = when {
            m.outcome == AnswerOutcome.GONE -> Gone
            m.ok -> Sent(m.sent)
            else -> Failed(m.error ?: m.outcome?.name?.lowercase())
        }

        /** An `error` reply: `request-gone` is already answered; the rest failed with the host's message. */
        fun of(e: RequestException): AnswerResult =
            if (e.code == "request-gone") Gone else Failed(e.message?.takeIf { it.isNotBlank() } ?: e.code)
    }
}

object Words {
    /** The first line of a text. */
    fun firstLine(text: String, max: Int = 120): String {
        val line = text.lineSequence().map { it.trim() }.firstOrNull { it.isNotEmpty() }.orEmpty()
        return if (line.length > max) line.take(max - 1).trimEnd() + "…" else line
    }

    /** Markdown as plain text: markers out, words in. */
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
