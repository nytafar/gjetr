// A prompt's way from taken on to landed, held through the wire: what the two files say at every point a host
// can stop, what the next host makes of them, two ways of sending that meet, and what a user does with a row
// that is not in the queue. agentSend.test.ts has `agent.send` by itself, sessionQueue.test.ts the queue.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LEDGER_FILE, RESTARTED } from '../src/session/ledger.ts';
import { QUEUE_FILE, RESTORED_IN_FLIGHT, type QueueAction } from '../src/session/queue.ts';
import { REPEAT_LEAST_MS, ROW_LAND_MS, SEND_ANSWER_MS } from '../src/session/prompts.ts';
import { agentHost, ended, newTranscript, said, type Handler } from './agentHost.ts';
import { world } from './startWorld.ts';
import { filesWritten, forgetFiles, moments } from './stateFiles.ts';

vi.mock('node:fs', async (real) => (await import('./stateFiles.ts')).recorded(await real()));
beforeEach(() => {
	newTranscript();
	forgetFiles();
});

type Host = ReturnType<typeof agentHost>;
const KEY = 'claude:cs1';

/** hc's answer to a send, when the send fails: `finished` typed nothing, `timeout` may have. */
const fails = (kind: 'finished' | 'timeout', message: string): Handler => (m) => {
	if (m === 'terminal.send') throw Object.assign(new Error(message), { kind });
	return undefined;
};

/** hc holds each send until the test answers it, oldest first. */
function held() {
	const waiting: Array<{ resolve(r: unknown): void; reject(e: unknown): void }> = [];
	const hc: Handler = (m) => (m === 'terminal.send' ? new Promise((resolve, reject) => waiting.push({ resolve, reject })) : undefined);
	return { hc, answer: () => waiting.shift()!.resolve({}), refuse: () => waiting.shift()!.reject(Object.assign(new Error('the core said no'), { kind: 'finished' })) };
}

/** A phone that follows the session. */
async function follow(h: Host) {
	const phone = h.link('phone', 'phone');
	phone.open('t3');
	await h.settle();
	let n = 0;
	/** What it is answered: `ack`, an error's code, or null while it waits. */
	const ask = (m: Record<string, unknown>) => {
		const reqId = `r${++n}`;
		phone.deliver({ sessionKey: KEY, reqId, ...m } as never);
		return () => {
			const r = phone.inbox.find((x) => 'reqId' in x && x.reqId === reqId);
			return !r ? null : r.t === 'error' ? r.code : r.t;
		};
	};
	return {
		prompt: (promptId: string, text: string, when: 'now' | 'steer' | 'queue' = 'now') => ask({ t: 'session.prompt', promptId, text, when }),
		act: async (promptId: string, action: QueueAction) => {
			const answer = ask({ t: 'session.queue', promptId, action });
			await h.settle();
			return answer();
		},
		rows: () => phone.held().rows.map((r) => [r.promptId, r.state]),
		session: () => phone.held().sessionKey,
	};
}

const ledgerOf = (h: Host) => (JSON.parse(readFileSync(join(h.dir, LEDGER_FILE), 'utf8')) as { sent: Array<{ promptId: string; state: string }> }).sent.map((e) => [e.promptId, e.state]);

