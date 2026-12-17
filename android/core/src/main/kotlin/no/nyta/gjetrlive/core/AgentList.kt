// What a terminal is called and when it changed, for the shell's world and the notifications.
package no.nyta.gjetrlive.core

import java.time.OffsetDateTime

object AgentList {
    fun isoMs(iso: String?): Long? = iso?.let { runCatching { OffsetDateTime.parse(it).toInstant().toEpochMilli() }.getOrNull() }

    /** What to call a terminal: its name, else its title, else the folder's last part, else the address. */
    fun displayName(t: Term): String =
        t.name?.takeIf { it.isNotBlank() }
            ?: t.title?.takeIf { it.isNotBlank() }
            ?: t.cwd.trimEnd('/').substringAfterLast('/').takeIf { it.isNotBlank() }
            ?: t.addr
}
