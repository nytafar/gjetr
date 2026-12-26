// Protocol 3 (design 11): the transport messages, the header the shell routes by, the alert set it opens,
// and v1's content for calls, lines and terminals. Everything else (the workspace, the sessions, the
// answers to the pages' requests) the shell passes on as bytes, by `sub` and `rid`, without parsing it.
//
//   0x00 control:        [0x00][flags u8][hlen u16 LE][header JSON][body]
//   0x01 terminal frame: [0x01][streamId u32 LE][kind u8][payload]
//   0x11..0x1f hc pipe:  [0x10 + n][bytes]
package no.nyta.gjetrlive.core

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull
import java.io.ByteArrayOutputStream

class WireException(message: String) : Exception(message)

sealed interface Transport3 {
    /** [header] is parsed (it is short and always read); [body] is bytes the shell opens only for what it owns. */
    class Control(val flags: Int, val header: JsonObject, val body: ByteArray) : Transport3 {
        val t: String get() = (header["t"] as JsonPrimitive).content
        val sub: Int? get() = (header["sub"] as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull
        val epoch: String? get() = (header["epoch"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
        val rev: Long? get() = (header["rev"] as? JsonPrimitive)?.takeIf { !it.isString }?.longOrNull
        val rid: String? get() = (header["rid"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
        val code: String? get() = (header["code"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
        val more: Boolean get() = flags and Wire3.FLAG_MORE != 0
    }

    class Term(val streamId: Long, val kind: Int, val payload: ByteArray) : Transport3

    class Pipe(val pipe: Int, val data: ByteArray) : Transport3
}

object Wire3 {
    /** A wire constant: it keeps the name from before the rename, as in packages/protocol (SUBPROTOCOL_3). */
    const val SUBPROTOCOL = "gjetr-live.3"
    const val T_CONTROL = 0x00
    const val T_TERM = 0x01
    const val T_PIPE_BASE = 0x10
    const val PIPE_MAX = 15
    const val FLAG_DEFLATE = 0x01
    const val FLAG_MORE = 0x02
    const val MAX_MESSAGE = 65_519
    const val MAX_HEADER = 1024
    const val MAX_BODY_PART = 60 * 1024

    fun decode(bytes: ByteArray): Transport3 {
        if (bytes.isEmpty()) throw WireException("an empty message")
        if (bytes.size > MAX_MESSAGE) throw WireException("a message of ${bytes.size} bytes")
        val type = bytes[0].toInt() and 0xff
        if (type == T_TERM) {
            if (bytes.size < 6) throw WireException("a terminal frame cut short")
            val id = (bytes[1].toLong() and 0xff) or ((bytes[2].toLong() and 0xff) shl 8) or ((bytes[3].toLong() and 0xff) shl 16) or ((bytes[4].toLong() and 0xff) shl 24)
            return Transport3.Term(id, bytes[5].toInt() and 0xff, bytes.copyOfRange(6, bytes.size))
        }
        if (type > T_PIPE_BASE && type <= T_PIPE_BASE + PIPE_MAX) {
            if (bytes.size == 1) throw WireException("a pipe message without data")
            return Transport3.Pipe(type - T_PIPE_BASE, bytes.copyOfRange(1, bytes.size))
        }
        if (type != T_CONTROL) throw WireException("an unknown message type $type")
        if (bytes.size < 4) throw WireException("a control message cut short")
        val hlen = (bytes[2].toInt() and 0xff) or ((bytes[3].toInt() and 0xff) shl 8)
        if (hlen > MAX_HEADER || 4 + hlen > bytes.size) throw WireException("a header longer than its message")
        val header = try {
            Protocol.json.parseToJsonElement(bytes.decodeToString(4, 4 + hlen, throwOnInvalidSequence = true)) as? JsonObject
        } catch (e: Exception) {
            null
        } ?: throw WireException("a header that is not a JSON object")
        val t = header["t"] as? JsonPrimitive
        if (t == null || !t.isString || t.content.isEmpty()) throw WireException("a control message without a name")
        return Transport3.Control(bytes[1].toInt() and 0xff, header, bytes.copyOfRange(4 + hlen, bytes.size))
    }

    fun control(header: JsonObject, body: ByteArray = ByteArray(0), flags: Int = 0): ByteArray {
        val head = header.toString().encodeToByteArray()
        if (head.size > MAX_HEADER || 4 + head.size + body.size > MAX_MESSAGE) throw WireException("a ${header["t"]} message too long")
        val out = ByteArray(4 + head.size + body.size)
        out[0] = T_CONTROL.toByte()
        out[1] = flags.toByte()
        out[2] = (head.size and 0xff).toByte()
        out[3] = (head.size shr 8).toByte()
        head.copyInto(out, 4)
        body.copyInto(out, 4 + head.size)
        return out
    }

    /** [control] for a body that may need parts: each part has the whole header and `part`, all but the last `more`. */
    fun controlParts(header: JsonObject, body: ByteArray, flags: Int = 0): List<ByteArray> {
        if (body.size <= MAX_BODY_PART) return listOf(control(header, body, flags))
        val out = ArrayList<ByteArray>()
        var at = 0
        var part = 0
        while (at < body.size) {
            val end = minOf(at + MAX_BODY_PART, body.size)
            val last = end == body.size
            val h = JsonObject(header + ("part" to JsonPrimitive(part)))
            out += control(h, body.copyOfRange(at, end), if (last) flags else flags or FLAG_MORE)
            at = end
            part++
        }
        return out
    }

    fun term(streamId: Long, kind: Int, payload: ByteArray): ByteArray {
        val out = ByteArray(6 + payload.size)
        out[0] = T_TERM.toByte()
        for (i in 0 until 4) out[1 + i] = ((streamId shr (8 * i)) and 0xff).toByte()
        out[5] = kind.toByte()
        payload.copyInto(out, 6)
        return out
    }
}

/** Puts parts back together; parts of different bodies may be interleaved. Not thread-safe. */
class Parts3(private val maxBody: Int = 48 * 1024 * 1024) {
    private class Open(var next: Int, val bytes: ByteArrayOutputStream)

    private val open = HashMap<String, Open>()

    /** The whole message once its last part is in; null while it waits for more. */
    fun add(m: Transport3.Control): Transport3.Control? {
        val part = (m.header["part"] as? JsonPrimitive)?.intOrNull
        if (part == null && !m.more) return m
        val header = JsonObject(m.header - "part")
        val key = header.toString()
        val n = part ?: 0
        if (n == 0) open[key] = Open(0, ByteArrayOutputStream())
        val o = open[key]
        if (o == null || o.next != n) {
            open.remove(key)
            throw WireException("part $n of ${m.t} out of order")
        }
        o.next++
        o.bytes.write(m.body)
        if (o.bytes.size() > maxBody) {
            open.remove(key)
            throw WireException("a ${m.t} body too long")
        }
        if (m.more) return null
        open.remove(key)
        return Transport3.Control(m.flags and Wire3.FLAG_MORE.inv(), header, o.bytes.toByteArray())
    }
}

/** One alert (design 11, section 6). Codes and facts; the device writes the words. Unknown kinds are kept and ignored. */
@Serializable
data class Alert3(
    val id: String,
    val kind: String,
    val at: String,
    val addr: String? = null,
    val machine: String? = null,
    val agent: String? = null,
    val name: String? = null,
    val where: String? = null,
    val lineId: String? = null,
    val parent: String? = null,
    val request: AlertRequest? = null,
    val actions: List<String> = emptyList(),
    val turnId: String? = null,
    val last: String? = null,
    val message: String? = null,
    val why: String? = null,
) {
    /** Whether the shell can act on it: a kind it knows, with what that kind needs. */
    val usable: Boolean get() = when (kind) {
        "permission" -> addr != null
        "question" -> addr != null && request != null
        "done", "error" -> addr != null
        "machine-down" -> machine != null
        else -> false
    }
}

@Serializable
data class AlertRequest(val id: String, val kind: String, val summary: String? = null, val decidable: Boolean = false)

@Serializable
data class AlertMachine(val name: String, val state: String)

@Serializable
data class AlertSummary(val needs: Int, val done: Int, val working: Int, val machines: List<AlertMachine> = emptyList())

/** What a terminal pays attention to, by the rule in `packages/herdr` (labels.md:20-27). */
@Serializable
enum class TermAttention {
    @SerialName("blocked") BLOCKED,
    @SerialName("done") DONE,
    @SerialName("working") WORKING,
    @SerialName("idle") IDLE,
}

/** The agents whose session has a view (`term.info`'s `session`). */
@Serializable
enum class SessionAgent {
    @SerialName("claude-code") CLAUDE_CODE,
    @SerialName("codex") CODEX,
}

/**
 * The native frame's facts about one terminal (`term.info`, design 11 section 8): the top bar's name and
 * place, its look, whether the session view is offered, the line, and the remote grid. Sent for each
 * terminal the client watches (`term.watch`), and again when one changes.
 */
@Serializable
data class TermInfo3(
    val addr: String,
    val live: Boolean,
    val name: String,
    val machine: String,
    val where: String? = null,
    val agent: String? = null,
    val attention: TermAttention,
    val cols: Int? = null,
    val rows: Int? = null,
    val isAgent: Boolean = false,
    val session: SessionAgent? = null,
    val sessionWhy: String? = null,
    val lineId: String? = null,
    val cwd: String? = null,
    val error: Boolean = false,
    /** It ended, and its line lives on in this terminal (a Codex's server terminal, then its TUI). */
    val movedTo: String? = null,
)

@Serializable
data class AlertsBody(val alerts: List<Alert3>, val summary: AlertSummary)

object Protocol3 {
    /** The canonical `sub` body for the alert set. */
    const val WHAT_ALERTS = """{"kind":"alerts"}"""

    /** The canonical `sub` body for the workspace (the shell pages follow it themselves). */
    const val WHAT_WORKSPACE = """{"kind":"workspace"}"""

    /** The canonical `sub` body for the session of the terminal at [addr]. */
    fun whatSession(addr: String): String = """{"kind":"session","addr":${JsonPrimitive(addr)}}"""

    fun body(m: Transport3.Control): JsonElement? = if (m.body.isEmpty()) null else Protocol.json.parseToJsonElement(m.body.decodeToString())

    fun termInfo(m: Transport3.Control): TermInfo3 = Protocol.json.decodeFromString(TermInfo3.serializer(), m.body.decodeToString())

    fun alerts(m: Transport3.Control): AlertsBody = Protocol.json.decodeFromString(AlertsBody.serializer(), m.body.decodeToString())

    /** A shell-opened message from the host as v1's (calls, lines, terminals, usage): `t` from the header, `v` put back. */
    fun hostV1(m: Transport3.Control): HostMessage? {
        val b = body(m) as? JsonObject ?: JsonObject(emptyMap())
        return Protocol.decodeHost(buildJsonObject {
            put("v", JsonPrimitive(PROTOCOL))
            put("t", JsonPrimitive(m.t))
            for ((k, v) in b) put(k, v)
        })
    }
}
