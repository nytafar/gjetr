// Ported from zeron, apps/android/app/src/main/java/sh/zeron/android/voice/VoicePeer.kt:62-168, 191-220,
// 274-314 (github.com/zeronsh/zeron, MIT). Changes: implements :core's MediaPeer (offer = prepare +
// offer, data channels from the host's MediaPlan, full ICE gathering via CompleteOffer); state is a
// StateFlow of the peer connection state; no routing of its own (on the phone Telecom owns it, the
// watch uses the system default); no hang-up on ICE disconnected (the host and CallClient decide);
// audio focus/mode only when [ownsAudio] (the watch), and only a permanent focus loss ends the call
// (agentic-wear LiveAudioFocusPolicy, Apache-2.0).
package no.nyta.gjetrlive.call

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import no.nyta.gjetrlive.core.CompleteOffer
import no.nyta.gjetrlive.core.MAX_SDP_BYTES
import no.nyta.gjetrlive.core.MediaAnswer
import no.nyta.gjetrlive.core.MediaOffer
import no.nyta.gjetrlive.core.MediaPeer
import no.nyta.gjetrlive.core.MediaPlan
import no.nyta.gjetrlive.core.MediaState
import no.nyta.gjetrlive.core.NoCandidatesException
import org.json.JSONObject
import org.webrtc.AudioSource
import org.webrtc.AudioTrack
import org.webrtc.DataChannel
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.audio.JavaAudioDeviceModule
import java.lang.ref.WeakReference
import java.util.concurrent.Executors
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

class MediaException(message: String) : Exception(message)

/**
 * One WebRTC peer for one call: mic track (disabled until connected), the plan's data channels,
 * one fully gathered offer. Create a new one per call.
 *
 * @param ownsAudio request audio focus and MODE_IN_COMMUNICATION after connecting. False on the
 *   phone, where Telecom owns audio (design 02, 4.8); true on the watch.
 */
