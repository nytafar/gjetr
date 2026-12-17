// The microphone for the bundled pages (design 12): a page that records (dictation) asks the WebView, the
// WebView asks here. Only the app's own pages get it, and only the microphone; Android's permission is asked
// for the first time a page needs it, from the activity that is showing it.
package no.nyta.gjetrlive.phone.hybrid

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import androidx.core.content.ContextCompat

object PageMicrophone {
    /** Asks Android for the microphone and answers once; set by the activity while it is created. */
    @Volatile var asker: ((granted: (Boolean) -> Unit) -> Unit)? = null

    /** Whether a call has the microphone now: then a page gets none (design 12, the mic and a call do not mix). */
    @Volatile var inCall: () -> Boolean = { false }

    /** What the page may have of [resources] from [origin]: the microphone from the app's own pages, nothing else. */
    fun allowed(origin: String, resources: Array<String>): Array<String> =
        if (HybridPages.isOwn(origin)) resources.filter { it == PermissionRequest.RESOURCE_AUDIO_CAPTURE }.toTypedArray() else emptyArray()

    fun client(context: Context): WebChromeClient = object : WebChromeClient() {
        override fun onPermissionRequest(request: PermissionRequest) {
            val wanted = allowed(request.origin.toString(), request.resources)
            if (wanted.isEmpty() || inCall()) return request.deny()
            if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                return request.grant(wanted)
            }
            val ask = asker ?: return request.deny()
            ask { ok -> if (ok) request.grant(wanted) else request.deny() }
        }
    }
}
