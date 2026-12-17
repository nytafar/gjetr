// The shell's store of protocol 3 subscriptions (design 11, section 4; #27's choice (b)). Per subscription
// it keeps the last `sub.snap` and the `sub.patch`es after it as the text that came, never parsed, and
// replays them to a page that comes (or comes back) before handing it what arrives. The pages open the
// bodies; the shell only routes by `sub`, `epoch` and `rev`.
//
// - One subscription per what (its canonical text): a second page on the same session shares it.
// - The last page gone: `unsub` after [RELEASE_MS]; a page back within it gets the store at once.
// - Past [MAX_PATCHES] patches, or patches longer than their snapshot, it asks for the whole again.
// - The link gone: the store stays, and the next hello names each subscription with its epoch and rev, so
//   the host answers only what changed meanwhile.
// - The pages' requests (`req`) go by rid; their answers (`rep`) come back to whoever asked.
package no.nyta.gjetrlive.core

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

class Subs3(private val scope: CoroutineScope) {
    companion object {
        const val RELEASE_MS = 30_000L
        const val MAX_PATCHES = 200
        /**
         * The most held at once: the host takes 8 sessions a link (MAX_SESSION_SUBS), and the alert set is one
         * more. Past it, subscriptions no page follows any more go first, the longest idle first.
         */
        const val MAX_HELD = 6
        /** Sub ids below this are the link's own (the workspace the shell still reads, step 1). */
        const val FIRST_SUB = 16
    }

    /** What a page gets: a subscription's message, its body as the text that came. */
    data class Message(val t: String, val epoch: String?, val rev: Long?, val code: String?, val body: String)

    fun interface Listener {
        fun onMessage(m: Message)
    }

    /** A page's request answered: `code` set when it failed (the body is then `{message}`). */
    data class Rep(val code: String?, val body: String)

    /** Sends a control message on the link up now; false when there is none. */
    fun interface Port {
        fun send(header: JsonObject, body: String?): Boolean
    }

    private class Entry(val what: String, val sub: Int) {
        var epoch: String? = null
        var rev: Long? = null
        var snap: Message? = null
        val patches = ArrayList<Message>()
        var patchChars = 0L
        /** The whole was asked for again: patches are dropped until its snapshot. */
        var asked = false
        var idleSince = 0L
        val listeners = LinkedHashSet<Listener>()
        var release: Job? = null
    }

    // One lock for the store and for handing messages on, so a page gets the replay and what follows it in
    // order. Listeners only post to their page; they must not block.
    private val lock = Any()
    private val byWhat = HashMap<String, Entry>()
    private val bySub = HashMap<Int, Entry>()
    private val pending = HashMap<String, CompletableDeferred<Rep>>()
    private var nextSub = FIRST_SUB
    /** The terminals watched (`term.watch`): their listeners and the last facts. */
    private class Watch {
        val listeners = LinkedHashSet<(TermInfo3) -> Unit>()
        var last: TermInfo3? = null
    }
    private val watches = HashMap<String, Watch>()
    private var nextRid = 0
    private var port: Port? = null

    /**
     * Follows [what] (the canonical text of a `sub` body, `whatText`) for [l]: what the store holds now goes
     * to it first. Returns the release; the subscription ends [RELEASE_MS] after its last listener goes.
     */
    fun subscribe(what: String, l: Listener): () -> Unit {
        synchronized(lock) {
            var e = byWhat[what]
            if (e == null) {
                val idle = byWhat.values.filter { it.listeners.isEmpty() }.sortedBy { it.idleSince }
                for (old in idle.take((byWhat.size + 1 - MAX_HELD).coerceAtLeast(0))) drop(old)
                e = Entry(what, nextSub++).also { byWhat[what] = it; bySub[it.sub] = it }
                sendSub(e)
            }
            e.release?.cancel()
            e.release = null
            e.listeners += l
            if (!e.asked) (listOfNotNull(e.snap) + e.patches).forEach(l::onMessage)
        }
        return { release(what, l) }
    }

    private fun release(what: String, l: Listener) {
        synchronized(lock) {
            val e = byWhat[what] ?: return
            if (!e.listeners.remove(l) || e.listeners.isNotEmpty()) return
            e.idleSince = ++idleCount
            e.release = scope.launch {
                delay(RELEASE_MS)
                synchronized(lock) {
                    if (e.listeners.isNotEmpty() || byWhat[what] !== e) return@launch
                    drop(e)
                }
            }
        }
    }

    private var idleCount = 0L

    /**
     * Follows the facts of the terminal at [addr] (`term.watch`): the last ones held go to [l] first. Returns
     * the release; the watch ends with its last listener. Watches are sent again on each new link.
     */
    fun watchTerm(addr: String, l: (TermInfo3) -> Unit): () -> Unit {
        synchronized(lock) {
            val w = watches.getOrPut(addr) { Watch().also { port?.send(watchHeader(), watchBody(addr, true)) } }
            w.listeners += l
            w.last?.let(l)
        }
        return {
            synchronized(lock) {
                val w = watches[addr]
                if (w != null && w.listeners.remove(l) && w.listeners.isEmpty()) {
                    watches.remove(addr)
                    port?.send(watchHeader(), watchBody(addr, false))
                }
            }
        }
    }

    private fun watchHeader() = JsonObject(mapOf("t" to JsonPrimitive("term.watch")))
    private fun watchBody(addr: String, on: Boolean) = JsonObject(mapOf("addr" to JsonPrimitive(addr), "on" to JsonPrimitive(on))).toString()

    /** Ends [e] here and on the host. Under [lock]. */
    private fun drop(e: Entry) {
        e.release?.cancel()
        byWhat.remove(e.what)
        bySub.remove(e.sub)
        port?.send(header("unsub", e.sub), null)
    }

