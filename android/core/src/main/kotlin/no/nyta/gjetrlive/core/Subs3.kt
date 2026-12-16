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
        val listeners = LinkedHashSet<Listener>()
        var release: Job? = null
    }

    private val lock = Any()
    private val byWhat = HashMap<String, Entry>()
    private val bySub = HashMap<Int, Entry>()
    private val pending = HashMap<String, CompletableDeferred<Rep>>()
    private var nextSub = FIRST_SUB
    private var nextRid = 0
    private var port: Port? = null

    /**
     * Follows [what] (the canonical text of a `sub` body, `whatText`) for [l]: what the store holds now goes
     * to it first. Returns the release; the subscription ends [RELEASE_MS] after its last listener goes.
     */
    fun subscribe(what: String, l: Listener): () -> Unit {
        val replay: List<Message>
        val send: Entry?
        synchronized(lock) {
            var e = byWhat[what]
            if (e == null) {
                e = Entry(what, nextSub++).also { byWhat[what] = it; bySub[it.sub] = it }
                send = e
            } else send = null
            e.release?.cancel()
            e.release = null
            e.listeners += l
            replay = listOfNotNull(e.snap) + e.patches
        }
        if (send != null) sendSub(send, fresh = true)
        replay.forEach(l::onMessage)
        return { release(what, l) }
    }

    private fun release(what: String, l: Listener) {
        synchronized(lock) {
            val e = byWhat[what] ?: return
            if (!e.listeners.remove(l) || e.listeners.isNotEmpty()) return
            e.release = scope.launch {
                delay(RELEASE_MS)
                val drop = synchronized(lock) {
                    if (e.listeners.isNotEmpty() || byWhat[what] !== e) false
                    else { byWhat.remove(what); bySub.remove(e.sub); true }
                }
                if (drop) port?.send(header("unsub", e.sub), null)
            }
        }
    }

    /** A page's request (a `req` body, v1's request without `v` and `reqId`). */
    suspend fun request(body: String, timeoutMs: Long = 20_000): Rep {
        val rid: String
        val answer = CompletableDeferred<Rep>()
        synchronized(lock) {
            rid = "s${++nextRid}"
            pending[rid] = answer
        }
        val sent = port?.send(JsonObject(mapOf("t" to JsonPrimitive("req"), "rid" to JsonPrimitive(rid))), body) ?: false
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

    /** What hello names: every subscription, with the epoch and rev it holds. */
    fun held(): List<JsonObject> = synchronized(lock) {
        byWhat.values.map { e ->
            val m = LinkedHashMap<String, kotlinx.serialization.json.JsonElement>()
            m["sub"] = JsonPrimitive(e.sub)
            m["what"] = Protocol.json.parseToJsonElement(e.what)
            e.epoch?.let { m["epoch"] = JsonPrimitive(it) }
            e.rev?.let { m["rev"] = JsonPrimitive(it) }
            JsonObject(m)
        }
    }

    /** A link is up and its hello named [held]: what is subscribed later goes on it. */
    fun attach(p: Port) {
        synchronized(lock) { port = p }
    }

    /** The link is gone: the store stays; requests in flight fail. */
    fun detach() {
        val failed: List<CompletableDeferred<Rep>>
        synchronized(lock) {
            port = null
            failed = pending.values.toList()
            pending.clear()
        }
        failed.forEach { it.complete(Rep("link-lost", """{"message":"Lost the host."}""")) }
    }

    /** True when the message was a subscription's of the store's (or a rep it waits for). */
    fun onControl(m: Transport3.Control): Boolean {
        when (m.t) {
            "rep" -> {
                val rid = m.rid ?: return false
                val answer = synchronized(lock) { pending.remove(rid) } ?: return false
                answer.complete(Rep(m.code, m.body.decodeToString()))
                return true
            }
            "sub.snap", "sub.patch", "sub.end" -> {
                val sub = m.sub ?: return false
                val msg = Message(m.t, m.epoch, m.rev, m.code, m.body.decodeToString())
                var again: Entry? = null
                var to: List<Listener> = emptyList()
                synchronized(lock) {
                    val e = bySub[sub] ?: return sub >= FIRST_SUB
                    when (m.t) {
                        "sub.snap" -> {
                            e.epoch = msg.epoch
                            e.rev = msg.rev
                            e.snap = msg
                            e.patches.clear()
                            e.patchChars = 0
                        }
                        "sub.patch" -> {
                            if (e.snap == null || msg.epoch != e.epoch || msg.rev != (e.rev ?: -1) + 1) {
                                // A gap: the store cannot follow; the whole again (the pages wait for it).
                                again = e
                                e.epoch = null
                                e.rev = null
                                return@synchronized
                            }
                            e.rev = msg.rev
                            e.patches += msg
                            e.patchChars += msg.body.length
                            if (e.patches.size > MAX_PATCHES || e.patchChars > e.snap!!.body.length) again = e
                        }
                        "sub.end" -> {
                            byWhat.remove(e.what)
                            bySub.remove(e.sub)
                        }
                    }
                    to = e.listeners.toList()
                }
                if (again != null && m.t == "sub.patch" && again!!.epoch == null) {
                    sendSub(again!!, fresh = true)
                    return true
                }
                to.forEach { it.onMessage(msg) }
                again?.let { sendSub(it, fresh = true) }
                return true
            }
        }
        return false
    }

    private fun sendSub(e: Entry, fresh: Boolean) {
        val h = LinkedHashMap<String, kotlinx.serialization.json.JsonElement>()
        h["t"] = JsonPrimitive("sub")
        h["sub"] = JsonPrimitive(e.sub)
        if (!fresh) {
            e.epoch?.let { h["epoch"] = JsonPrimitive(it) }
            e.rev?.let { h["rev"] = JsonPrimitive(it) }
        }
        port?.send(JsonObject(h), e.what)
    }

    private fun header(t: String, sub: Int) = JsonObject(mapOf("t" to JsonPrimitive(t), "sub" to JsonPrimitive(sub)))
}
