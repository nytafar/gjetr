import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { VoiceError, type BackendTake, type TakeContext, type VoiceBackend, type DictationHost } from '@gjetr/plugin/voice';
import { claudeTrust, dictationFolder, hostDictation, pcmSamples } from '../src/voice/dictation.ts';
import { lastFinalText } from '../src/session/answer.ts';

/** A backend that records what it is fed, and answers a finish with what it was told. */
function fakeBackend(finish: () => Promise<string> = async () => 'hello') {
	const takes: Array<{ context: TakeContext; fed: number[]; cancelled: boolean }> = [];
	const backend: VoiceBackend = {
		id: 'claude-voice',
		label: 'fake',
		audio: 'pcm-stream',
		delivers: 'composer',
		livePcm: true,
		unavailable: () => null,
		start(context): BackendTake {
			const t = { context, fed: [] as number[], cancelled: false };
			takes.push(t);
			context.report.readiness('warming');
			return {
				pcm: (samples, rate) => {
					expect(rate).toBe(16_000);
					t.fed.push(...samples);
				},
				finish: async () => ({ kind: 'text', text: await finish() }),
				cancel: () => (t.cancelled = true),
			};
		},
	};
	return { backend, takes };
}

const host: DictationHost = { id: 'rig', cwd: '/work', request: async () => ({}) as never };
const s16 = (...v: number[]) => {
	const b = Buffer.alloc(v.length * 2);
	v.forEach((x, i) => b.writeInt16LE(x, i * 2));
	return b.toString('base64');
};

