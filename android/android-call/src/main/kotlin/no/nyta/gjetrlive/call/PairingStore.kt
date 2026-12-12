package no.nyta.gjetrlive.call

import android.content.Context
import androidx.core.content.edit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import no.nyta.gjetrlive.core.Endpoint

/** A paired host: the endpoint string from `gjetr-live pair` (`ws://<ip>:<port>/v1#<token>`). */
data class Pairing(val endpoint: String) {
    val address: String get() = Endpoint.parse(endpoint).address
}

/**
 * Where the pairing lives: app-private SharedPreferences (excluded from backup by the apps'
 * manifests). One pairing per device; pairing again replaces it.
 */
class PairingStore private constructor(context: Context) {
    companion object {
        private const val FILE = "gjetr_pairing"
        private const val KEY_ENDPOINT = "endpoint"

        @Volatile private var instance: PairingStore? = null

        fun get(context: Context): PairingStore =
            instance ?: synchronized(this) { instance ?: PairingStore(context.applicationContext).also { instance = it } }
    }

    private val prefs = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)
    private val mutable = MutableStateFlow(read())
    val pairing: StateFlow<Pairing?> = mutable.asStateFlow()

    private fun read(): Pairing? = prefs.getString(KEY_ENDPOINT, null)
        ?.takeIf { Endpoint.parseOrNull(it) != null }
        ?.let(::Pairing)

    /** Saves [endpoint] if it parses. Returns false (and keeps the old pairing) if it doesn't. */
    fun save(endpoint: String): Boolean {
        val text = endpoint.trim()
        if (Endpoint.parseOrNull(text) == null) return false
        prefs.edit { putString(KEY_ENDPOINT, text) }
        mutable.value = Pairing(text)
        return true
    }

    fun clear() {
        prefs.edit { remove(KEY_ENDPOINT) }
        mutable.value = null
    }
}