describe('a host that stops at any point of a prompt’s way', () => {
	/**
	 * By what the two files say of the prompt then: whether the next host sends it by itself, its receipt there,
	 * and whether its client's repeat of it is typed. Never typed is `alone` and `again` both false.
	 */
	const NEXT: Record<string, { alone?: true; receipt: string; again?: true }> = {
		// Nothing was typed, and the client is told so: it may ask again.
		claimed: { receipt: 'not-sent unavailable', again: true },
		// Noted as queued, but the queue never got it, or it was taken out of it.
		queued: { receipt: 'not-sent removed', again: true },
		refused: { receipt: 'not-sent', again: true },
		// The queue has it, and goes on.
		'queued, held': { alone: true, receipt: 'handed-over' },
		// The queue had begun: it is the user's to send now.
		'queued, sending': { receipt: 'not-sent unavailable' },
		'queued, failed': { receipt: 'not-sent unavailable' },
		// The agent may have it, or has it.
		sending: { receipt: 'unknown' },
		'sending, sending': { receipt: 'unknown' },
		unconfirmed: { receipt: 'unknown' },
		'unconfirmed, sending': { receipt: 'unknown' },
		'unconfirmed, unconfirmed': { receipt: 'unknown' },
		sent: { receipt: 'handed-over' },
		'sent, sending': { receipt: 'handed-over' },
	};

	/** What the files say of `p1`: its state in the ledger, and its row's in the queue when it has one. */
	const saysOf = (disk: Record<string, string>): string => {
		const e = (JSON.parse(disk[LEDGER_FILE]!) as { sent: Array<{ promptId: string; state: string }> }).sent.find((x) => x.promptId === 'p1')!;
		const row = (JSON.parse(disk[QUEUE_FILE] ?? '{"queues":{}}') as { queues: Record<string, Array<{ error: string | null; unconfirmed?: string; sending: boolean }>> }).queues.t3?.[0];
		return row ? `${e.state}, ${row.unconfirmed ? 'unconfirmed' : row.error ? 'failed' : row.sending ? 'sending' : 'held'}` : e.state;
	};

	const send = async (h: Host, more = {}) => (await h.link().send('p1', 'deploy', more), h);
	const drained = async (h: Host) => (await send(h), await h.status('idle'), h);

	it.each<[string, () => Promise<Host>, string[]]>([
		['sent at rest', () => send(agentHost()), ['claimed', 'sending', 'sent']],
		['refused', () => send(agentHost({ state: 'blocked' }), { when: 'now' }), ['claimed', 'sending', 'refused']],
		['never answered', () => send(agentHost({ hc: fails('timeout', 'no answer') })), ['claimed', 'sending', 'unconfirmed']],
		['queued, then sent', () => drained(agentHost({ state: 'working' })), ['claimed', 'queued', 'queued, held', 'queued, sending', 'sending, sending', 'sent, sending', 'sent']],
		['queued, then refused', () => drained(agentHost({ state: 'working', hc: fails('finished', 'gone') })), ['claimed', 'queued', 'queued, held', 'queued, sending', 'sending, sending', 'queued, sending', 'queued, failed']],
		['queued, then never answered', () => drained(agentHost({ state: 'working', hc: fails('timeout', 'no answer') })), ['claimed', 'queued', 'queued, held', 'queued, sending', 'sending, sending', 'unconfirmed, sending', 'unconfirmed, unconfirmed']],
		['queued, then taken out', async () => {
			const h = await send(agentHost({ state: 'working' }));
			await (await follow(h)).act('p1', 'discard');
			return h;
		}, ['claimed', 'queued', 'queued, held', 'queued', 'refused']],
		['typed in the app', async () => {
			const h = agentHost();
			(await follow(h)).prompt('p1', 'deploy');
			await h.settle();
			return h;
		}, ['sending', 'sent']],
	])('%s', async (_, run, says) => {
		const file = [...(await run()).file];
		const stops = moments();
		expect(stops.map(saysOf)).toEqual(says);
		for (const [i, disk] of stops.entries()) {
			const dir = mkdtempSync(join(tmpdir(), 'gjetr-stopped-'));
			for (const [name, text] of Object.entries(disk)) writeFileSync(join(dir, name), text);
			const next = agentHost({ dir, file: [...file] });
			await next.settle();
			const { alone, receipt, again } = NEXT[says[i]!]!;
			expect(next.typed(), says[i]).toEqual(alone ? ['deploy'] : []);
			const c = next.link();
			const r = await c.receipt('p1');
			expect(`${r.state} ${r.code ?? ''}`, says[i]).toMatch(new RegExp(`^${receipt}`));
			await c.send('p1', 'deploy');
			// The same words under an id of their own are the same prompt, whatever became of it.
			expect(await c.send('p2', 'deploy'), says[i]).toMatchObject({ repeatOf: 'p1' });
			expect(next.typed(), says[i]).toEqual(alone || again ? ['deploy'] : []);
		}
	});

	it('reads the files as they have always been written, and writes them so', async () => {
		const at = '2026-12-12T11:59:00.000Z';
		const words = (text: string, sum: string) => ({ hash: sum, text, chars: text.length, sum });
		const e = (promptId: string, state: string, more: Record<string, unknown> = {}) => ({ promptId, agent: 't3', addr: 't3', state, ...words(promptId, `hash-of-${promptId}`), at, ...more });
		const mark = { turn: 'u1', steers: 0, running: false, at: '2026-12-12T10:00:06.000Z' };
		const dir = mkdtempSync(join(tmpdir(), 'gjetr-stopped-'));
		const sent = [
			e('claimed', 'claimed', { once: true }), e('queued', 'queued', { once: true }), e('gone', 'queued'), e('sending', 'sending', { mark, once: true }),
			e('sent', 'sent', { mark, started: true }), e('landed', 'sent', { mark, landed: 'u1' }), e('unconfirmed', 'unconfirmed', { mark, error: 'no answer' }),
			e('refused', 'refused', { code: 'blocked', error: 'The agent is waiting on an answer.' }), e('repeat', 'repeat', { once: true, repeatOf: 'sent' }), e('orphan', 'repeat', { repeatOf: 'forgotten' }),
		];
		writeFileSync(join(dir, LEDGER_FILE), JSON.stringify({ v: 1, sent, starts: [{ startId: 's1', what: 'w', at }, { startId: 's2', what: 'w', at, addr: 't7' }] }));
		writeFileSync(join(dir, QUEUE_FILE), JSON.stringify({ v: 1, queues: { t3: [{ promptId: 'queued', by: 'phone', at, text: 'queued', error: null, sending: false }, { promptId: 'row', at, text: 'row', error: null, sending: true }] } }));
		const h = agentHost({ dir, state: 'working' });
		const c = h.link();
		const receipts: Record<string, unknown> = {};
		for (const { promptId } of sent) {
			const { state, code, reason, repeatOf } = await c.receipt(promptId);
			receipts[promptId] = [state, ...(code ? [code] : []), ...(reason ? [reason] : []), ...(repeatOf ? [`repeat of ${repeatOf}`] : [])];
		}
		expect(receipts).toEqual({
			claimed: ['not-sent', 'unavailable', 'The host restarted before it was sent.'],
			queued: ['queued'],
			gone: ['not-sent', 'removed', 'It was taken out of the queue.'],
			sending: ['unknown', RESTARTED],
			sent: ['handed-over'],
			landed: ['landed'],
			unconfirmed: ['unknown', 'no answer'],
			refused: ['not-sent', 'blocked', 'The agent is waiting on an answer.'],
			repeat: ['handed-over', 'repeat of sent'],
			orphan: ['unknown', 'It repeated an earlier prompt that is no longer remembered.', 'repeat of forgotten'],
		});
		expect(c.error(await c.receipt('s1'))).toBe('start-unknown');
		expect(c.error(await c.receipt('s2'))).toBe('unknown-prompt');
		// Oldest first, and a row the ledger does not know after those it does.
		const page = await c.ask<{ messages: Array<{ promptId: string; state: string; reason?: string }> }>({ t: 'agent.read', addr: 't3', turns: 1 });
		expect(page.messages.map((m) => [m.promptId, m.state])).toEqual([['queued', 'queued'], ['sending', 'unknown'], ['sent', 'handed-over'], ['unconfirmed', 'unknown'], ['row', 'not-sent']]);
		expect(page.messages.at(-1)!.reason).toBe(RESTORED_IN_FLIGHT);
		expect(filesWritten()).toMatchSnapshot();
	});
});

