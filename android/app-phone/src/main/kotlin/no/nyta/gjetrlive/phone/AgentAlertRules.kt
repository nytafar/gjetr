// When an agent's notification shows, changes or goes (spec 04, ch. 3 «Varsler»; spec 05, 4.8), pure so
// it is tested on the JVM. Only transitions into `blocked` and `done` notify; nothing notifies for the
// agent in the middle with the app in front. Leaving `blocked` takes the waiting notification away. The
// waiting notification gets Godkjenn/Avslå only when «Krev trykk for godkjenning» is on and the host
// says the request is decidable (a clear yes/no).
package no.nyta.gjetrlive.phone

import no.nyta.gjetrlive.core.Term
import no.nyta.gjetrlive.core.TermAttention

sealed interface AgentAlert {
    val addr: String

    /** Show (or replace) «Venter på deg» for [term]; [decide] adds Godkjenn/Avslå for [Term.request]. */
    data class Waiting(val term: Term, val decide: Boolean) : AgentAlert {
        override val addr get() = term.addr
    }

    /** Show «Ferdig» for [term]. */
    data class Done(val term: Term) : AgentAlert {
        override val addr get() = term.addr
    }

    /** Take [addr]'s waiting notification away. */
    data class Clear(override val addr: String) : AgentAlert
}

object AgentAlertRules {
    /**
     * What changed between [before] and [after] (agents only). [looking] is the terminal in the middle with
     * the app in front. A waiting notification is replaced when its request changes (new id, or decidable
     * now), so the buttons follow the host.
     */
    fun changes(before: List<Term>?, after: List<Term>, looking: String?, requireTap: Boolean): List<AgentAlert> {
        if (before == null) return emptyList() // the first workspace is the baseline, not news
        val old = before.associateBy { it.addr }
        val out = mutableListOf<AgentAlert>()
        for (t in after) {
            if (!t.isAgent) continue
            val prev = old[t.addr]
            val was = prev?.attention
            val muted = t.addr == looking
            when (t.attention) {
                TermAttention.BLOCKED -> {
                    val changedRequest = prev != null && was == TermAttention.BLOCKED &&
                        (prev.request?.id != t.request?.id || prev.request?.decidable != t.request?.decidable)
                    if ((was != TermAttention.BLOCKED || changedRequest) && !muted) {
                        out += AgentAlert.Waiting(t, decide = requireTap && t.request?.decidable == true)
                    }
                }
                TermAttention.DONE -> {
                    if (was == TermAttention.BLOCKED) out += AgentAlert.Clear(t.addr)
                    // A turn that ended, not «Merk som ulest» (idle → done).
                    if ((was == TermAttention.WORKING || was == TermAttention.BLOCKED) && !muted) out += AgentAlert.Done(t)
                }
                else -> if (was == TermAttention.BLOCKED) out += AgentAlert.Clear(t.addr)
            }
        }
        val now = after.mapTo(HashSet()) { it.addr }
        for (t in before) if (t.addr !in now && t.attention == TermAttention.BLOCKED) out += AgentAlert.Clear(t.addr)
        return out
    }

    /** Re-evaluates the open waiting notifications when «Krev trykk» flips: the buttons come or go. */
    fun onRequireTap(terms: List<Term>, looking: String?, requireTap: Boolean): List<AgentAlert> =
        terms.filter { it.isAgent && it.attention == TermAttention.BLOCKED && it.addr != looking && it.request?.decidable == true }
            .map { AgentAlert.Waiting(it, decide = requireTap) }
}
