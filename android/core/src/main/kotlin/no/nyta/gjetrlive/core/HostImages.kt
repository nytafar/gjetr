// A session's images as the pages ask for them (ADR-0018): an ordinary URL on the page's own origin,
// `/gjetr-image/<sessionKey>/<record>/<index>`, which the shell answers with bytes it fetches from the host
// (`session.readImage`) and keeps for a while. Pure Kotlin: the WebView side is in app-phone.
package no.nyta.gjetrlive.core

import java.io.ByteArrayOutputStream
import java.util.Base64
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred

/** One image of a session's transcript: the record that holds it and its place among the record's images. */
data class ImageRef(val sessionKey: String, val record: String, val index: Int) {
    companion object {
        const val PREFIX = "/gjetr-image/"

        /**
         * The image an encoded URL path names, or null for any other path or a malformed one. The path is
         * taken still encoded, so a `/` inside a key (sent as `%2F`) does not split it.
         */
        fun parse(encodedPath: String?): ImageRef? {
            if (encodedPath == null || !encodedPath.startsWith(PREFIX)) return null
            val parts = encodedPath.substring(PREFIX.length).split('/')
            if (parts.size != 3) return null
            val sessionKey = percentDecode(parts[0]) ?: return null
            val record = percentDecode(parts[1]) ?: return null
            val index = parts[2].takeIf { it.isNotEmpty() && it.length <= 6 && it.all(Char::isDigit) }?.toInt() ?: return null
            if (sessionKey.isEmpty() || sessionKey.length > 200 || record.isEmpty() || record.length > 200) return null
            return ImageRef(sessionKey, record, index)
        }

        /** `%XX` escapes as UTF-8; a `+` stays a `+` (a path is not a form). Null for a broken escape. */
        internal fun percentDecode(s: String): String? {
            if ('%' !in s) return s
            val out = ByteArrayOutputStream(s.length)
            var i = 0
            while (i < s.length) {
                val c = s[i]
                if (c == '%') {
                    if (i + 2 >= s.length) return null
                    val hi = Character.digit(s[i + 1], 16)
                    val lo = Character.digit(s[i + 2], 16)
                    if (hi < 0 || lo < 0) return null
                    out.write(hi * 16 + lo)
                    i += 3
                } else {
                    out.write(c.toString().toByteArray(Charsets.UTF_8))
                    i++
                }
            }
            return out.toByteArray().toString(Charsets.UTF_8)
        }
    }
}

/** An image's bytes and what they are. */
class HostImage(val mediaType: String, val bytes: ByteArray) {
    companion object {
        /**
         * The raster types a transcript holds (what Claude takes). Nothing else is served on the page's origin:
         * not SVG, which can carry script, and not whatever else a host might answer with.
         */
        val TYPES = setOf("image/png", "image/jpeg", "image/gif", "image/webp")

        /** The host's answer as bytes, or null for a type not in [TYPES] or data that is not base64. */
        fun of(mediaType: String, base64: String): HostImage? {
            val type = mediaType.lowercase().substringBefore(';').trim().let { if (it == "image/jpg") "image/jpeg" else it }
            if (type !in TYPES) return null
            val bytes = try {
                Base64.getDecoder().decode(base64)
            } catch (_: IllegalArgumentException) {
                return null
            }
            return if (bytes.isEmpty()) null else HostImage(type, bytes)
        }
    }
}

/** The images last served, least recently used out first, up to [maxBytes] in all. Thread-safe. */
class ImageCache(private val maxBytes: Long = 32L * 1024 * 1024) {
    private val map = LinkedHashMap<ImageRef, HostImage>(16, 0.75f, true)
    private var bytes = 0L

    @Synchronized
    fun get(ref: ImageRef): HostImage? = map[ref]

    @Synchronized
    fun put(ref: ImageRef, image: HostImage) {
        if (image.bytes.size > maxBytes) return
        map.remove(ref)?.let { bytes -= it.bytes.size }
        map[ref] = image
        bytes += image.bytes.size
        val it = map.entries.iterator()
        while (bytes > maxBytes && it.hasNext()) {
            val oldest = it.next()
            bytes -= oldest.value.bytes.size
            it.remove()
        }
    }

    @get:Synchronized
    val size: Int get() = map.size

    @get:Synchronized
    val totalBytes: Long get() = bytes
}

/**
 * The images a page asks for: from the cache, or fetched once however many ask at the same time. [fetch]
 * throws or answers null when the host cannot give the image; that is null here, and is not remembered, so
 * a later ask tries again.
 */
class HostImages(
    private val fetch: suspend (ImageRef) -> HostImage?,
    private val cache: ImageCache = ImageCache(),
) {
    private val inFlight = HashMap<ImageRef, CompletableDeferred<HostImage?>>()

    suspend fun get(ref: ImageRef): HostImage? {
        cache.get(ref)?.let { return it }
        val (waiting, mine) = synchronized(inFlight) {
            inFlight[ref]?.let { return@synchronized it to false }
            CompletableDeferred<HostImage?>().also { inFlight[ref] = it } to true
        }
        if (!mine) return waiting.await()
        var image: HostImage? = null
        try {
            image = try {
                fetch(ref)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            }
            image?.let { cache.put(ref, it) }
        } finally {
            synchronized(inFlight) { inFlight.remove(ref) }
            waiting.complete(image)
        }
        return image
    }
}