describe('on disk before it is typed', () => {
	/** The ledger as it is when hc is asked to type, by promptId. */
	const seen = (at: string[][]): { hc: Handler; dir: string } => {
		const dir = mkdtempSync(join(tmpdir(), 'gjetr-agent-'));
		return { dir, hc: (m) => void (m === 'terminal.send' && at.push(...(JSON.parse(readFileSync(join(dir, LEDGER_FILE), 'utf8')) as { sent: Array<{ promptId: string; state: string }> }).sent.map((e) => [e.promptId, e.state]))) };
	};

	it('is a prompt by either way, and one the queue sends at once', async () => {
		const at: string[][] = [];
		const h = agentHost(seen(at));
		await h.link().send('p1', 'one');
		const phone = await follow(h);
		phone.prompt('p2', 'two');
		await h.settle();
		phone.prompt('p3', 'three', 'queue');
		// At rest the queue has begun to send it before the request returns.
		expect((JSON.parse(readFileSync(join(h.dir, QUEUE_FILE), 'utf8')) as { queues: unknown }).queues).toMatchObject({ t3: [{ promptId: 'p3', sending: true }] });
		await h.settle();
		expect(at).toEqual([['p1', 'sending'], ['p1', 'sent'], ['p2', 'sending'], ['p1', 'sent'], ['p2', 'sent'], ['p3', 'sending']]);
	});
});

