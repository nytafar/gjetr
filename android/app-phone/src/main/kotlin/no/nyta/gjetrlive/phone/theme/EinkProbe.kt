// The Android side of EinkDevice: gathers the Build values and answers its runtime probes, once per process
// (the answer does not change while the app runs, and the theme asks for it on every resolve).
package no.nyta.gjetrlive.phone.theme

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log

object EinkProbe {
    @Volatile
    private var cached: EinkVerdict? = null

    /** Whether this device is e-ink, and why (EinkDevice.detect); worked out on the first call. */
    fun verdict(context: Context): EinkVerdict = cached ?: synchronized(this) {
        cached ?: detect(context.applicationContext).also { cached = it }
    }

    private fun detect(context: Context): EinkVerdict {
        val facts = DeviceFacts(Build.MANUFACTURER, Build.BRAND, Build.MODEL, Build.DEVICE, Build.PRODUCT, Build.HARDWARE)
        val verdict = runCatching { EinkDevice.detect(facts, probes(context)) }.getOrDefault(EinkVerdict.NONE)
        // The line a user can send when their e-ink device is not recognised (or a phone is taken for one).
        Log.i(TAG, "e-ink ${verdict.eink} (${verdict.reason}); $facts")
        return verdict
    }

    private fun probes(context: Context) = EinkProbes(
        // The boot class loader, without initialising the class: a lookup only, which the hidden-API rules allow.
        classExists = { name -> runCatching { Class.forName(name, false, null) }.isSuccess },
        serviceExists = { name -> runCatching { context.getSystemService(name) != null }.getOrDefault(false) },
        packageInstalled = { name -> runCatching { packageInfo(context.packageManager, name) }.isSuccess },
    )

    private fun packageInfo(pm: PackageManager, name: String) =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.getPackageInfo(name, PackageManager.PackageInfoFlags.of(0))
        } else {
            @Suppress("DEPRECATION")
            pm.getPackageInfo(name, 0)
        }

    private const val TAG = "GjetrEink"
}
