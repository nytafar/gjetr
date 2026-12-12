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
	/** RMS level of the remote audio, 0..1, sampled on demand. */
	remoteLevel(): number;
	/** RMS level of the local mic, 0..1. */
	localLevel(): number;
}

export function browserMediaPeer(opts: BrowserMediaOptions = {}): BrowserMediaPeer {
	let pc: RTCPeerConnection | null = null;
	let stream: MediaStream | null = null;
	let muted = false;
	let connected = false;
	let closed = false;
	const handlers: Array<(s: MediaState) => void> = [];
	const audio = opts.audioElement ?? new Audio();
	audio.autoplay = true;
	let ctx: AudioContext | null = null;
	let remoteAnalyser: AnalyserNode | null = null;
	let localAnalyser: AnalyserNode | null = null;

	const emit = (s: MediaState) => {
		for (const h of handlers) h(s);
	};
	const applyMute = () => {
		for (const t of stream?.getAudioTracks() ?? []) t.enabled = connected && !muted;
	};
	const level = (an: AnalyserNode | null) => {
		if (!an) return 0;
		const buf = new Float32Array(an.fftSize);
		an.getFloatTimeDomainData(buf);
		let s = 0;
		for (const v of buf) s += v * v;
		return Math.sqrt(s / buf.length);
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
				try {
					ctx ??= new AudioContext();
					remoteAnalyser = ctx.createAnalyser();
					remoteAnalyser.fftSize = 2048;
					ctx.createMediaStreamSource(remote).connect(remoteAnalyser);
				} catch {
					// levels are optional
				}
			};
			try {
				ctx ??= new AudioContext();
				localAnalyser = ctx.createAnalyser();
				localAnalyser.fftSize = 2048;
				ctx.createMediaStreamSource(stream).connect(localAnalyser);
			} catch {
				// optional
			}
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
		onState(h) {
			handlers.push(h);
		},
		close() {
			if (closed) return;
			closed = true;
			for (const t of stream?.getTracks() ?? []) t.stop();
			pc?.close();
			audio.srcObject = null;
			void ctx?.close().catch(() => {});
			emit('closed');
		},
		remoteLevel: () => level(remoteAnalyser),
		localLevel: () => level(localAnalyser),
	};
}