describe('the same words by session.prompt and agent.send at the same time', () => {
	it('are typed once when session.prompt came first, and the other is a repeat of it', async () => {
		const hc = held();
		const h = agentHost(hc);
		const phone = await follow(h);
		const c = h.link();
		const typed = phone.prompt('x1', 'deploy');
		const sent = c.post({ t: 'agent.send', addr: 't3', promptId: 'p1', text: 'deploy', when: 'queue' });
		await h.settle();
		expect(h.typed()).toEqual(['deploy']);
		// It does not wait for the app's own send, as it would for another agent.send.
		expect(sent()).toMatchObject({ promptId: 'p1', repeatOf: 'x1', state: 'unknown', reason: 'It is still being handed over.' });
		expect(typed()).toBeNull();
		hc.answer();
		await h.settle();
		expect(typed()).toBe('ack');
		expect(await c.receipt('p1')).toMatchObject({ repeatOf: 'x1', state: 'handed-over' });
		expect(ledgerOf(h)).toEqual([['x1', 'sent'], ['p1', 'repeat']]);
		expect(filesWritten()).toMatchSnapshot();
	});

	it('are not typed by agent.send when the session.prompt it repeated is then refused', async () => {
		const hc = held();
		const h = agentHost(hc);
		const phone = await follow(h);
		const c = h.link();
		const typed = phone.prompt('x1', 'deploy');
		c.post({ t: 'agent.send', addr: 't3', promptId: 'p1', text: 'deploy', when: 'queue' });
		await h.settle();
		hc.refuse();
		await h.settle();
		expect(typed()).toBe('unavailable');
		expect(await c.receipt('p1')).toMatchObject({ repeatOf: 'x1', state: 'not-sent', reason: 'the core said no' });
		expect(h.typed()).toEqual(['deploy']);
	});

	it('are typed twice when agent.send came first: what the user types in the app always goes', async () => {
		const hc = held();
		const h = agentHost(hc);
		const phone = await follow(h);
		const c = h.link();
		const sent = c.post({ t: 'agent.send', addr: 't3', promptId: 'p1', text: 'deploy', when: 'queue' });
		const typed = phone.prompt('x1', 'deploy');
		await h.settle();
		expect(h.typed()).toEqual(['deploy', 'deploy']);
		hc.answer();
		hc.answer();
		await h.settle();
		expect(sent()).toMatchObject({ state: 'handed-over' });
		expect(sent()).not.toHaveProperty('repeatOf');
		expect(typed()).toBe('ack');
		expect(filesWritten()).toMatchSnapshot();
	});

	it('are one prompt under one promptId, whichever came first', async () => {
		for (const first of ['session.prompt', 'agent.send']) {
			const hc = held();
			const h = agentHost(hc);
			const phone = await follow(h);
			const send = () => h.link('chat').post({ t: 'agent.send', addr: 't3', promptId: 'p1', text: 'deploy', when: 'queue' });
			const [typed, sent] = first === 'agent.send' ? [undefined, send()] : [phone.prompt('p1', 'deploy'), undefined];
			await h.settle();
			const [other, late] = [typed ?? phone.prompt('p1', 'deploy'), sent ?? send()];
			await h.settle();
			expect(h.typed(), first).toEqual(['deploy']);
			// The app's repeat is acked at once; agent.send's own waits for its send, and says so of the app's.
			expect(other(), first).toBe(first === 'agent.send' ? 'ack' : null);
			if (first === 'agent.send') expect(late(), first).toBeUndefined();
			else expect(late(), first).toMatchObject({ state: 'unknown', reason: 'It is still being handed over.' });
			hc.answer();
			await h.settle();
			expect(other(), first).toBe('ack');
			expect(late(), first).toMatchObject({ promptId: 'p1' });
			expect(await h.link('chat2').receipt('p1'), first).toMatchObject({ state: 'handed-over' });
			expect(h.typed(), first).toEqual(['deploy']);
		}
	});
});

