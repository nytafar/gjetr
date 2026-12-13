// The phone's call surface over androidx.core:core-telecom 1.1.0. Shape follows the platform sample
// (github.com/android/platform-samples, samples/connectivity/telecom, model/TelecomCallRepository.kt,
// Apache-2.0): one addCall whose CallControlScope lives for the whole call, the endpoint/mute flows
// collected each in its own launch, UI route requests going in through a channel read inside the
// scope. Registered with CAPABILITY_BASELINE (the sample's `and` of two capabilities gives 0).
package no.nyta.gjetrlive.phone

import android.content.Context
import android.net.Uri
import android.telecom.DisconnectCause
import android.util.Log
import androidx.core.telecom.CallAttributesCompat
import androidx.core.telecom.CallControlResult
import androidx.core.telecom.CallEndpointCompat
import androidx.core.telecom.CallsManager
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import no.nyta.gjetrlive.call.NotificationCallSurface
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.CallPhase
import no.nyta.gjetrlive.core.CallSurface
import no.nyta.gjetrlive.core.LineInfo
import java.util.concurrent.atomic.AtomicBoolean

/** Audio routes as Telecom reports them. */
data class Routes(val current: CallEndpointCompat? = null, val available: List<CallEndpointCompat> = emptyList())

/**
 * Telecom owns audio routing on the phone: routes come from [routes] and change through
 * [requestRoute]. Never call setCommunicationDevice or startBluetoothSco here (design 02, 4.8).
 * The system's mute is mirrored to the call. The CallStyle notification is [notification]'s.
 */
class TelecomCallSurface(
    context: Context,
    private val notification: NotificationCallSurface,
) : CallSurface {
    companion object {
        private const val TAG = "GjetrTelecom"
        private const val DISCONNECT_TIMEOUT_MS = 5_000L
    }

    private val context = context.applicationContext
    private val callsManager = CallsManager(this.context)
    private val mutableRoutes = MutableStateFlow(Routes())
    val routes: StateFlow<Routes> = mutableRoutes.asStateFlow()
    private val routeRequests = Channel<CallEndpointCompat>(Channel.CONFLATED)

    fun requestRoute(endpoint: CallEndpointCompat) {
        routeRequests.trySend(endpoint)
    }

    override suspend fun present(call: CallClient, line: LineInfo) = coroutineScope {
        val shown = launch { notification.present(call, line) }
        val disconnected = CompletableDeferred<Unit>()
        val telecom = launch {
            try {
                callsManager.registerAppWithTelecom(CallsManager.CAPABILITY_BASELINE)
                val attributes = CallAttributesCompat(
                    displayName = line.title,
                    address = Uri.fromParts("gjetr", line.id, null),
                    direction = CallAttributesCompat.DIRECTION_OUTGOING,
                    callType = CallAttributesCompat.CALL_TYPE_AUDIO_CALL,
                    callCapabilities = CallAttributesCompat.SUPPORTS_SET_INACTIVE,
                )
                // Hold goes both ways (spec 03): the system's hold (a GSM call, a car) comes in through
                // onSetInactive/onSetActive and holds the call; the app's hold (screen, notification)
                // is told to Telecom with setInactive/setActive. [telecomHeld] is what Telecom knows.
                val telecomHeld = AtomicBoolean(false)
                // The lambdas must finish within 5 s (remote surfaces: watch, headset, car).
                callsManager.addCall(
                    attributes,
                    onAnswer = { },
                    onDisconnect = { call.hangUp("telecom") }, // the system, a car, a headset or the watch
                    onSetActive = { telecomHeld.set(false); call.setHeld(false) },
                    onSetInactive = { telecomHeld.set(true); call.setHeld(true) },
                ) {
                    launch { currentCallEndpoint.collect { ep -> mutableRoutes.update { it.copy(current = ep) } } }
                    launch { availableEndpoints.collect { eps -> mutableRoutes.update { it.copy(available = eps) } } }
                    launch { isMuted.drop(1).collect { muted -> call.setMuted(muted) } }
                    launch { for (ep in routeRequests) requestEndpointChange(ep) }
                    launch {
                        val phase = call.state.first { it.call == null || it.call?.phase == CallPhase.ACTIVE }.call?.phase
                        val holds = if (phase == CallPhase.ACTIVE) {
                            setActive()
                            launch {
                                call.state.map { it.call?.held }.filterNotNull().distinctUntilChanged().collect { held ->
                                    if (held == telecomHeld.get()) return@collect
                                    val result = if (held) setInactive() else setActive()
                                    if (result is CallControlResult.Success) telecomHeld.set(held)
                                    else Log.w(TAG, "telecom refused ${if (held) "hold" else "resume"}: $result")
                                }
                            }
                        } else null
                        val end = call.state.first { it.call == null }
                        holds?.cancel()
                        disconnect(DisconnectCause(if (end.lastError == null) DisconnectCause.LOCAL else DisconnectCause.ERROR))
                        disconnected.complete(Unit)
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // No Telecom (or it refused the call): the call goes on with the notification only.
                Log.w(TAG, "telecom unavailable: ${e.message}", e)
                disconnected.complete(Unit)
            }
        }
        call.state.first { it.call == null }
        withTimeoutOrNull(DISCONNECT_TIMEOUT_MS) { disconnected.await() }
        telecom.cancelAndJoin()
        shown.cancelAndJoin()
        mutableRoutes.value = Routes()
    }
}
