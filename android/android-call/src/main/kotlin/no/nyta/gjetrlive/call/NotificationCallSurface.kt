package no.nyta.gjetrlive.call

import android.app.Notification
import android.content.Context
import androidx.core.app.NotificationCompat
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.takeWhile
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.CallPhase
import no.nyta.gjetrlive.core.CallSurface
import no.nyta.gjetrlive.core.CallView
import no.nyta.gjetrlive.core.LineInfo

/**
 * The call surface where there is no Telecom (the watch): the CallStyle notification of the call's
 * foreground service, kept in step with the call. Routing is the system default.
 *
 * @param post shows the notification; the service passes its own foreground notification id.
 * @param decorate last touch before building (the watch attaches an OngoingActivity here).
 */
class NotificationCallSurface(
    context: Context,
    private val intents: CallIntents,
    private val post: (Notification) -> Unit,
    private val decorate: (NotificationCompat.Builder, String) -> Unit = { _, _ -> },
    private val now: () -> Long = System::currentTimeMillis,
) : CallSurface {
    private val context = context.applicationContext

    override suspend fun present(call: CallClient, line: LineInfo) {
        var connectedAt: Long? = null
        call.state
            .map { it.call }
            .takeWhile { it != null }
            .distinctUntilChanged()
            .collect { view ->
                if (view!!.phase == CallPhase.ACTIVE && connectedAt == null) connectedAt = now()
                post(build(line, view, connectedAt))
            }
    }

    private fun build(line: LineInfo, view: CallView, connectedAt: Long?): Notification {
        val status = CallNotifications.status(context, view, line.title)
        val builder = CallNotifications.ongoing(context, line.title, status, intents, connectedAt, view.muted, view.held)
        decorate(builder, status)
        return builder.build()
    }
}
