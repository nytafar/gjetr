package no.nyta.gjetrlive.phone.hybrid

import android.util.Base64
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import okhttp3.Headers
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * The session page's speech services (design 12): the page's `VoiceHttp` request, made from the phone. It goes
 * straight to the service as a fetch would, without CORS, which some services (a Modal app, a tailnet server)
 * do not answer. The page holds the keys; this only carries the request. https only.
 */
object PageHttp {
    /** A reply bigger than this (a long reading's audio) is refused rather than held. */
    private const val MAX_BYTES = 24L * 1024 * 1024

    private val client: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(120, TimeUnit.SECONDS)
            .callTimeout(180, TimeUnit.SECONDS)
            // A key header must not follow a redirect from https to plain http.
            .followSslRedirects(false)
            .build()
    }

    class Refused(message: String) : Exception(message)

    /** The request as the page sends it: `url`, `method`, `headers`, `body` (base64), `contentType`, `binary`. */
    data class Call(val url: String, val method: String, val headers: Map<String, String>, val body: ByteArray?, val contentType: String?, val binary: Boolean)

    fun parse(o: JsonObject): Call {
        val url = (o["url"] as? JsonPrimitive)?.contentOrNull ?: throw Refused("A request without a url.")
        val parsed = url.toHttpUrlOrNull() ?: throw Refused("Not an address: $url")
        if (parsed.scheme != "https") throw Refused("Only https: $url")
        val method = (o["method"] as? JsonPrimitive)?.contentOrNull ?: "GET"
        if (method != "GET" && method != "POST") throw Refused("Only GET and POST.")
        val headers = runCatching { o["headers"]?.jsonObject }.getOrNull()?.mapNotNull { (k, v) -> (v as? JsonPrimitive)?.contentOrNull?.let { k to it } }?.toMap() ?: emptyMap()
        val body = (o["body"] as? JsonPrimitive)?.contentOrNull?.let { Base64.decode(it, Base64.NO_WRAP) }
        return Call(url, method, headers, body, (o["contentType"] as? JsonPrimitive)?.contentOrNull, (o["binary"] as? JsonPrimitive)?.booleanOrNull == true)
    }

    /** Makes the call; the answer as the page's `VoiceHttpResponse`: `status`, `text`, and `bytes` (base64) for audio. */
    suspend fun call(c: Call): JsonObject = withContext(Dispatchers.IO) {
        val type = (c.contentType ?: c.headers.entries.firstOrNull { it.key.equals("content-type", true) }?.value)?.toMediaTypeOrNull()
        val request = Request.Builder()
            .url(c.url)
            .headers(Headers.Builder().apply { c.headers.forEach { (k, v) -> if (!k.equals("content-type", true)) add(k, v) } }.build())
            .method(c.method, if (c.method == "POST") (c.body ?: ByteArray(0)).toRequestBody(type) else null)
            .build()
        client.newCall(request).execute().use { r ->
            val length = r.body?.contentLength() ?: -1
            if (length > MAX_BYTES) throw IOException("The answer is too big: $length bytes.")
            val bytes = r.body?.bytes() ?: ByteArray(0)
            if (bytes.size > MAX_BYTES) throw IOException("The answer is too big: ${bytes.size} bytes.")
            buildJsonObject {
                put("status", r.code)
                if (c.binary && r.isSuccessful) {
                    put("text", "")
                    put("bytes", Base64.encodeToString(bytes, Base64.NO_WRAP))
                } else put("text", bytes.toString(Charsets.UTF_8))
            }
        }
    }
}
