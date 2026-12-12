package no.nyta.gjetrlive.phone

import no.nyta.gjetrlive.core.Attention

/** CallClient's attention list only grows; the entries past [seen] are new. */
fun newAttention(seen: Int, now: List<Attention>): List<Attention> =
    if (now.size <= seen) emptyList() else now.subList(seen, now.size).toList()
