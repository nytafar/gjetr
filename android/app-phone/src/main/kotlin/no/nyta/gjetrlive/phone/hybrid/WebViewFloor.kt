// The pages need a recent WebView (color-mix(), container queries, :has()): Chromium 111 or newer. Android 9 and 10
// can still carry a far older one, and then the pages come up blank or broken. This names the WebView that is in use
// and says plainly what to update, so a stale WebView is not taken for a fault in the app. On Android 9 the newest
// WebView there is (and Chrome, which provides it there) is 138.
package no.nyta.gjetrlive.phone.hybrid

import android.app.Activity
import android.app.AlertDialog
import android.util.Log
import android.webkit.WebView

object WebViewFloor {
    const val MIN_MAJOR = 111

    data class Found(val pkg: String, val version: String, val major: Int?)

    fun current(): Found? = runCatching {
        val info = WebView.getCurrentWebViewPackage() ?: return null
        val version = info.versionName.orEmpty()
        Found(info.packageName, version, version.substringBefore('.').toIntOrNull())
    }.getOrNull()

    /** Logs the WebView in use, and when it is older than the pages need, says so in a dialog. */
    fun check(activity: Activity) {
        val found = current()
        Log.i("WebViewFloor", "WebView ${found?.pkg} ${found?.version}")
        val major = found?.major ?: return
        if (major >= MIN_MAJOR) return
        AlertDialog.Builder(activity)
            .setTitle("WebView is too old")
            .setMessage(
                "This device's WebView (${found.pkg} ${found.version}) is older than the app needs " +
                    "(Chromium $MIN_MAJOR or newer), so pages may be blank or broken.\n\n" +
                    "Update \"Android System WebView\", or on Android 9 \"Google Chrome\", from the Play Store " +
                    "or as an APK, then open the app again.",
            )
            .setPositiveButton(android.R.string.ok, null)
            .show()
    }
}