describe('the row of a prompt that was sent', () => {
	it('goes after its time to land when the conversation never shows the prompt', async () => {
		const h = agentHost();
		const phone = await follow(h);
		phone.prompt('x1', '/compact');
		await h.settle();
		await h.step(ROW_LAND_MS - 5000);
		expect(phone.rows()).toEqual([['x1', 'sent']]);
		await h.step(5000);
		await h.settle();
		expect(phone.rows()).toEqual([]);
		// What is known of the prompt is not the row's.
		expect(await h.link().receipt('x1')).toMatchObject({ state: 'handed-over' });
	});

	it('stays and says so when the prompt never shows up, until it does', async () => {
		const h = agentHost();
		const phone = await follow(h);
		phone.prompt('x1', 'deploy it');
		await h.settle();
		await h.step(ROW_LAND_MS);
		await h.settle();
		expect(phone.rows()).toEqual([['x1', 'unconfirmed']]);
		await h.grow(said('deploy it'));
		expect(phone.rows()).toEqual([]);
	});

	it('goes while Claude holds the prompt in its own queue, which shows it', async () => {
		const h = agentHost();
		const phone = await follow(h);
		phone.prompt('x1', 'deploy it');
		await h.settle();
		await h.grow(JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: '2026-12-12T12:00:01Z', content: 'deploy it' }));
		await h.step(ROW_LAND_MS);
		await h.settle();
		expect(phone.rows().filter(([id]) => id === 'x1')).toEqual([]);
	});

	it('goes along to the agent’s next session, and has the whole time to land there', async () => {
		const h = agentHost();
		const phone = await follow(h);
		phone.prompt('x1', '/clear');
		await h.settle();
		await h.step(ROW_LAND_MS - 5000);
		const label = JSON.stringify({ v: 1, session: 'cs2', pid: 42, transcript: '/w/.claude/cs2.jsonl' });
		h.herdr.apply({ kind: 'event', event: { type: 'labels', terminal: 't3', data: { labels: { 'obsidian-herdr.session': label } } } as never });
		await h.settle();
		expect([phone.session(), phone.rows()]).toEqual(['claude:cs2', [['x1', 'sent']]]);
		await h.step(ROW_LAND_MS - 5000);
		expect(phone.rows()).toEqual([['x1', 'sent']]);
		await h.step(5000);
		await h.settle();
		expect(phone.rows()).toEqual([]);
	});
});

describe('a prompt found to be a repeat', () => {
	it('stays one when its id is asked for again, also when the words by now would be meant anew, unless it is said to go', async () => {
		const h = agentHost();
		const c = h.link();
		await c.send('p1', 'deploy');
		expect(await c.send('p2', 'deploy')).toMatchObject({ repeatOf: 'p1' });
		await h.grow(said('deploy'), ended());
		await h.step(REPEAT_LEAST_MS);
		expect(await c.send('p2', 'deploy')).toMatchObject({ repeatOf: 'p1', state: 'landed' });
		expect(h.typed()).toEqual(['deploy']);
		expect(await c.send('p2', 'deploy', { allowRepeat: true })).toMatchObject({ promptId: 'p2', state: 'handed-over' });
		expect(h.typed()).toEqual(['deploy', 'deploy']);
		// Without it an id of its own is a prompt of its own by now.
		await h.grow(said('deploy'), ended());
		await h.step(REPEAT_LEAST_MS);
		expect(await c.send('p3', 'deploy')).not.toHaveProperty('repeatOf');
		expect(h.typed()).toHaveLength(3);
	});
});

