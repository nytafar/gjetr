// Parsed Markdown per (session, item key, hash of the text) (spec 05, 6.5): parsing runs on
// Dispatchers.Default, never on the main thread, and the cache is filled for a whole snapshot before it
// is drawn, so the first composition has its tree. At most 300 entries, least recently used out first.
package no.nyta.gjetrlive.phone.session

import com.mikepenz.markdown.model.State
import com.mikepenz.markdown.model.parseMarkdown
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext

class MarkdownCache(private val capacity: Int = 300, private val parse: (String) -> State = { parseMarkdown(it) }) {
    data class Key(val session: String, val key: String, val hash: Int, val length: Int)

    private val map = object : LinkedHashMap<Key, State>(64, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<Key, State>?): Boolean = size > capacity
    }

    /** Bumped whenever something new is parsed, so composables waiting for a tree recompose. */
    private val mutableVersion = MutableStateFlow(0)
    val version: StateFlow<Int> = mutableVersion.asStateFlow()

    /** How many parses ran; the test checks none of them ran on the main thread. */
    @Volatile var parses = 0
        private set

    fun key(session: String, key: String, md: String) = Key(session, key, md.hashCode(), md.length)

    /** The parsed tree if it is ready; null otherwise (draw plain text for one frame). */
    fun get(k: Key): State? = synchronized(map) { map[k] }

    /** Parses what is missing, off the main thread. */
    suspend fun fill(session: String, entries: List<Pair<String, String>>) {
        val missing = entries.map { (key, md) -> key(session, key, md) to md }.filter { (k, _) -> get(k) == null }
        if (missing.isEmpty()) return
        withContext(Dispatchers.Default) {
            for ((k, md) in missing) {
                val state = parse(md)
                parses++
                synchronized(map) { map[k] = state }
            }
        }
        mutableVersion.value++
    }
}
