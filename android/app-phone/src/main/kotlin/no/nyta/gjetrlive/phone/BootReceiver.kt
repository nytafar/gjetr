// Brings the background connection back after a restart of the phone or an update of the app (which ends the
// process), when it is on (design 07 §3c, F3b). Android lets a specialUse foreground service start from these
// two broadcasts.
package no.nyta.gjetrlive.phone

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED -> ConnectionService.sync(context)
        }
    }
}
