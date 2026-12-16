// The prompt queue on the host (ADR-0010) through the session service: a fake link, a real HerdrState,
// a fake hc (file.read, terminal.send) and a real queue file in a temp dir. The plugin's own tests hold
// the queue's rules; these hold what the host adds: v1's messages and rows, every link sees the same
// rows, rows go with no link connected, and the file brings them back after a restart.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakeClock, hostMessage, parseHostMessage, type HostBody, type HostMessage } from '@gjetr-live/protocol';
import type { FeatureMessage } from '@gjetr-live/engine';
import { HerdrState } from '@gjetr-live/herdr';
import type { ManagedCodex } from '../src/session/managed.ts';
import { QUEUE_FILE, RESTORED_IN_FLIGHT } from '../src/session/queue.ts';
import { createSessionService } from '../src/session/service.ts';

type FeatureBody = FeatureMessage extends infer M ? (M extends unknown ? Omit<M, 'v'> : never) : never;
type Row = { promptId: string; text: string; state: string; error?: string; by?: string };

const micro = async (n = 40) => {
	for (let i = 0; i < n; i++) await Promise.resolve();
};
const label = JSON.stringify({ v: 1, session: 'cs1', pid: 42, transcript: '/w/.claude/cs1.jsonl' });
const claude = (state: string) => ({ address: 't3', argv: ['claude'], cwd: '/w', state: 'live', labels: { 'obsidian-herdr.session': label }, status: { app: 'claude-code', state }, turn: 0, title: '', pid: 1, foreground: { pid: 42, cwd: '/w' } });
const userLine = (uuid: string, text: string) => JSON.stringify({ type: 'user', uuid, parentUuid: null, origin: { kind: 'human' }, message: { role: 'user', content: text }, timestamp: '2026-12-12T10:00:00Z', sessionId: 'cs1' });

function host(o: { state?: string; dir?: string; sendFails?: () => Error | null; sendWaits?: () => Promise<void> } = {}) {
	const dir = o.dir ?? mkdtempSync(join(tmpdir(), 'gjetr-queue-'));
	const clock = fakeClock(Date.parse('2026-12-12T12:00:00Z'));
	const herdr = new HerdrState();
	herdr.apply({ kind: 'snapshot', seq: 1, terminals: [claude(o.state ?? 'working')] });
	const file = [userLine('u1', 'hello')];
	const typed: Array<Record<string, unknown>> = [];
	const request = async <T>(method: string, params?: Record<string, unknown>): Promise<T> => {
		if (method === 'file.read') {
			const offset = Number(params?.offset ?? 1);
			if (offset > file.length && offset > 1) throw Object.assign(new Error(`offset ${offset}: the file has ${file.length} lines`), { kind: 'invalid_params' });
			const lines = file.slice(offset - 1);
			return { text: lines.map((l) => `${l}\n`).join(''), first: offset, last: offset + lines.length - 1, lines: file.length } as T;
		}
		if (method === 'terminal.send') {
			const fail = o.sendFails?.();
			if (fail) throw fail;
			typed.push({ ...params });
			await o.sendWaits?.();
		}
		return {} as T;
	};
	const svc = createSessionService({
		herdr, request, clock, hostId: 'h', queueDir: dir,
		connectCodex: async () => {
			throw new Error('no codex here');
		},
		managed: {} as ManagedCodex,
		settings: { get: () => ({ requireTap: false, parkAfterSec: 15 }), set: () => {} },
	});
	const step = async (ms = 200) => {
		await micro();
		clock.advance(ms);
		await micro();
	};
	const status = async (state: string) => {
		herdr.apply({ kind: 'event', event: { type: 'status', terminal: 't3', data: { status: { app: 'claude-code', state } } } as never });
		await step();
	};
	const link = (name: string) => {
		const inbox: HostMessage[] = [];
		const fs = svc.join({ device: { id: name, kind: 'phone', name }, features: new Set(['workspace', 'term', 'session', 'ui']), send: (b: HostBody) => inbox.push(parseHostMessage(JSON.parse(JSON.stringify(hostMessage(b))))!), sendBinary: () => {} });
		const send = async (m: FeatureBody) => {
			fs.message({ v: 1, ...m } as FeatureMessage);
			await step();
		};
		let key = '';
		const rows = (): Row[] => {
			let held: Row[] = [];
			for (const m of inbox) {
				if (m.t === 'session.snapshot') {
					key = m.sessionKey;
					held = m.rows;
				} else if (m.t === 'session.patch' && m.rows) held = m.rows;
			}
			return held;
		};
		const open = async () => {
			await send({ t: 'session.open', reqId: `open-${name}`, addr: 't3' });
			await step();
			rows();
		};
		const queue = (promptId: string, text: string) => send({ t: 'session.prompt', reqId: `q-${promptId}`, sessionKey: key, promptId, text, when: 'queue' });
		const act = (promptId: string, action: 'edit' | 'discard' | 'send-now' | 'retry' | 'send-anyway') => send({ t: 'session.queue', reqId: `${action}-${promptId}`, sessionKey: key, promptId, action });
		const reply = (reqId: string) => inbox.find((m) => (m.t === 'ack' || m.t === 'error') && m.reqId === reqId) as Extract<HostMessage, { t: 'ack' | 'error' }> | undefined;
		return { inbox, send, open, queue, act, rows, reply, key: () => key, close: () => fs.close() };
	};
	const onDisk = () => JSON.parse(readFileSync(join(dir, QUEUE_FILE), 'utf8')) as { queues: Record<string, Array<{ promptId: string; text: string; sending: boolean }>> };
	return { dir, clock, svc, typed, step, status, link, onDisk, file };
}

