// What the native view remembers across the middle's changes (spec 05, 6.2-6.3, U41, U53): the reader's fold choices
// per session key, the draft, the list's reading place and whether it followed the bottom, and which tab
// (The native view or Terminal) each agent shows. It lives in the app graph, above the native view ↔ Terminal and the drawers,
// so switching back and forth keeps all of it. A rotation of the conversation clears the old key's folds.
package no.nyta.gjetrlive.phone.session

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.snapshots.SnapshotStateMap
import kotlinx.coroutines.flow.MutableStateFlow
import no.nyta.gjetrlive.core.Focus

enum class AgentTab { SESSION, TERMINAL }

class SessionMemory {
    val markdown = MarkdownCache()
    private val folds = HashMap<String, SnapshotStateMap<String, Boolean>>()
    private val drafts = HashMap<String, String>()
    private val lists = HashMap<String, LazyListState>()
    private val following = HashMap<String, Boolean>()
    private val tabs = mutableStateMapOf<String, AgentTab>()

    /** The the native view pane's detail for `ui.focus` (top turn, request on screen, following), by address. */
    val focus = MutableStateFlow<Map<String, Focus>>(emptyMap())

    fun folds(sessionKey: String): SnapshotStateMap<String, Boolean> = folds.getOrPut(sessionKey) { mutableStateMapOf() }

    /** After a rotation: the old conversation's fold choices go (spec 05, 4.6). */
    fun forget(sessionKey: String) {
        folds.remove(sessionKey)
        lists.remove(sessionKey)
        following.remove(sessionKey)
    }

    fun draft(key: String): String = drafts[key].orEmpty()
    fun setDraft(key: String, text: String) {
        if (text.isEmpty()) drafts.remove(key) else drafts[key] = text
    }

    fun list(sessionKey: String): LazyListState = lists.getOrPut(sessionKey) { LazyListState() }
    fun following(sessionKey: String): Boolean = following[sessionKey] ?: true
    fun setFollowing(sessionKey: String, value: Boolean) {
        following[sessionKey] = value
    }

    /** The tab the reader picked for [addr], or null for the default (The native view when it is offered). */
    fun tab(addr: String): AgentTab? = tabs[addr]
    fun setTab(addr: String, tab: AgentTab) {
        tabs[addr] = tab
    }
}
