// TermRelay: one link's terminal streams (design 04, 4.4). Each `term.attach` becomes one hc
// `terminal.attach` on the host's connection; its bytes go to the link as binary frames under the
// link's streamId, and the link's frames go back to hc. The relay reads no bytes and buffers
// nothing beyond what hc sent under credit: CREDIT goes to hc as the client gave it, so hc's own
// flow control (256 KiB start, a repaint past 4 MiB behind) reaches the phone.
import {
	encodeTermFrame,
	MAX_TERM_DATA,
	MAX_TERM_STREAMS,
	readCredit,
	resizePayload,
	TERM_HISTORY_DEFAULT,
	TERM_HISTORY_MAX,
	TermFrameKind,
	decodeTermFrame,
	type ClientMessage,
	type HostBody,
} from '@gjetr-live/protocol';
import { HcError, HcFrameKind, type HcClient, type HcStream } from '@gjetr-live/hc';

type Attach = Extract<ClientMessage, { t: 'term.attach' }>;
type Detach = Extract<ClientMessage, { t: 'term.detach' }>;

export interface TermRelay {
	attach(msg: Attach): void;
	detach(msg: Detach): void;
	/** A binary frame from the link. */
	binary(data: Uint8Array): void;
	/** The link is gone: every stream detaches. */
	close(): void;
}

interface Entry {
	addr: string;
	/** Null while hc has not answered the attach. */
	stream: HcStream | null;
}

export function termRelay(o: {
	hc: Pick<HcClient, 'attach'>;
	send: (body: HostBody) => void;
	sendBinary: (data: Uint8Array) => void;
	log?: (level: 'info' | 'warn', msg: string) => void;
}): TermRelay {
	const streams = new Map<number, Entry>();
	let next = 1;
	let closed = false;

	const errorCode = (e: unknown) => (e instanceof HcError && e.kind === 'not_found' ? 'unknown-terminal' : 'unavailable');

	function forward(id: number, kind: number, payload: Uint8Array): void {
		if (kind !== TermFrameKind.Data) return o.sendBinary(encodeTermFrame(id, kind, payload));
		// DATA is a byte stream: cut it so no frame passes the transport's limit.
		for (let at = 0; at < payload.length || at === 0; at += MAX_TERM_DATA) {
			o.sendBinary(encodeTermFrame(id, kind, payload.subarray(at, at + MAX_TERM_DATA)));
			if (payload.length === 0) break;
		}
	}

	return {
		attach(msg) {
			if (closed) return;
			if (streams.size >= MAX_TERM_STREAMS) {
				o.send({ t: 'error', reqId: msg.reqId, code: 'too-many-streams', message: `at most ${MAX_TERM_STREAMS} terminal streams per link`, fatal: false });
				return;
			}
			const id = next++;
			const entry: Entry = { addr: msg.addr, stream: null };
			streams.set(id, entry);
			o.hc.attach({
				terminal: msg.addr, cols: msg.cols, rows: msg.rows, observe: msg.observe,
				history: Math.min(msg.history ?? TERM_HISTORY_DEFAULT, TERM_HISTORY_MAX), resizeNotifications: msg.observe,
			}).then((stream) => {
				if (closed || streams.get(id) !== entry) return stream.close();
				entry.stream = stream;
				// The reply goes before the first frame (hc's own order).
				o.send({
					t: 'term.attached', reqId: msg.reqId, streamId: id, addr: msg.addr, observe: msg.observe,
					automaticInput: stream.automaticInput, resizeNotifications: stream.resizeNotifications,
				});
				stream.listen({
					data: (b) => forward(id, TermFrameKind.Data, b),
					resize: (cols, rows) => forward(id, TermFrameKind.Resize, resizePayload(cols, rows)),
					close: (info) => {
						if (streams.get(id) !== entry) return;
						streams.delete(id);
						o.send({
							t: 'term.closed', streamId: id, reason: info.reason,
							...(info.exitCode !== undefined ? { exitCode: info.exitCode } : {}),
							...(info.signal !== undefined ? { signal: info.signal } : {}),
						});
					},
				});
			}, (e: unknown) => {
				if (streams.get(id) === entry) streams.delete(id);
				if (closed) return;
				o.log?.('warn', `term.attach ${msg.addr}: ${String(e)}`);
				o.send({ t: 'error', reqId: msg.reqId, code: errorCode(e), message: e instanceof Error ? e.message : String(e), fatal: false });
			});
		},
		detach(msg) {
			const entry = streams.get(msg.streamId);
			if (!entry?.stream) return;
			streams.delete(msg.streamId);
			entry.stream.close();
			o.send({ t: 'term.closed', streamId: msg.streamId, reason: 'detached' });
		},
		binary(data) {
			const f = decodeTermFrame(data);
			const stream = f ? streams.get(f.streamId)?.stream : null;
			if (!f || !stream) return;
			switch (f.kind) {
				case TermFrameKind.Data:
					return stream.send(HcFrameKind.Data, f.payload);
				case TermFrameKind.Credit: {
					const n = readCredit(f.payload);
					if (n !== null) stream.credit(n);
					return;
				}
				case TermFrameKind.Resize:
					if (f.payload.length === 4) stream.send(HcFrameKind.Resize, f.payload);
					return;
				case TermFrameKind.Focus:
					if (f.payload.length === 1) stream.send(HcFrameKind.Focus, f.payload);
					return;
				case TermFrameKind.AutomaticInput:
					// Without a confirmed path, kind 6 would be lost: it goes as DATA (README "AUTOMATIC_INPUT").
					return stream.send(stream.automaticInput ? HcFrameKind.AutomaticInput : HcFrameKind.Data, f.payload);
				default:
					return; // CLOSE goes as term.detach; FACTS and unknown kinds are not relayed
			}
		},
		close() {
			closed = true;
			for (const e of streams.values()) e.stream?.close();
			streams.clear();
		},
	};
}
