// The sessions' last state on disk (#35): what the shell's store holds for a session subscription (its last
// `sub.snap` and the patches after it, as the text that came, design 11 section 4) with its epoch and rev.
// A page that opens a session after a cold start is drawn from it before the network answers, and the
// `sub` names what it holds, so a host that has not moved on sends nothing.
//
// One file per subscription, named by a hash of its what. Capped by count and bytes, the oldest written
// first out; cleared with the store (another host, an unpairing). Only sessions: the workspace and the
// alert set are small and come with every link anyway.
package no.nyta.gjetrlive.core

import kotlinx.serialization.Serializable
import java.io.File
import java.security.MessageDigest

class SubsShelf(
    private val dir: File,
    private val maxCount: Int = MAX_COUNT,
    private val maxBytes: Long = MAX_BYTES,
    private val now: () -> Long = System::currentTimeMillis,
) {
    companion object {
        const val MAX_COUNT = 24
        const val MAX_BYTES = 8L * 1024 * 1024
        private const val SUFFIX = ".sub.json"

        /** Whether [what] (a `sub` body) is kept: sessions only. */
        fun keeps(what: String): Boolean = what.startsWith("""{"kind":"session"""")
    }

    @Serializable
    data class Held(val what: String, val epoch: String, val rev: Long, val messages: List<Stored>)

    @Serializable
    data class Stored(val t: String, val epoch: String? = null, val rev: Long? = null, val code: String? = null, val body: String)

    private val lock = Any()

    /** What is kept for [what], or null (none, or a file that does not read). */
    fun read(what: String): Held? = synchronized(lock) {
        val f = fileOf(what)
        if (!f.isFile) return null
        runCatching { Protocol.json.decodeFromString(Held.serializer(), f.readText()) }.getOrNull()?.takeIf { it.what == what }
            ?: run { f.delete(); null }
    }

    /** Keeps [held], then drops the oldest past the caps. */
    fun write(held: Held) = synchronized(lock) {
        if (!keeps(held.what)) return
        dir.mkdirs()
        val f = fileOf(held.what)
        val tmp = File(dir, f.name + ".tmp")
        runCatching {
            tmp.writeText(Protocol.json.encodeToString(Held.serializer(), held))
            if (!tmp.renameTo(f)) {
                f.delete()
                tmp.renameTo(f)
            }
            f.setLastModified(now())
        }.onFailure { tmp.delete() }
        trim()
    }

    fun forget(what: String) = synchronized(lock) { fileOf(what).delete() }

    /** Everything kept (another host, an unpairing). */
    fun clear() = synchronized(lock) {
        dir.listFiles()?.forEach { it.delete() }
    }

    /** What is kept now, newest first (for tests and diagnostics). */
    val count: Int get() = synchronized(lock) { files().size }

    private fun files(): List<File> = dir.listFiles { f -> f.name.endsWith(SUFFIX) }?.sortedByDescending { it.lastModified() }.orEmpty()

    private fun trim() {
        var bytes = 0L
        files().forEachIndexed { i, f ->
            bytes += f.length()
            if (i >= maxCount || bytes > maxBytes) f.delete()
        }
    }

    private fun fileOf(what: String): File {
        val hash = MessageDigest.getInstance("SHA-256").digest(what.toByteArray()).joinToString("") { "%02x".format(it) }.take(32)
        return File(dir, hash + SUFFIX)
    }
}
