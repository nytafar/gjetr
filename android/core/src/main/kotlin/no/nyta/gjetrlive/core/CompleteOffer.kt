// Ported from agentic-wear, wear/src/main/java/io/github/sirbughunter/agenticwear/live/CompleteVoiceOffer.kt:6-25
// (https://github.com/Bughunter-Geek/agentic-wear, Apache-2.0). Changes: no "native offer" exception;
// the candidate check is a pure function so it can be tested here.
package no.nyta.gjetrlive.core

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeout

class NoCandidatesException : Exception("the offer has no ICE candidates")

/**
 * One gathered SDP, no trickle: the host relays exactly one offer, so the peer waits for ICE
 * gathering to finish and refuses an offer without any `a=candidate:` line.
 */
class CompleteOffer {
    private val gathering = CompletableDeferred<Unit>()

    /** ICE gathering reached COMPLETE. */
    fun gathered() { gathering.complete(Unit) }
    fun close() { gathering.cancel() }

    suspend fun await(read: () -> String, timeoutMs: Long = 5_000): String {
        withTimeout(timeoutMs) { gathering.await() }
        return read().also(::requireCandidates)
    }

    companion object {
        fun hasCandidates(sdp: String): Boolean = sdp.lineSequence().any { it.startsWith("a=candidate:") }

        fun requireCandidates(sdp: String) {
            if (!hasCandidates(sdp)) throw NoCandidatesException()
        }
    }
}
