package no.nyta.gjetrlive.phone

import no.nyta.gjetrlive.core.Attention
import org.junit.Assert.assertEquals
import org.junit.Test

class AttentionTest {
    private val a = Attention("cos", "Chief of Staff has an answer", "d-1")
    private val b = Attention("echo", "Echo has an answer")

    @Test
    fun `only entries past the seen count are new`() {
        assertEquals(emptyList<Attention>(), newAttention(0, emptyList()))
        assertEquals(listOf(a), newAttention(0, listOf(a)))
        assertEquals(listOf(b), newAttention(1, listOf(a, b)))
        assertEquals(emptyList<Attention>(), newAttention(2, listOf(a, b)))
        assertEquals(emptyList<Attention>(), newAttention(3, listOf(a)))
    }
}
