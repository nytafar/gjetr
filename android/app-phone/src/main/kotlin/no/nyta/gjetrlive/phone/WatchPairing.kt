package no.nyta.gjetrlive.phone

import android.content.Context
import com.google.android.gms.wearable.PutDataMapRequest
import com.google.android.gms.wearable.Wearable
import kotlinx.coroutines.tasks.await
import no.nyta.gjetrlive.core.Endpoint

/**
 * Pushes a watch's pairing over the Wearable Data Layer (same applicationId and signing key on both
 * apps). The watch gets its own endpoint (`gjetr-live pair --kind watch`), so the host sees it as its
 * own device; it then talks to the host directly. Path and key are shared with :app-wear.
 */
object WatchPairing {
    const val PATH = "/gjetr-live/pairing"
    const val KEY_ENDPOINT = "endpoint"

    /** Returns null on success, else why it failed. */
    suspend fun push(context: Context, endpoint: String): String? {
        val text = endpoint.trim()
        if (Endpoint.parseOrNull(text) == null) return "not an endpoint (ws://<ip>:<port>/v1#<token>)"
        return try {
            val request = PutDataMapRequest.create(PATH).apply {
                dataMap.putString(KEY_ENDPOINT, text)
                dataMap.putLong("at", System.currentTimeMillis())
            }.asPutDataRequest().setUrgent()
            Wearable.getDataClient(context).putDataItem(request).await()
            null
        } catch (e: Exception) {
            e.message ?: e.toString()
        }
    }
}