    /** Another host (a new pairing): what was held belongs to the old one. Pages open now follow again on their next ready. */
    fun clear() = synchronized(lock) {
        byWhat.values.forEach { it.release?.cancel() }
        byWhat.clear()
        bySub.clear()
        watches.values.forEach { it.last = null }
    }

    /** The subscriptions held now, by what (for tests and the app's diagnostics). */
    val held: Set<String> get() = synchronized(lock) { byWhat.keys.toSet() }

    /** A page's request (a `req` body, v1's request without `v` and `reqId`). */
    suspend fun request(body: String, timeoutMs: Long = 20_000): Rep {
        val rid: String
        val answer = CompletableDeferred<Rep>()
        val sent = synchronized(lock) {
            rid = "s${++nextRid}"
            pending[rid] = answer
            port?.send(JsonObject(mapOf("t" to JsonPrimitive("req"), "rid" to JsonPrimitive(rid))), body) ?: false
        }
        if (!sent) {
            synchronized(lock) { pending.remove(rid) }
            return Rep("link-lost", """{"message":"The host is not connected."}""")
        }
        return try {
            withTimeout(timeoutMs) { answer.await() }
        } catch (_: kotlinx.coroutines.TimeoutCancellationException) {
            Rep("timeout", """{"message":"The host did not answer."}""")
        } finally {
            synchronized(lock) { pending.remove(rid) }
        }
    }

    // ---------- the link's side ----------

    /**
     * A link is up: [hello] sends its hello with the subscriptions held (each with the epoch and rev it
     * holds), and when it went, what is subscribed after it goes on [p]. Nothing comes between the two.
     */
    fun attach(p: Port, hello: (List<JsonObject>) -> Boolean): Boolean = synchronized(lock) {
        // What no page follows any more is not asked for again on a new link.
        byWhat.values.filter { it.listeners.isEmpty() }.forEach { it.release?.cancel(); byWhat.remove(it.what); bySub.remove(it.sub) }
        val held = byWhat.values.map { e ->
            val m = LinkedHashMap<String, kotlinx.serialization.json.JsonElement>()
            m["sub"] = JsonPrimitive(e.sub)
            m["what"] = Protocol.json.parseToJsonElement(e.what)
            if (!e.asked) {
                e.epoch?.let { m["epoch"] = JsonPrimitive(it) }
                e.rev?.let { m["rev"] = JsonPrimitive(it) }
            }
            JsonObject(m)
        }
        hello(held).also {
            if (!it) return@also
            port = p
            for (addr in watches.keys) p.send(watchHeader(), watchBody(addr, true))
        }
    }

    /** [p]'s link is gone: the store stays; requests in flight fail. A later link's port is left alone. */
    fun detach(p: Port) {
        val failed: List<CompletableDeferred<Rep>>
        synchronized(lock) {
            if (port !== p) return
            port = null
            failed = pending.values.toList()
            pending.clear()
        }
        failed.forEach { it.complete(Rep("link-lost", """{"message":"Lost the host."}""")) }
    }

    /**
     * True when the message was a subscription's of the store's (or a rep it waits for). [from]: the link's
     * port; what a link that already ended still delivers is dropped.
     */
    fun onControl(m: Transport3.Control, from: Port? = null): Boolean {
        if (from != null && synchronized(lock) { port !== from }) return true
        when (m.t) {
            "term.info" -> {
                val info = runCatching { Protocol3.termInfo(m) }.getOrNull() ?: return true
                synchronized(lock) {
                    val w = watches[info.addr] ?: return true
                    w.last = info
                    w.listeners.toList().forEach { it(info) }
                }
                return true
            }
            "rep" -> {
                val rid = m.rid ?: return false
                val answer = synchronized(lock) { pending.remove(rid) } ?: return false
                answer.complete(Rep(m.code, m.body.decodeToString()))
                return true
            }
            "sub.snap", "sub.patch", "sub.end" -> synchronized(lock) {
                val sub = m.sub ?: return false
                val e = bySub[sub] ?: return sub >= FIRST_SUB
                val msg = Message(m.t, m.epoch, m.rev, m.code, m.body.decodeToString())
                when (m.t) {
                    "sub.snap" -> {
                        e.asked = false
                        e.epoch = msg.epoch
                        e.rev = msg.rev
                        e.snap = msg
                        e.patches.clear()
                        e.patchChars = 0
                    }
                    "sub.patch" -> {
                        if (e.asked) return true
                        if (e.snap == null || msg.epoch != e.epoch || msg.rev != (e.rev ?: -1) + 1) {
                            // A gap: the store cannot follow; the whole again (the pages wait for it).
                            sendSub(e)
                            return true
                        }
                        e.rev = msg.rev
                        e.patches += msg
                        e.patchChars += msg.body.length
                    }
                    "sub.end" -> {
                        byWhat.remove(e.what)
                        bySub.remove(e.sub)
                    }
                }
                e.listeners.forEach { it.onMessage(msg) }
                // Patches that outweigh their snapshot: the whole again, so a page that comes later gets less.
                if (m.t == "sub.patch" && (e.patches.size > MAX_PATCHES || e.patchChars > e.snap!!.body.length)) sendSub(e)
                return true
            }
        }
        return false
    }

    /** Asks for [e]'s whole (`sub` without epoch and rev); patches wait for it. */
    private fun sendSub(e: Entry) {
        e.asked = true
        val h = mapOf("t" to JsonPrimitive("sub"), "sub" to JsonPrimitive(e.sub))
        port?.send(JsonObject(h), e.what)
    }

    private fun header(t: String, sub: Int) = JsonObject(mapOf("t" to JsonPrimitive(t), "sub" to JsonPrimitive(sub)))
}
