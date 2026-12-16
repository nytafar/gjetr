package no.nyta.gjetrlive.phone.notify

import no.nyta.gjetrlive.core.AnswerOutcome
import no.nyta.gjetrlive.core.HostMessage
import no.nyta.gjetrlive.core.RequestException
import org.junit.Assert.assertEquals
import org.junit.Test

class AnswerResultTest {
    @Test
    fun `an answer is "Sent" only when the host sent it`() {
        val answered = { ok: Boolean, outcome: AnswerOutcome?, error: String? -> HostMessage.SessionAnswered("r", ok, sent = "Allow (accept)".takeIf { ok }, outcome = outcome, error = error) }
        assertEquals(AnswerResult.Sent("Allow (accept)"), AnswerResult.of(answered(true, AnswerOutcome.SENT, null)))
        assertEquals(AnswerResult.Gone, AnswerResult.of(answered(false, AnswerOutcome.GONE, "Allerede besvart")))
        assertEquals(AnswerResult.Failed("Lenka falt"), AnswerResult.of(answered(false, AnswerOutcome.UNCERTAIN, "Lenka falt")))
        assertEquals(AnswerResult.Failed("refused"), AnswerResult.of(answered(false, AnswerOutcome.REFUSED, null)))
        assertEquals(AnswerResult.Gone, AnswerResult.of(RequestException("request-gone", "Allerede besvart")))
        assertEquals(AnswerResult.Failed("The link to Codex is down"), AnswerResult.of(RequestException("unavailable", "The link to Codex is down")))
        assertEquals(AnswerResult.Failed("tap-required"), AnswerResult.of(RequestException("tap-required", "")))
    }

    @Test
    fun `words`() {
        assertEquals("Tittel", Words.firstLine("\n  Tittel  \nresten"))
        assertEquals("Heading\nbold and code and link", Words.plain("## Heading\n**bold** and `code` and [link](https://example.com)"))
    }
}
