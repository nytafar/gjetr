// Which view of an agent the middle shows, the native view or Terminal, as the reader picked it per agent.
// It lives in the app graph, above the middle and the drawers, so switching back and forth keeps it.
package no.nyta.gjetrlive.phone

import androidx.compose.runtime.mutableStateMapOf

enum class AgentTab { SESSION, TERMINAL }

class AgentTabs {
    private val tabs = mutableStateMapOf<String, AgentTab>()

    /** The tab the reader picked for [addr], or null for the default (the native view when it is offered). */
    fun tab(addr: String): AgentTab? = tabs[addr]
    fun setTab(addr: String, tab: AgentTab) {
        tabs[addr] = tab
    }
}
