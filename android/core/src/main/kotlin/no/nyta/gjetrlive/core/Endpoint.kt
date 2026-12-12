// An endpoint is one string, `ws://100.x.y.z:7421/v1#<token>` (token URL-encoded in the fragment).
// Mirrors packages/transport/src/endpoint.ts.
package no.nyta.gjetrlive.core

import java.io.ByteArrayOutputStream

data class Endpoint(val scheme: String, val url: String, val token: String) {
    /** `host:port` for display. */
    val address: String get() = url.substringAfter("://").substringBefore('/')

    companion object {
        private val schemeRe = Regex("^([a-zA-Z][a-zA-Z0-9+.-]*)://")

        fun parse(endpoint: String): Endpoint {
            val text = endpoint.trim()
            val hash = text.indexOf('#')
            require(hash >= 0) { "endpoint has no token (#...)" }
            val url = text.substring(0, hash)
            val token = decodeComponent(text.substring(hash + 1))
            val m = schemeRe.find(url)
            require(m != null && token.isNotEmpty()) { "bad endpoint $url" }
            return Endpoint(m.groupValues[1].lowercase(), url, token)
        }

        fun parseOrNull(endpoint: String): Endpoint? = try { parse(endpoint) } catch (_: IllegalArgumentException) { null }

        /** Like JS decodeURIComponent: `%XX` sequences as UTF-8; `+` stays `+`. */
        fun decodeComponent(s: String): String {
            if ('%' !in s) return s
            val out = ByteArrayOutputStream()
            var i = 0
            while (i < s.length) {
                if (s[i] == '%') {
                    require(i + 3 <= s.length) { "bad % escape" }
                    out.write(s.substring(i + 1, i + 3).toInt(16)) // NumberFormatException is an IllegalArgumentException
                    i += 3
                } else {
                    val end = s.offsetByCodePoints(i, 1)
                    out.write(s.substring(i, end).toByteArray(Charsets.UTF_8))
                    i = end
                }
            }
            return out.toString(Charsets.UTF_8.name())
        }
    }
}
