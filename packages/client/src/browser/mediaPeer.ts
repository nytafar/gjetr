// MediaPeer over the browser's WebRTC (Electron, Chromium, WebViews). Rules from LiveBridge
// audio.js (MIT) and our spike: mic muted until connected, data channels before the offer,
// full ICE gathering (no trickle), remote audio played from the WebRTC track so Chromium's echo
// cancellation applies.
import type { MediaAnswer, MediaOffer, MediaPlan, MediaState } from '@gjetr-live/protocol';
import type { MediaPeer } from '../callClient.ts';

export interface BrowserMediaOptions {
	/** Max time to wait for ICE gathering. */
	gatherTimeoutMs?: number;
	/** Audio output element; one is created when missing. */
	audioElement?: HTMLAudioElement;
	inputDeviceId?: string;
	/** Called with every data-channel message (debugging, tests). */
	onDataMessage?: (data: string) => void;
}

export interface BrowserMediaPeer extends MediaPeer {
	readonly pc: RTCPeerConnection | null;
	/** Audio counters from WebRTC stats: energy received from and sent to the provider. */
	audioStats(): Promise<{ inEnergy: number; outEnergy: number; inBytes: number; outBytes: number }>;
}

export function browserMediaPeer(opts: BrowserMediaOptions = {}): BrowserMediaPeer {
	let pc: RTCPeerConnection | null = null;
	let stream: MediaStream | null = null;
	let muted = false;
	let held = false;
	let connected = false;
	let closed = false;
	const handlers: Array<(s: MediaState) => void> = [];
	const audio = opts.audioElement ?? new Audio();
	audio.autoplay = true;

	const emit = (s: MediaState) => {
		for (const h of handlers) h(s);
	};
	const applyMute = () => {
		for (const t of stream?.getAudioTracks() ?? []) t.enabled = connected && !muted && !held;
	};

	return {
		get pc() {
			return pc;
		},
		async offer(plan: MediaPlan): Promise<MediaOffer> {
			stream = await navigator.mediaDevices.getUserMedia({
				audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, ...(opts.inputDeviceId ? { deviceId: { exact: opts.inputDeviceId } } : {}) },
			});
			applyMute();
			const peer = new RTCPeerConnection();
			pc = peer;
			for (const t of stream.getTracks()) peer.addTrack(t, stream);
			for (const label of plan.dataChannels) {
				const dc = peer.createDataChannel(label);
				dc.onmessage = (ev) => opts.onDataMessage?.(String(ev.data));
			}
			peer.ontrack = (ev) => {
				const remote = ev.streams[0] ?? new MediaStream([ev.track]);
				audio.srcObject = remote;
				void audio.play().catch(() => {});
			};
			peer.onconnectionstatechange = () => {
				if (closed) return;
				const s = peer.connectionState;
				if (s === 'connected' && !connected) {
					connected = true;
					applyMute();
				}
				if (s === 'connecting' || s === 'connected' || s === 'disconnected' || s === 'failed' || s === 'closed') emit(s);
			};
			const offer = await peer.createOffer();
			await peer.setLocalDescription(offer);
			await new Promise<void>((resolve) => {
				if (peer.iceGatheringState === 'complete') return resolve();
				const t = setTimeout(resolve, opts.gatherTimeoutMs ?? 5000);
				peer.addEventListener('icegatheringstatechange', () => {
					if (peer.iceGatheringState === 'complete') {
						clearTimeout(t);
						resolve();
					}
				});
			});
			const sdp = peer.localDescription?.sdp ?? '';
			if (!sdp.includes('a=candidate:')) throw new Error('no ICE candidates gathered');
			return { kind: 'webrtc', sdp };
		},
		async accept(answer: MediaAnswer) {
			if (!pc) throw new Error('accept before offer');
			await pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
		},
		setMuted(m: boolean) {
			muted = m;
			applyMute();
		},
		setHeld(h: boolean) {
			held = h;
			audio.muted = h;
			applyMute();
		},
		onState(h) {
			handlers.push(h);
		},
		close() {
			if (closed) return;
			closed = true;
			for (const t of stream?.getTracks() ?? []) t.stop();
			pc?.close();
			audio.srcObject = null;
			emit('closed');
		},
		async audioStats() {
			const out = { inEnergy: 0, outEnergy: 0, inBytes: 0, outBytes: 0 };
			if (!pc) return out;
			const stats = await pc.getStats();
			stats.forEach((r: { type: string; kind?: string; totalAudioEnergy?: number; bytesReceived?: number; bytesSent?: number }) => {
				if (r.type === 'inbound-rtp' && r.kind === 'audio') {
					out.inEnergy += r.totalAudioEnergy ?? 0;
					out.inBytes += r.bytesReceived ?? 0;
				}
				if (r.type === 'outbound-rtp' && r.kind === 'audio') out.outBytes += r.bytesSent ?? 0;
				if (r.type === 'media-source' && r.kind === 'audio') out.outEnergy += r.totalAudioEnergy ?? 0;
			});
			return out;
		},
	};
}