class WebRtcMediaPeer(context: Context, private val ownsAudio: Boolean) : MediaPeer {
    companion object {
        private const val TAG = "GjetrMedia"
        /** Data channel events worth a line in the host's journal (the per-word ones are not). */
        private val TRACED = setOf("session.started", "session.context.appended", "turn.created", "turn.done", "delegation.created")
        private const val GATHER_TIMEOUT_MS = 25_000L
        private val main = Handler(Looper.getMainLooper())
        private val disposer = Executors.newSingleThreadExecutor { r -> Thread(r, "gjetr-rtc-dispose") }
        private var factory: PeerConnectionFactory? = null
        private var owner: WeakReference<WebRtcMediaPeer>? = null

        /** One process-wide factory with hardware AEC/NS where the device has them (zeron :62-88). */
        @Synchronized
        private fun factory(context: Context): PeerConnectionFactory {
            factory?.let { return it }
            val app = context.applicationContext
            PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(app).createInitializationOptions())
            fun failOwner(what: String, detail: String?) {
                Log.w(TAG, "audio device: $what $detail")
                main.post { owner?.get()?.fail() }
            }
            val adm = JavaAudioDeviceModule.builder(app)
                .setUseHardwareAcousticEchoCanceler(JavaAudioDeviceModule.isBuiltInAcousticEchoCancelerSupported())
                .setUseHardwareNoiseSuppressor(JavaAudioDeviceModule.isBuiltInNoiseSuppressorSupported())
                .setAudioRecordErrorCallback(object : JavaAudioDeviceModule.AudioRecordErrorCallback {
                    override fun onWebRtcAudioRecordInitError(message: String?) = failOwner("record init", message)
                    override fun onWebRtcAudioRecordStartError(code: JavaAudioDeviceModule.AudioRecordStartErrorCode?, message: String?) = failOwner("record start", message)
                    override fun onWebRtcAudioRecordError(message: String?) = failOwner("record", message)
                })
                // Design 06: a parked call's lookback goes into the mic track here (MicTap).
                .setAudioBufferCallback(MicTap::onBuffer)
                .setAudioTrackErrorCallback(object : JavaAudioDeviceModule.AudioTrackErrorCallback {
                    override fun onWebRtcAudioTrackInitError(message: String?) = failOwner("track init", message)
                    override fun onWebRtcAudioTrackStartError(code: JavaAudioDeviceModule.AudioTrackStartErrorCode?, message: String?) = failOwner("track start", message)
                    override fun onWebRtcAudioTrackError(message: String?) = failOwner("track", message)
                })
                .createAudioDeviceModule()
            return PeerConnectionFactory.builder()
                .setAudioDeviceModule(adm)
                .createPeerConnectionFactory()
                .also { factory = it }
        }
    }

    private val context = context.applicationContext
    private val audio = this.context.getSystemService(AudioManager::class.java)
    private val mutable = MutableStateFlow(MediaState.CONNECTING)
    override val state: StateFlow<MediaState> = mutable.asStateFlow()
    private val traced = MutableSharedFlow<String>(extraBufferCapacity = 64, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    override val trace: Flow<String> = traced.asSharedFlow()

    /** Runs (on the main thread) when another app takes audio focus for good. Watch only. */
    var onFocusLost: (() -> Unit)? = null

    @Volatile private var closed = false
    @Volatile private var peer: PeerConnection? = null
    private var channels: List<DataChannel> = emptyList()
    @Volatile private var track: AudioTrack? = null
    private var source: AudioSource? = null
    // The user's mute choice. The track itself stays disabled until the peer is connected (activate()).
    private var muted = false
    private var held = false
    private var active = false
    private var focus: AudioFocusRequest? = null
    private var savedMode = AudioManager.MODE_NORMAL
    private val complete = CompleteOffer()

    override suspend fun offer(plan: MediaPlan): MediaOffer {
        if (closed) throw MediaException("closed")
        val factory = factory(context)
        val config = PeerConnection.RTCConfiguration(emptyList()).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE
            continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_ONCE
        }
        val connection = factory.createPeerConnection(config, observer) ?: throw MediaException("no peer connection")
        peer = connection
        owner = WeakReference(this)
        connection.setAudioPlayout(false)
        connection.setAudioRecording(false)
        val source = factory.createAudioSource(MediaConstraints())
        this.source = source
        val track = factory.createAudioTrack("gjetr-mic", source)
        track.setEnabled(false)
        this.track = track
        connection.addTrack(track, listOf("gjetr"))
        // The plan's data channels before the offer. We never send on them (design 02, B3).
        channels = plan.dataChannels.map { name ->
            connection.createDataChannel(name, DataChannel.Init().apply { ordered = true })
                ?: throw MediaException("no data channel $name")
        }
        channels.forEach { it.registerObserver(TraceObserver()) }
        val constraints = MediaConstraints().apply {
            mandatory.add(MediaConstraints.KeyValuePair("OfferToReceiveAudio", "true"))
        }
        val offer = suspendCancellableCoroutine { cont ->
            connection.createOffer(object : SdpCallback() {
                override fun onCreateSuccess(description: SessionDescription) {
                    if (cont.isActive) cont.resume(description)
                }

                override fun onCreateFailure(error: String?) {
                    if (cont.isActive) cont.resumeWithException(MediaException("createOffer: $error"))
                }
            }, constraints)
        }
        val gatheringStarted = SystemClock.elapsedRealtime()
        val sdp = try {
            setDescription { connection.setLocalDescription(it, offer) }
            if (connection.iceGatheringState() == PeerConnection.IceGatheringState.COMPLETE) complete.gathered()
            complete.await({ connection.localDescription?.description ?: throw MediaException("no local description") }, GATHER_TIMEOUT_MS)
        } catch (e: NoCandidatesException) {
            Log.w(TAG, "ICE completed without candidates after ${SystemClock.elapsedRealtime() - gatheringStarted} ms")
            throw e
        } catch (e: TimeoutCancellationException) {
            Log.w(TAG, "Local offer timed out during ICE setup after ${SystemClock.elapsedRealtime() - gatheringStarted} ms")
            throw e
        }
        if (closed) throw MediaException("closed")
        if (sdp.toByteArray().size > MAX_SDP_BYTES) throw MediaException("offer is larger than $MAX_SDP_BYTES bytes")
        return MediaOffer.webrtc(sdp)
    }

    override suspend fun accept(answer: MediaAnswer) {
        val peer = peer
        if (peer == null || closed) throw MediaException("closed")
        setDescription { peer.setRemoteDescription(it, SessionDescription(SessionDescription.Type.ANSWER, answer.sdp)) }
    }

    override fun setMuted(muted: Boolean) {
        main.post {
            this.muted = muted
            if (active) applyAudio()
        }
    }

    /** Hold: recording and playout stop (the mic is released for e.g. a GSM call) until taken off hold. */
    override fun setHeld(held: Boolean) {
        main.post {
            this.held = held
            if (active) applyAudio()
        }
    }

    /** Main thread, once active. */
    private fun applyAudio() {
        val peer = peer ?: return
        peer.setAudioPlayout(!held)
        peer.setAudioRecording(!held)
        track?.setEnabled(!muted && !held)
    }

    /** Opens the mic and speaker once the peer is connected (zeron :191-220). Main thread. */
    private fun activate() {
        val peer = peer ?: return
        if (active || closed) return
        if (ownsAudio && audio != null) {
            val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build(),
                )
                .setOnAudioFocusChangeListener({ change ->
                    // Only a permanent loss ends the call; transient losses keep the peer.
                    if (change == AudioManager.AUDIOFOCUS_LOSS) onFocusLost?.invoke()
                }, main)
                .build()
            if (audio.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) focus = request
            savedMode = audio.mode
            audio.mode = AudioManager.MODE_IN_COMMUNICATION
        }
        active = true
        applyAudio()
    }

    override fun close() {
        if (closed) return
        closed = true
        complete.close()
        main.post { release() }
    }

    /** zeron :274-314, without the routing reset. Main thread. */
    private fun release() {
        if (owner?.get() === this) owner = null
        track?.setEnabled(false)
        val peer = peer
        val channels = channels
        val source = source
        this.peer = null
        this.channels = emptyList()
        this.track = null
        this.source = null
        peer?.setAudioRecording(false)
        peer?.setAudioPlayout(false)
        if (active && ownsAudio && audio != null) {
            audio.mode = savedMode
            focus?.let(audio::abandonAudioFocusRequest)
        }
        focus = null
        active = false
        mutable.value = MediaState.CLOSED
        disposer.execute {
            runCatching {
                channels.forEach { it.close() }
                peer?.close()
                channels.forEach { it.dispose() }
                peer?.dispose()
                source?.dispose()
            }.onFailure { Log.w(TAG, "peer dispose", it) }
        }
    }

    /**
     * Passes on the type of each event the voice provider sends (and a turn's role), for the host's
     * journal: whether a text sent to be spoken was received, and whether the voice then began. The
     * per-word events are left out, and no text is read.
     */
    private inner class TraceObserver : DataChannel.Observer {
        override fun onBufferedAmountChange(previous: Long) = Unit
        override fun onStateChange() = Unit
        override fun onMessage(buffer: DataChannel.Buffer) {
            if (buffer.binary) return
            runCatching {
                val bytes = ByteArray(buffer.data.remaining()).also { buffer.data.get(it) }
                val event = JSONObject(String(bytes, Charsets.UTF_8))
                val type = event.optString("type")
                if (type !in TRACED) return
                val role = event.optJSONObject("turn")?.optString("role").orEmpty()
                traced.tryEmit(if (role.isEmpty()) type else "$type $role")
            }
        }
    }

    private fun fail() {
        if (closed) return
        mutable.value = MediaState.FAILED
    }

    private suspend fun setDescription(start: (SdpObserver) -> Unit) = suspendCancellableCoroutine { cont ->
        start(object : SdpCallback() {
            override fun onSetSuccess() {
                if (cont.isActive) cont.resume(Unit)
            }

            override fun onSetFailure(error: String?) {
                if (cont.isActive) cont.resumeWithException(MediaException("set description: $error"))
            }
        })
    }

    private val observer = object : PeerConnection.Observer {
        override fun onConnectionChange(newState: PeerConnection.PeerConnectionState?) {
            if (closed) return
            val s = when (newState) {
                PeerConnection.PeerConnectionState.NEW, PeerConnection.PeerConnectionState.CONNECTING -> MediaState.CONNECTING
                PeerConnection.PeerConnectionState.CONNECTED -> MediaState.CONNECTED
                PeerConnection.PeerConnectionState.DISCONNECTED -> MediaState.DISCONNECTED
                PeerConnection.PeerConnectionState.FAILED -> MediaState.FAILED
                PeerConnection.PeerConnectionState.CLOSED -> MediaState.CLOSED
                null -> return
            }
            if (s == MediaState.CONNECTED) main.post { activate() }
            mutable.value = s
        }

        override fun onIceGatheringChange(state: PeerConnection.IceGatheringState?) {
            if (state == PeerConnection.IceGatheringState.COMPLETE) complete.gathered()
        }

        override fun onSignalingChange(state: PeerConnection.SignalingState?) = Unit
        override fun onIceConnectionChange(state: PeerConnection.IceConnectionState?) = Unit
        override fun onIceConnectionReceivingChange(receiving: Boolean) = Unit
        override fun onIceCandidate(candidate: IceCandidate?) = Unit
        override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>?) = Unit
        override fun onAddStream(stream: MediaStream?) = Unit
        override fun onRemoveStream(stream: MediaStream?) = Unit
        override fun onDataChannel(channel: DataChannel?) { channel?.close() }
        override fun onRenegotiationNeeded() = Unit
    }

    private abstract class SdpCallback : SdpObserver {
        override fun onCreateSuccess(description: SessionDescription) = Unit
        override fun onSetSuccess() = Unit
        override fun onCreateFailure(error: String?) = Unit
        override fun onSetFailure(error: String?) = Unit
    }
}