describe('session.queue on a prompt the queue does not hold', () => {
	/** One typed in the app that hc never answered: its row stays, not confirmed. */
	async function unconfirmed(text = 'deploy') {
		const o = { fail: true };
		const h = agentHost({ hc: (m, p) => (o.fail ? fails('timeout', 'no answer')(m, p) : undefined) });
		const phone = await follow(h);
		const answer = phone.prompt('x1', text);
		await h.settle();
		expect(answer()).toBe('ack');
		expect(phone.rows()).toEqual([['x1', 'unconfirmed']]);
		return { h, phone, o };
	}

	it('retry leaves the row until the conversation shows the prompt, and types nothing', async () => {
		const { h, phone } = await unconfirmed();
		expect(await phone.act('x1', 'retry')).toBe('ack');
		await h.step(ROW_LAND_MS);
		expect(phone.rows()).toEqual([['x1', 'unconfirmed']]);
		await h.grow(said('deploy'));
		expect(phone.rows()).toEqual([]);
		expect(await phone.act('x1', 'retry')).toBe('stale');
		expect(h.typed()).toEqual(['deploy']);
	});

	it.each(['discard', 'edit'] as const)('%s takes the row away, and what is known of the prompt stays', async (action) => {
		const { h, phone } = await unconfirmed();
		expect(await phone.act('x1', action)).toBe('ack');
		expect(phone.rows()).toEqual([]);
		expect(await phone.act('x1', action)).toBe('stale');
		expect(await h.link().receipt('x1')).toMatchObject({ state: 'unknown', reason: 'no answer' });
		// The app repeating it is still not typed again.
		expect(phone.prompt('x1', 'deploy')()).toBe('ack');
		await h.settle();
		expect(h.typed()).toEqual(['deploy']);
	});

	it.each(['send-anyway', 'send-now'] as const)('%s types it again, and either one there is the prompt', async (action) => {
		const { h, phone, o } = await unconfirmed();
		o.fail = false;
		await h.step(60_000);
		expect(await phone.act('x1', action)).toBe('ack');
		expect(h.typed()).toEqual(['deploy', 'deploy']);
		expect(phone.rows()).toEqual([['x1', 'sent']]);
		expect(ledgerOf(h)).toEqual([['x1', 'sent']]);
		await h.grow(said('deploy'), ended());
		expect(phone.rows()).toEqual([]);
		expect(await h.link().receipt('x1')).toMatchObject({ state: 'landed' });
		expect(filesWritten()).toMatchSnapshot();
	});

	it('send-anyway refused leaves the row, and what was known of the prompt, as they were', async () => {
		const { h, phone } = await unconfirmed();
		await h.status('blocked');
		expect(await phone.act('x1', 'send-anyway')).toBe('blocked');
		expect(await h.link().receipt('x1')).toMatchObject({ state: 'unknown', reason: 'no answer' });
		expect(phone.rows()).toEqual([['x1', 'unconfirmed']]);
		expect(h.typed()).toEqual(['deploy']);
		expect(filesWritten()).toMatchSnapshot();
	});

	it('send-anyway of one too long to be whole in its row is refused', async () => {
		const { h, phone } = await unconfirmed('long '.repeat(20_000));
		expect(await phone.act('x1', 'send-anyway')).toBe('unsupported');
		expect(h.typed()).toHaveLength(1);
	});

	it('any of them is stale for one that was sent, or that nobody sent', async () => {
		const h = agentHost();
		const phone = await follow(h);
		phone.prompt('x1', 'deploy');
		await h.settle();
		expect(phone.rows()).toEqual([['x1', 'sent']]);
		for (const id of ['x1', 'nope']) for (const action of ['retry', 'discard', 'edit', 'send-now', 'send-anyway'] as const) expect(await phone.act(id, action), `${action} ${id}`).toBe('stale');
		expect(h.typed()).toEqual(['deploy']);
	});
});

describe('the first message of a managed Codex', () => {
	const ask = { agent: 'codex', prompt: 'write the tests', startId: 's1' };
	/** What was asked for has the test's own folder in it. */
	const written = () => filesWritten().replace(/"what":"[^"]*"/g, '"what":"…"');

	it('is on disk from before its server listens, and its start from before hc is asked', async () => {
		const w = world();
		w.o.refuseConnects = 2;
		expect(await w.host().start(ask)).toMatchObject({ message: { state: 'handed-over' } });
		expect(written()).toMatchSnapshot();
	});

	it('was not sent when its server never listens, and may have been when Codex did not answer', async () => {
		const silent = world();
		silent.o.turnFails = new Error('timeout: turn/start');
		expect(await silent.host().start(ask)).toMatchObject({ message: { state: 'unknown' } });
		const deaf = world();
		deaf.o.refuseConnects = Infinity;
		const { h, c } = deaf.host();
		c.post({ t: 'term.start', cwd: join(deaf.home, 'code/demo'), ...ask });
		await h.settle();
		await h.step(SEND_ANSWER_MS);
		for (let i = 0; i < 10; i++) await h.step(10_000);
		expect(await c.receipt('s1')).toMatchObject({ state: 'not-sent' });
		expect(written()).toMatchSnapshot();
	});
});