describe('the prompt queue on the host', () => {
	it('holds a prompt while the agent works and sends it when the turn ends', async () => {
		const h = host();
		const phone = h.link('phone');
		await phone.open();
		await phone.queue('p1', 'run the tests');
		expect(phone.reply('q-p1')?.t).toBe('ack');
		expect(phone.rows()).toMatchObject([{ promptId: 'p1', text: 'run the tests', state: 'queued', by: 'phone' }]);
		expect(h.typed).toEqual([]);
		await h.status('idle');
		expect(h.typed).toEqual([{ terminal: 't3', text: 'run the tests', if: 'idle' }]);
		// Handed over: the queue lets it go, and the row is the sent prompt until its words land.
		expect(phone.rows()).toMatchObject([{ promptId: 'p1', state: 'sent' }]);
		expect(h.onDisk().queues).toEqual({});
	});

	it('sends at once when the agent is at rest', async () => {
		const h = host({ state: 'idle' });
		const phone = h.link('phone');
		await phone.open();
		await phone.queue('p1', 'hello again');
		expect(h.typed).toEqual([{ terminal: 't3', text: 'hello again', if: 'idle' }]);
	});

	it('sends one row per turn, oldest first', async () => {
		const h = host();
		const phone = h.link('phone');
		await phone.open();
		await phone.queue('p1', 'first');
		await phone.queue('p2', 'second');
		await h.status('done');
		expect(h.typed.map((t) => t.text)).toEqual(['first']);
		expect(phone.rows().filter((r) => r.state === 'queued').map((r) => r.promptId)).toEqual(['p2']);
		await h.status('working');
		expect(h.typed.map((t) => t.text)).toEqual(['first']);
		await h.status('idle');
		expect(h.typed.map((t) => t.text)).toEqual(['first', 'second']);
	});

	it('shows the same rows on every link, and takes edit and discard from any of them', async () => {
		const h = host();
		const phone = h.link('phone');
		const tablet = h.link('tablet');
		await phone.open();
		await tablet.open();
		await phone.queue('p1', 'one');
		await phone.queue('p2', 'two');
		await phone.queue('p3', 'three');
		expect(tablet.rows().map((r) => [r.promptId, r.state, r.by])).toEqual([['p1', 'queued', 'phone'], ['p2', 'queued', 'phone'], ['p3', 'queued', 'phone']]);
		await tablet.act('p2', 'discard');
		expect(tablet.reply('discard-p2')?.t).toBe('ack');
		// Edit takes the row out; the device that edits puts its words back in the box.
		await tablet.act('p1', 'edit');
		expect(phone.rows().map((r) => r.promptId)).toEqual(['p3']);
		await tablet.act('p1', 'discard');
		expect(tablet.reply('discard-p1')).toMatchObject({ t: 'error', code: 'stale' });
		await h.status('idle');
		expect(h.typed.map((t) => t.text)).toEqual(['three']);
	});

	it('sends a row now, into the running turn, and refuses while the agent waits on an answer', async () => {
		const h = host();
		const phone = h.link('phone');
		await phone.open();
		await phone.queue('p1', 'one');
		await phone.queue('p2', 'two');
		await phone.act('p2', 'send-now');
		expect(phone.reply('send-now-p2')?.t).toBe('ack');
		expect(h.typed).toEqual([{ terminal: 't3', text: 'two' }]);
		expect(phone.rows().filter((r) => r.state === 'queued').map((r) => r.promptId)).toEqual(['p1']);
		await h.status('blocked');
		await phone.act('p1', 'send-now');
		expect(phone.reply('send-now-p1')).toMatchObject({ t: 'error', code: 'blocked' });
		expect(h.typed).toHaveLength(1);
	});

	it('goes on with no link connected', async () => {
		const h = host();
		const phone = h.link('phone');
		await phone.open();
		await phone.queue('p1', 'while you sleep');
		phone.close();
		// Past the linger a closed session is dropped after; the queue keeps its agent's session.
		await h.step(60_000);
		await h.status('idle');
		expect(h.typed.map((t) => t.text)).toEqual(['while you sleep']);
		expect(h.onDisk().queues).toEqual({});
	});

	it('keeps a failed row with its error, out of the order, until it is sent again', async () => {
		let fail: Error | null = new Error('the core is not connected');
		const h = host({ sendFails: () => fail });
		const phone = h.link('phone');
		await phone.open();
		await phone.queue('p1', 'one');
		await phone.queue('p2', 'two');
		await h.status('idle');
		expect(phone.rows().map((r) => [r.promptId, r.state, r.error])).toEqual([['p1', 'failed', 'the core is not connected'], ['p2', 'queued', undefined]]);
		fail = null;
		await phone.act('p1', 'retry');
		expect(phone.reply('retry-p1')?.t).toBe('ack');
		expect(h.typed.map((t) => t.text)).toEqual(['one']);
	});

	// The phone lost the ack and sends the same prompt again (U100) after the agent got the first.
	it('acks a prompt it has already handed over and does not send it twice', async () => {
		const h = host({ state: 'idle' });
		const phone = h.link('phone');
		await phone.open();
		await phone.queue('p1', 'one');
		expect(h.typed.map((t) => t.text)).toEqual(['one']);
		h.file.push(userLine('u2', 'one'));
		await h.status('working');
		await h.status('idle');
		expect(phone.rows()).toEqual([]);
		await phone.send({ t: 'session.prompt', reqId: 'again', sessionKey: phone.key(), promptId: 'p1', text: 'one', when: 'queue' });
		await h.status('idle');
		expect(phone.reply('again')?.t).toBe('ack');
		expect(phone.rows()).toEqual([]);
		expect(h.typed.map((t) => t.text)).toEqual(['one']);
		// The same for a prompt sent directly.
		await phone.send({ t: 'session.prompt', reqId: 'd1', sessionKey: phone.key(), promptId: 'p2', text: 'two', when: 'now' });
		await phone.send({ t: 'session.prompt', reqId: 'd2', sessionKey: phone.key(), promptId: 'p2', text: 'two', when: 'now' });
		expect([phone.reply('d1')?.t, phone.reply('d2')?.t]).toEqual(['ack', 'ack']);
		expect(h.typed.map((t) => t.text)).toEqual(['one', 'two']);
	});

	it('acks a repeated prompt while the first is still on its way to the agent', async () => {
		let answer = (): void => {};
		const h = host({ state: 'idle', sendWaits: () => new Promise<void>((r) => (answer = r)) });
		const phone = h.link('phone');
		await phone.open();
		await phone.queue('p1', 'one');
		await phone.send({ t: 'session.prompt', reqId: 'again', sessionKey: phone.key(), promptId: 'p1', text: 'one', when: 'queue' });
		expect(phone.reply('again')?.t).toBe('ack');
		answer();
		await h.step();
		expect(h.typed.map((t) => t.text)).toEqual(['one']);
		expect(phone.rows().filter((r) => r.promptId === 'p1')).toHaveLength(1);
	});

	// hc refuses a send with `if: idle` when the agent started working since its status was read: nothing
	// was typed, so the row waits for the next turn's end like any held row.
	it('holds a row back when the agent started working just as it was sent', async () => {
		let fail: Error | null = Object.assign(new Error('terminal t3 is working, not idle'), { kind: 'status_mismatch' });
		const h = host({ sendFails: () => fail });
		const phone = h.link('phone');
		await phone.open();
		await phone.queue('p1', 'one');
		await h.status('idle');
		expect(h.typed).toEqual([]);
		expect(phone.rows()).toMatchObject([{ promptId: 'p1', state: 'queued' }]);
		fail = null;
		await h.status('working');
		await h.status('idle');
		expect(h.typed.map((t) => t.text)).toEqual(['one']);
	});

	// A send whose answer never came may have been typed: the row says so and is never typed again by itself.
	it('marks a row unconfirmed when hc took the send and did not answer', async () => {
		let fail: Error | null = Object.assign(new Error('herdr-core did not answer terminal.send within 30 s'), { kind: 'timeout' });
		const h = host({ sendFails: () => fail });
		const phone = h.link('phone');
		await phone.open();
		await phone.queue('p1', 'one');
		await h.status('idle');
		expect(phone.rows()).toMatchObject([{ promptId: 'p1', state: 'unconfirmed' }]);
		fail = null;
		await h.status('working');
		await h.status('idle');
		expect(h.typed).toEqual([]);
	});

	// The turn's prompt is the plugin's reading of it: without the image marker (finding reducer-comparison,
	// C11), and Claude's own queue is matched on its exact words (C19). The row is matched on its words with
	// markers and spacing aside, so it goes when the turn is there: once, and it does not come back.
	it('takes a sent prompt\'s row away exactly once, when its turn appears', async () => {
		const h = host();
		const phone = h.link('phone');
		await phone.open();
		await phone.queue('p1', 'look at  [Image #1] this');
		await h.status('idle');
		expect(h.typed.map((t) => t.text)).toEqual(['look at  [Image #1] this']);
		expect(phone.rows()).toMatchObject([{ promptId: 'p1', state: 'sent' }]);
		// Claude takes it into its own queue, then starts the turn with it.
		const op = (operation: string, content?: string) => JSON.stringify({ type: 'queue-operation', operation, ...(content ? { content } : {}), timestamp: '2026-12-12T12:00:01Z', sessionId: 'cs1' });
		h.file.push(op('enqueue', 'look at [Image #1] this'));
		await h.status('working');
		await h.step();
		expect(phone.rows().some((r) => r.promptId === 'p1')).toBe(true);
		h.file.push(op('dequeue'), JSON.stringify({ type: 'user', uuid: 'u2', parentUuid: 'u1', origin: { kind: 'human' }, message: { role: 'user', content: [{ type: 'text', text: 'look at [Image #1] this' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }] }, timestamp: '2026-12-12T12:00:02Z', sessionId: 'cs1' }));
		await h.status('working');
		await h.step();
		h.file.push(JSON.stringify({ type: 'assistant', uuid: 'a2', parentUuid: 'u2', message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'seen' }] }, timestamp: '2026-12-12T12:00:03Z', sessionId: 'cs1' }));
		await h.status('idle');
		await h.step();
		// Every frame's rows, in order: p1 is there, then it is not, and that is the only change.
		const there: boolean[] = [];
		let turns: string[] = [];
		for (const m of phone.inbox) {
			if (m.t === 'session.snapshot' || (m.t === 'session.patch' && m.rows)) there.push((m.rows ?? []).some((r) => r.promptId === 'p1'));
			if (m.t === 'session.snapshot') turns = m.turns.map((t) => t.prompt?.text ?? '');
			else if (m.t === 'session.patch') for (const t of m.turns ?? []) if ('full' in t && !turns.includes(t.full.prompt?.text ?? '')) turns.push(t.full.prompt?.text ?? '');
		}
		const changes = there.filter((v, i) => i > 0 && v !== there[i - 1]);
		expect(there.at(-1)).toBe(false);
		expect(changes).toEqual([true, false]);
		expect(phone.rows()).toEqual([]);
		expect(turns.at(-1)).toBe('look at  this');
	});

	it('brings queued prompts back after a restart, and sends them with no link', async () => {
		const first = host();
		const phone = first.link('phone');
		await phone.open();
		await phone.queue('p1', 'kept');
		await phone.queue('p2', 'kept too');
		expect(first.onDisk().queues.t3!.map((r) => r.promptId)).toEqual(['p1', 'p2']);
		first.svc.close();

		const second = host({ dir: first.dir });
		const tablet = second.link('tablet');
		await tablet.open();
		expect(tablet.rows().map((r) => [r.promptId, r.text, r.state, r.by])).toEqual([['p1', 'kept', 'queued', 'phone'], ['p2', 'kept too', 'queued', 'phone']]);
		tablet.close();
		await second.status('idle');
		expect(second.typed.map((t) => t.text)).toEqual(['kept']);
	});

	it('does not send again by itself a row that was on its way when the host stopped', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'gjetr-queue-'));
		writeFileSync(join(dir, QUEUE_FILE), JSON.stringify({ v: 1, queues: { t3: [{ promptId: 'p1', text: 'half sent', by: 'phone', at: '2026-12-12T11:59:00.000Z', error: null, sending: true }] } }));
		const h = host({ dir, state: 'idle' });
		const phone = h.link('phone');
		await phone.open();
		expect(phone.rows()).toMatchObject([{ promptId: 'p1', state: 'failed', error: RESTORED_IN_FLIGHT }]);
		expect(h.typed).toEqual([]);
		await phone.act('p1', 'send-now');
		expect(h.typed.map((t) => t.text)).toEqual(['half sent']);
	});

	it('refuses the queue on a host without one', async () => {
		const clock = fakeClock(0);
		const herdr = new HerdrState();
		herdr.apply({ kind: 'snapshot', seq: 1, terminals: [claude('working')] });
		const svc = createSessionService({
			herdr, clock, hostId: 'h', request: async <T>() => ({ text: '', first: 1, last: 0, lines: 0 }) as T,
			connectCodex: async () => {
				throw new Error('no codex here');
			},
			managed: {} as ManagedCodex,
			settings: { get: () => ({ requireTap: false, parkAfterSec: 15 }), set: () => {} },
		});
		const inbox: HostBody[] = [];
		const fs = svc.join({ device: { id: 'p', kind: 'phone', name: 'p' }, features: new Set(['session']), send: (b: HostBody) => inbox.push(b), sendBinary: () => {} });
		fs.message({ v: 1, t: 'session.open', reqId: 'o', addr: 't3' } as FeatureMessage);
		await micro();
		clock.advance(500);
		await micro();
		const key = (inbox.find((m) => m.t === 'session.snapshot') as { sessionKey: string }).sessionKey;
		fs.message({ v: 1, t: 'session.prompt', reqId: 'q', sessionKey: key, promptId: 'p1', text: 'x', when: 'queue' } as FeatureMessage);
		await micro();
		expect(inbox.find((m) => m.t === 'error')).toMatchObject({ reqId: 'q', code: 'unsupported' });
	});
});