describe('host dictation', () => {
	it('turns s16le into samples that come back to the same integers', () => {
		const f = pcmSamples(s16(0, 1, -1, 32767, -32768, 1234));
		const back = Array.from(f, (v) => (v < 0 ? Math.round(v * 0x8000) : Math.round(v * 0x7fff)));
		expect(back).toEqual([0, 1, -1, 32767, -32768, 1234]);
	});

	it('runs a take: start, audio in order (a late piece waits for the one before), finish', async () => {
		const { backend, takes } = fakeBackend();
		const d = hostDictation({ host: () => host, backend, lacks: async () => null });
		const link = {};
		expect(await d.answer(link, { t: 'voice.take.start', take: 'a', language: 'nb' })).toEqual({ body: { readiness: 'warming' } });
		expect(takes[0]!.context.profile.language).toBe('nb');
		await d.answer(link, { t: 'voice.take.audio', take: 'a', seq: 1, pcm: s16(200) });
		expect(takes[0]!.fed).toHaveLength(0);
		await d.answer(link, { t: 'voice.take.audio', take: 'a', seq: 0, pcm: s16(100) });
		await d.answer(link, { t: 'voice.take.audio', take: 'a', seq: 0, pcm: s16(999) });
		expect(takes[0]!.fed.map((v) => Math.round(v * 0x7fff))).toEqual([100, 200]);
		expect(await d.answer(link, { t: 'voice.take.finish', take: 'a' })).toEqual({ body: { text: 'hello' } });
		expect((await d.answer(link, { t: 'voice.take.finish', take: 'a' })).code).toBe('no-take');
	});

	it("keeps each link's takes to itself, and cancels them when the link ends", async () => {
		const { backend, takes } = fakeBackend();
		const d = hostDictation({ host: () => host, backend, lacks: async () => null });
		const one = {};
		const two = {};
		await d.answer(one, { t: 'voice.take.start', take: 'a', language: '' });
		expect((await d.answer(two, { t: 'voice.take.audio', take: 'a', seq: 0, pcm: s16(1) })).code).toBe('no-take');
		d.drop(one);
		expect(takes[0]!.cancelled).toBe(true);
		expect((await d.answer(one, { t: 'voice.take.finish', take: 'a' })).code).toBe('no-take');
	});

	it("says a failed take's message, and whether a retry can help", async () => {
		const { backend } = fakeBackend(async () => {
			throw new VoiceError('Claude gave no text back.', true);
		});
		const d = hostDictation({ host: () => host, backend, lacks: async () => null });
		await d.answer({}, { t: 'voice.take.start', take: 'a', language: '' });
		const link = {};
		await d.answer(link, { t: 'voice.take.start', take: 'b', language: '' });
		expect(await d.answer(link, { t: 'voice.take.finish', take: 'b' })).toEqual({ code: 'voice-failed', body: { message: 'Claude gave no text back.', retryable: true } });
	});

	it('answers whether it can dictate, asking the machine once a minute', async () => {
		let asked = 0;
		let now = 0;
		const d = hostDictation({ host: () => host, backend: fakeBackend().backend, now: () => now, lacks: async () => (asked++, 'no PipeWire') });
		expect(await d.answer({}, { t: 'voice.state' })).toEqual({ body: { lacks: 'no PipeWire' } });
		await d.answer({}, { t: 'voice.state' });
		now = 61_000;
		await d.answer({}, { t: 'voice.state' });
		expect(asked).toBe(2);
		const off = hostDictation({ host: () => null, backend: fakeBackend().backend });
		expect(await off.answer({}, { t: 'voice.state' })).toEqual({ body: { lacks: 'hc is not running on the host.' } });
		// A check that fails is no lack: the page asks again.
		const broken = hostDictation({ host: () => host, backend: fakeBackend().backend, lacks: async () => Promise.reject(new Error('timed out')) });
		expect((await broken.answer({}, { t: 'voice.state' })).code).toBe('voice-failed');
	});

	it('ends a take nothing came for in 90 s, but not one being finished', async () => {
		let now = 0;
		let release: (t: string) => void = () => undefined;
		const { backend, takes } = fakeBackend(() => new Promise<string>((r) => (release = r)));
		const d = hostDictation({ host: () => host, backend, now: () => now, lacks: async () => null });
		const link = {};
		await d.answer(link, { t: 'voice.take.start', take: 'left', language: '' });
		await d.answer(link, { t: 'voice.take.start', take: 'slow', language: '' });
		const finishing = d.answer(link, { t: 'voice.take.finish', take: 'slow' });
		now = 91_000;
		// Two takes were the most a link may have; the one left behind goes, and a new one may start.
		expect((await d.answer(link, { t: 'voice.take.start', take: 'new', language: '' })).code).toBeUndefined();
		expect(takes[0]!.cancelled).toBe(true);
		expect(takes[1]!.cancelled).toBe(false);
		release('late text');
		expect(await finishing).toEqual({ body: { text: 'late text' } });
	});

	it("dictates in a live Claude agent's folder here, the one whose status changed last", () => {
		const t = (address: string, cwd: string, statusMs: number, argv = ['claude'], state = 'live') => ({ address, cwd, statusMs, argv, state, status: null });
		// hc names Claude `claude-code` once it reports.
		const reported = { address: 't6', cwd: '/f', statusMs: 7, argv: ['/usr/bin/bash'], state: 'live', status: { state: 'idle', app: 'claude-code' } };
		const all = { has: () => true, any: () => undefined };
		expect(dictationFolder([t('t1', '/a', 5), reported], all)).toBe('/f');
		expect(dictationFolder([t('t1', '/a', 5), t('t2', '/b', 9), t('t3', '/c', 20, ['bash']), t('t4', '/d', 30, ['claude'], 'finished'), t('mac/t5', '/e', 40)], all)).toBe('/b');
		expect(dictationFolder([], all)).toBe('');
		// Claude asks in the home folder every time, however often it is answered.
		const not = { has: (p: string) => p !== '/home/user', any: () => '/code' };
		expect(dictationFolder([t('t1', '/a', 5), t('t2', '/home/user', 9)], not)).toBe('/a');
		expect(dictationFolder([t('t2', '/home/user', 9)], not)).toBe('/code');
	});

	it("takes Claude's own record of the folders it trusts", () => {
		const dir = mkdtempSync(join(tmpdir(), 'gjetr-trust-'));
		const file = join(dir, '.claude.json');
		expect(claudeTrust(file).has(dir)).toBe(false);
		const projects = { '/home/user': { hasTrustDialogAccepted: false }, '/gone': { hasTrustDialogAccepted: true }, [dir]: { hasTrustDialogAccepted: true } };
		writeFileSync(file, JSON.stringify({ projects }));
		const trust = claudeTrust(file);
		expect([trust.has('/home/user'), trust.has(dir), trust.has(join(dir, 'in')), trust.any()]).toEqual([false, true, true, dir]);
		rmSync(dir, { recursive: true });
	});

	it("gives an agent's last answer as Markdown, and the setup with its keys", async () => {
		const d = hostDictation({ host: () => host, backend: fakeBackend().backend, answer: async (a) => (a === 't1' ? '# Done\n\nAll **good**.' : null), speech: () => ({ speech: { profiles: [] }, secrets: { opper: 'k' } }) });
		expect(await d.answer({}, { t: 'voice.answer', addr: 't1' })).toEqual({ body: { markdown: '# Done\n\nAll **good**.' } });
		expect(await d.answer({}, { t: 'voice.answer', addr: 't2' })).toEqual({ body: { markdown: null } });
		expect(await d.answer({}, { t: 'voice.config' })).toEqual({ body: { speech: { profiles: [] }, secrets: { opper: 'k' } } });
		const entries = [
			{ kind: 'text', messageId: 'a', phase: 'commentary', text: 'Looking.' },
			{ kind: 'text', messageId: 'b', phase: 'final', text: ' The answer. ' },
			{ kind: 'text', messageId: 'c', phase: 'commentary', text: '  ' },
		];
		expect(lastFinalText({ entries } as never)).toBe('The answer.');
		expect(lastFinalText({ entries: entries.slice(0, 1) } as never)).toBe('Looking.');
		expect(lastFinalText(undefined)).toBeNull();
	});
});
