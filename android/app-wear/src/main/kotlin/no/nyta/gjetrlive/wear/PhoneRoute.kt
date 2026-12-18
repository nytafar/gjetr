package no.nyta.gjetrlive.wear

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.util.Log

/**
 * Sends the app's traffic through the phone (Wear OS's Bluetooth companion proxy) whenever the watch is
 * connected to it, also while the watch's own Wi-Fi is on and is the default network.
 *
 * The host listens on the tailnet, and the watch has no Tailscale: it reaches the host only through the
 * phone's Tailscale. With Wi-Fi as the default network (kept on for adb, or picked by the watch on its own)
 * the tailnet address is unreachable. Binding the process covers OkHttp's WebSocket and WebRTC's sockets
 * alike. Without the phone the process is unbound and uses the default network.
 */
class PhoneRoute(context: Context) {
    private val cm = context.getSystemService(ConnectivityManager::class.java)
    private var bound: Network? = null

    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            bound = network
            cm.bindProcessToNetwork(network)
            Log.i(TAG, "bound to the phone's proxy ($network)")
        }

        override fun onLost(network: Network) {
            if (bound != network) return
            bound = null
            cm.bindProcessToNetwork(null)
            Log.i(TAG, "phone's proxy lost; default network")
        }
    }

    fun start() {
        val request = NetworkRequest.Builder()
            .addTransportType(NetworkCapabilities.TRANSPORT_BLUETOOTH)
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .build()
        try {
            cm.requestNetwork(request, callback)
        } catch (e: SecurityException) {
            Log.w(TAG, "cannot request the phone's proxy", e)
        }
    }

    private companion object {
        const val TAG = "PhoneRoute"
    }
}
