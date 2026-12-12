// Binary frames on the host link (spec 04, 4.4): `[streamId u32 LE][kind u8][payload]`, one per WebSocket
// message, so no length field. The kinds are hc's (herdr-core schema/README.md, "Framed mode"); CLOSE (2)
// and FACTS (5) don't travel here: closing is `term.detach` / `term.closed` in JSON.
package no.nyta.gjetrlive.core

object TermFrames {
    const val DATA = 0
    const val CREDIT = 1
    const val RESIZE = 3
    const val FOCUS = 4
    const val AUTOMATIC_INPUT = 6

    const val HEADER = 5

    /** One frame as read off the link. [payload] is a copy. */
    class Frame(val streamId: Long, val kind: Int, val payload: ByteArray)

    fun encode(streamId: Long, kind: Int, payload: ByteArray = ByteArray(0)): ByteArray {
        requireStreamId(streamId)
        val out = ByteArray(HEADER + payload.size)
        putU32(out, 0, streamId)
        out[4] = kind.toByte()
        payload.copyInto(out, HEADER)
        return out
    }

    /** Null when the frame is shorter than its header. */
    fun decode(bytes: ByteArray): Frame? {
        if (bytes.size < HEADER) return null
        return Frame(u32(bytes, 0), bytes[4].toInt() and 0xFF, bytes.copyOfRange(HEADER, bytes.size))
    }

    fun credit(streamId: Long, bytes: Long): ByteArray =
        encode(streamId, CREDIT, ByteArray(4).also { putU32(it, 0, bytes.coerceIn(0, MAX_U32)) })

    fun resize(streamId: Long, cols: Int, rows: Int): ByteArray {
        require(cols in 1..MAX_U16 && rows in 1..MAX_U16) { "cols and rows must be 1..$MAX_U16" }
        val p = ByteArray(4)
        p[0] = cols.toByte(); p[1] = (cols ushr 8).toByte()
        p[2] = rows.toByte(); p[3] = (rows ushr 8).toByte()
        return encode(streamId, RESIZE, p)
    }

    fun focus(streamId: Long, focused: Boolean): ByteArray = encode(streamId, FOCUS, byteArrayOf(if (focused) 1 else 0))

    /** cols to rows of a RESIZE payload; null when it is not four bytes. */
    fun readResize(payload: ByteArray): Pair<Int, Int>? {
        if (payload.size != 4) return null
        val cols = (payload[0].toInt() and 0xFF) or ((payload[1].toInt() and 0xFF) shl 8)
        val rows = (payload[2].toInt() and 0xFF) or ((payload[3].toInt() and 0xFF) shl 8)
        return cols to rows
    }

    /** The u32 of a CREDIT payload; null when it is not four bytes. */
    fun readCredit(payload: ByteArray): Long? = if (payload.size == 4) u32(payload, 0) else null

    private fun putU32(out: ByteArray, at: Int, v: Long) {
        out[at] = v.toByte()
        out[at + 1] = (v ushr 8).toByte()
        out[at + 2] = (v ushr 16).toByte()
        out[at + 3] = (v ushr 24).toByte()
    }

    private fun u32(b: ByteArray, at: Int): Long =
        (b[at].toLong() and 0xFF) or ((b[at + 1].toLong() and 0xFF) shl 8) or
            ((b[at + 2].toLong() and 0xFF) shl 16) or ((b[at + 3].toLong() and 0xFF) shl 24)
}
