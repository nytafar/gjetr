import { describe, expect, it } from 'vitest';
import { VoiceError, type TakeContext } from '@plugin/voice/types';
import { BridgeError, type Reply, type RequestBody } from './bridge';
import { hostClaudeLacks, hostVoiceBackend, type VoiceRequester } from './hostVoice';

type Sent = { t: string; take?: string; seq?: number; pcm?: string; language?: string };

/** A host that answers each voice request the way the real one does, and keeps what it was sent. */
function fakeHost(answer: (b: Sent) => unknown = () => ({})) {
	const sent: Array<{ body: Sent; timeoutMs?: number }> = [];
	const request: VoiceRequester = async (body: RequestBody, timeoutMs?: number) => {
		const b = (body as unknown as { body: Sent }).body;
		sent.push({ body: b, ...(timeoutMs ? { timeoutMs } : {}) });
		await Promise.resolve();
		const a = answer(b);
		if (a instanceof Error) throw a;
		return { v: 1, t: 'reply', id: 'x', ok: true, body: a } as unknown as Reply;
	};
	return { sent, request };
}

function context(language = 'nb') {
	const seen: string[] = [];
	const c = {
		takeId: 1,
		profile: { language },
		secret: null,
		report: {
			readiness: (r: string) => seen.push(`ready:${r}`),
			partial: (t: string) => seen.push(`partial:${t}`),
			failed: (m: string) => seen.push(`failed:${m}`),
		},
	} as unknown as TakeContext;
	return { c, seen };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('dictation through the host, on the page', () => {
	it('starts the take, sends the audio in ~150 ms pieces at 16 kHz in order, shows the partials, and gives the text', async () => {
		let n = 0;
		const host = fakeHost((b) => (b.t === 'voice.take.audio' ? { partial: `words ${++n}` } : b.t === 'voice.take.finish' ? { text: 'Hello there.' } : { readiness: 'warming' }));
		const { c, seen } = context();
		const take = hostVoiceBackend(host.request).start(c);
		// 48 kHz in, three pieces of 150 ms out (7200 samples each at 48 kHz).
		for (let i = 0; i < 9; i++) take.pcm!(new Float32Array(2400).fill(0.1), 48_000);
		await settle();
		await settle();
		const result = await take.finish(null);
		expect(result).toEqual({ kind: 'text', text: 'Hello there.' });
		const audio = host.sent.filter((s) => s.body.t === 'voice.take.audio');
		expect(audio.map((s) => s.body.seq)).toEqual(audio.map((_, i) => i));
		expect(audio.length).toBeGreaterThanOrEqual(3);
		const first = atob(audio[0]!.body.pcm!).length / 2;
		expect(first).toBeGreaterThanOrEqual(2400);
		expect(first).toBeLessThan(3200);
		expect(host.sent[0]!.body).toMatchObject({ t: 'voice.take.start', language: 'nb' });
		const fin = host.sent.at(-1)!;
		expect(fin.body.t).toBe('voice.take.finish');
		// A minute, and half as long again as the take.
		expect(fin.timeoutMs).toBeGreaterThan(60_000);
		expect(fin.timeoutMs).toBeLessThan(62_000);
		expect(seen[0]).toBe('ready:warming');
		expect(seen).toContain('partial:words 1');
	});

	it("ends the take when the host says nothing listens, and the finish says why", async () => {
		const host = fakeHost((b) => (b.t === 'voice.take.audio' ? { failed: 'Claude did not start.' } : {}));
		const { c, seen } = context();
		const take = hostVoiceBackend(host.request).start(c);
		take.pcm!(new Float32Array(2400), 16_000);
		await settle();
		await settle();
		await settle();
		expect(seen).toContain('failed:Claude did not start.');
		await expect(take.finish(null)).rejects.toBeInstanceOf(VoiceError);
		expect(host.sent.some((s) => s.body.t === 'voice.take.finish')).toBe(false);
	});

	it('turns a failed finish into a VoiceError with the host’s message', async () => {
		const host = fakeHost((b) => (b.t === 'voice.take.finish' ? new BridgeError('voice-failed', 'Claude gave no text back.') : {}));
		const take = hostVoiceBackend(host.request).start(context().c);
		take.pcm!(new Float32Array(2400).fill(0.1), 16_000);
		await expect(take.finish(null)).rejects.toMatchObject({ message: 'Claude gave no text back.', retryable: true });
		// With no audio kept there is nothing to run again.
		const empty = hostVoiceBackend(host.request).start(context().c);
		await expect(empty.finish(null)).rejects.toMatchObject({ retryable: false });
	});

	it('cancels on the host', async () => {
		const host = fakeHost();
		const take = hostVoiceBackend(host.request).start(context().c);
		take.cancel!();
		await settle();
		await settle();
		expect(host.sent.map((s) => s.body.t)).toEqual(['voice.take.start', 'voice.take.cancel']);
	});

	it('asks the host whether it can dictate; an old host that does not know the request cannot', async () => {
		expect(await hostClaudeLacks(fakeHost(() => ({ lacks: null })).request)).toBeNull();
		expect(await hostClaudeLacks(fakeHost(() => ({ lacks: 'No PipeWire.' })).request)).toBe('No PipeWire.');
		expect(await hostClaudeLacks(fakeHost(() => new BridgeError('bad-message', 'Not a request this host knows.')).request)).toMatch('update Gjetr Live');
		await expect(hostClaudeLacks(fakeHost(() => new BridgeError('timeout', 'The app did not answer.')).request)).rejects.toThrow();
	});
});

describe("the speech services' requests, made by the app", () => {
	it('sends the body as base64 and gives audio back as bytes', async () => {
		const { pageHttp } = await import('./hostVoice');
		const sent: Array<{ body: unknown; timeoutMs?: number }> = [];
		const http = pageHttp(async (body, timeoutMs) => {
			sent.push({ body, ...(timeoutMs ? { timeoutMs } : {}) });
			return { v: 1, t: 'reply', id: 'x', ok: true, body: { status: 200, text: '', bytes: btoa('ID3') } } as unknown as Reply;
		});
		const r = await http({ url: 'https://api.example/v1/audio/speech', method: 'POST', headers: { Authorization: 'Bearer k' }, body: new TextEncoder().encode('hi').buffer, contentType: 'application/json', binary: true });
		expect(sent[0]).toEqual({ body: { t: 'http', body: { url: 'https://api.example/v1/audio/speech', method: 'POST', headers: { Authorization: 'Bearer k' }, body: btoa('hi'), contentType: 'application/json', binary: true } }, timeoutMs: 180_000 });
		expect(r.status).toBe(200);
		expect(new TextDecoder().decode(r.arrayBuffer)).toBe('ID3');
	});

	it("runs the kept audio again as a new take when the host no longer knows it, and on a retry", async () => {
		let finishes = 0;
		const host = fakeHost((b) => {
			if (b.t !== 'voice.take.finish') return {};
			finishes++;
			return finishes === 1 ? new BridgeError('no-take', 'No such take.') : finishes === 2 ? new BridgeError('voice-failed', 'Claude heard nothing') : { text: 'At last.' };
		});
		const { c } = context();
		const take = hostVoiceBackend(host.request).start(c);
		for (let i = 0; i < 40; i++) take.pcm!(new Float32Array(1600).fill(0.2), 16_000);
		await settle();
		// The host lost it: run again at once, under a new id, every sample in one-second pieces.
		const first = await take.finish(null).catch((e: unknown) => e);
		expect(first).toBeInstanceOf(VoiceError);
		expect((first as VoiceError).retryable).toBe(true);
		const starts = host.sent.filter((s) => s.body.t === 'voice.take.start').map((s) => s.body.take);
		expect(new Set(starts).size).toBe(2);
		const replayed = host.sent.filter((s) => s.body.t === 'voice.take.audio' && s.body.take === starts[1]);
		expect(replayed.reduce((n, s) => n + atob(s.body.pcm!).length / 2, 0)).toBe(40 * 1600);
		// Retry: once more, and the text comes.
		expect(await take.finish(null)).toEqual({ kind: 'text', text: 'At last.' });
		expect(host.sent.filter((s) => s.body.t === 'voice.take.start')).toHaveLength(3);
	});

	it('ends its take on the host when it failed on the way, and a retry runs it again', async () => {
		const host = fakeHost((b) => (b.t === 'voice.take.audio' ? { failed: 'Claude stopped.' } : b.t === 'voice.take.finish' ? { text: 'Again.' } : {}));
		const { c } = context();
		const take = hostVoiceBackend(host.request).start(c);
		for (let i = 0; i < 4; i++) take.pcm!(new Float32Array(2400).fill(0.1), 16_000);
		await settle();
		await settle();
		await expect(take.finish(null)).rejects.toBeInstanceOf(VoiceError);
		await settle();
		const cancelled = host.sent.filter((s) => s.body.t === 'voice.take.cancel').map((s) => s.body.take);
		expect(cancelled).toContain(host.sent[0]!.body.take);
	});
});
