// How long a session is held, and what a request that waits gets when its agent moves on to its next session
// meanwhile (/clear), through the session service: links, requests by address and the engine's questions.
// Every transcript here is a real file read by a source that says when it is opened and let go, and that
// gives its lines at once, or never for a path in `silent`.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { agentHost, claude, ended, micro, replied, said } from './agentHost.ts';

const LINGER = 30_000;
const LINGER_BLOCKED = 5 * 60_000;
const READY = 8_000;

const CALL = JSON.stringify({ type: 'assistant', uuid: 'c1', parentUuid: null, message: { id: 'mc', role: 'assistant', content: [{ type: 'tool_use', id: 'call-1', name: 'Bash', input: { command: 'ls' } }] }, timestamp: '2026-12-12T10:00:01Z', sessionId: 's' });

function world(o: { state?: string; files?: Record<string, string[]>; silent?: string[]; terms?: Array<[address: string, session: string]>; hangs?: boolean } = {}) {
	const folder = mkdtempSync(join(tmpdir(), 'gjetr-held-'));
	const files = o.files ?? { cs1: [said('one'), replied('answer one'), ended()], cs2: [said('two'), replied('answer two'), ended()] };
	const path = (session: string) => join(folder, `${session}.jsonl`);
	for (const [session, lines] of Object.entries(files)) writeFileSync(path(session), lines.map((l) => `${l}\n`).join(''));
	const labels = (session: string) => ({ 'obsidian-herdr.session': JSON.stringify({ v: 1, session, pid: 42, transcript: path(session) }) });
	/** What was opened and let go, in order, with the ms since the start. */
	const life: string[] = [];
	let hung: Array<() => void> = [];
	const h = agentHost({
		terms: (o.terms ?? [['t3', 'cs1']]).map(([address, session]) => claude(o.state ?? 'idle', { address, labels: labels(session) })),
		hc: (method) => (method === 'terminal.send' && o.hangs ? new Promise<void>((r) => void hung.push(r)) : undefined),
		deps: {
			localTranscripts: {
				read: async (p) => files[session(p)]?.join('\n') ?? null,
				open: (p, onLines) => {
					let open = true;
					life.push(`${ms()} open ${session(p)}`);
					if (!o.silent?.includes(session(p))) queueMicrotask(() => open && onLines([...files[session(p)]!], false, '', 0));
					return { close: () => void (open && ((open = false), life.push(`${ms()} close ${session(p)}`))) };
				},
			},
		},
	});
	const start = h.clock.now();
	function ms(): number {
		return h.clock.now() - start;
	}
	function session(p: string): string {
		return p.slice(folder.length + 1, -'.jsonl'.length);
	}
	/** Time passes to `at` ms since the start, in steps short enough for what waits on what. */
	const until = async (at: number) => {
		await micro();
		while (ms() < at) await h.step(Math.min(100, at - ms()));
	};
	const event = async (type: string, data: unknown, terminal = 't3') => {
		h.herdr.apply({ kind: 'event', event: { type, terminal, data } } as never);
		await micro();
	};
	return {
		...h, life, ms, until,
		/** The agent's next session: the hook writes the label again. */
		moves: (to: string) => event('labels', { labels: labels(to) }),
		says: (state: string) => event('status', { status: { app: 'claude-code', state, kind: state === 'blocked' ? 'permission' : undefined, msg: 'May I?' } }),
		/** hc answers every send that hangs. */
		answerSends: async () => {
			for (const go of hung) go();
			hung = [];
			await micro();
		},
	};
}

const send = (promptId: string) => ({ t: 'agent.send', addr: 't3', promptId, text: `say ${promptId}`, when: 'now', allowRepeat: true });
const read = { t: 'agent.read', addr: 't3', turns: 5 };

describe('how long a session is held', () => {
	it('closes 30 s after its last use, and a use meanwhile begins the time again', async () => {
		const w = world();
		const first = w.svc.engine.pending('t3');
		await w.until(1000);
		expect(await first).toBeNull();
		// Read at once, and 200 ms more for what the agent asks again.
		await w.until(20_000);
		await w.svc.engine.pending('t3');
		await w.until(20_000 + LINGER - 1);
		expect(w.life).toEqual(['0 open cs1']);
		await w.until(20_000 + LINGER);
		expect(w.life).toEqual(['0 open cs1', '50000 close cs1']);
	});

	it('stays open when a use ends while a link follows it, and closes 30 s after the link leaves', async () => {
		const w = world();
		const phone = w.link('Pixel', 'phone');
		phone.open('t3');
		await w.until(1000);
		await w.svc.engine.pending('t3');
		await w.until(100_000);
		expect(w.life).toEqual(['0 open cs1']);
		phone.close();
		await w.until(200_000);
		expect(w.life).toEqual(['0 open cs1', '130000 close cs1']);
	});

	it('is held for a send that hc has not answered, also after the sender was told so', async () => {
		const w = world({ hangs: true });
		const cli = w.link();
		const answer = cli.post(send('p1'));
		await w.until(25_000);
		expect(answer()).toMatchObject({ state: 'unknown' });
		await w.until(90_000);
		await w.answerSends();
		await w.until(200_000);
		expect(w.life).toEqual(['0 open cs1', '120000 close cs1']);
	});

	// Uses are not counted: the first to end begins the 30 s, whoever is still at it.
	it('closes 30 s after the first of two uses has ended, under the other', async () => {
		const w = world({ hangs: true });
		const cli = w.link();
		cli.post(send('p1'));
		await w.until(5000);
		await w.svc.engine.pending('t3');
		await w.until(40_000);
		expect(w.life).toEqual(['0 open cs1', '35000 close cs1']);
		await w.answerSends();
		await w.until(41_000);
		expect(await cli.receipt('p1')).toMatchObject({ state: 'handed-over' });
	});

	it('a blocked agent’s is opened for the notification, and looked at again after 5 minutes', async () => {
		const w = world();
		await w.until(1000);
		await w.says('blocked');
		await w.until(1000 + 2 * LINGER_BLOCKED - 1000);
		await w.says('idle');
		await w.until(1000 + 3 * LINGER_BLOCKED);
		// Still blocked after the first five minutes; at rest after the next.
		expect(w.life).toEqual(['1000 open cs1', '601000 close cs1']);
	});

	it('goes on for 5 minutes more when the agent is blocked as its 30 s run out, and a use begins them again', async () => {
		const w = world();
		w.svc.engine.pending('t3');
		await w.until(10_000);
		await w.says('blocked');
		await w.until(60_000);
		expect(w.life).toEqual(['0 open cs1']);
		await w.svc.engine.pending('t3');
		await w.says('idle');
		await w.until(500_000);
		expect(w.life).toEqual(['0 open cs1', '360000 close cs1']);
	});

	it('stays open while the queue holds a prompt for the agent, in its next session too, with nobody there', async () => {
		const w = world({ state: 'working' });
		const cli = w.link();
		cli.post({ ...send('p1'), when: 'queue' });
		await w.until(1000);
		cli.close();
		await w.until(100_000);
		expect(w.life).toEqual(['0 open cs1']);
		await w.moves('cs2');
		await w.until(200_000);
		expect(w.life).toEqual(['0 open cs1', '100000 close cs1', '100000 open cs2']);
		await w.says('idle');
		await w.until(300_000);
		expect(w.typed()).toEqual(['say p1']);
		expect(w.life.slice(3)).toEqual(['230000 close cs2']);
	});
});

describe('an agent that moves to its next session while one is in use', () => {
	it('is followed there by the prompt being sent, and the next session closes 30 s after the move', async () => {
		const w = world({ hangs: true });
		const cli = w.link();
		cli.post(send('p1'));
		await w.until(5000);
		await w.moves('cs2');
		await w.until(40_000);
		await w.answerSends();
		await w.until(100_000);
		// The next is opened before the old one goes.
		expect(w.life).toEqual(['0 open cs1', '5000 open cs2', '5000 close cs1', '35000 close cs2']);
		expect(await cli.receipt('p1')).toMatchObject({ state: 'handed-over' });
	});

	it('shows the prompt being sent to who reads it there', async () => {
		const w = world({ hangs: true });
		const cli = w.link();
		cli.post(send('p1'));
		await w.until(5000);
		await w.moves('cs2');
		await w.until(6000);
		const page = (await cli.ask(read)) as unknown as { sessionKey: string };
		expect(page).toMatchObject({ sessionKey: 'claude:cs2', turns: [{ prompt: 'two' }], messages: [{ promptId: 'p1', state: 'unknown' }] });
		await w.until(35_500);
		await w.answerSends();
		await w.until(100_000);
		// The read began the time again as it ended; the send ended later and did not.
		expect(w.life).toEqual(['0 open cs1', '5000 open cs2', '5000 close cs1', '36000 close cs2']);
	});

	it('is followed by its links: the next session whole, with the rows, and then what becomes of them', async () => {
		const w = world({ hangs: true });
		const phone = w.link('Pixel', 'phone');
		phone.open('t3');
		await w.until(1000);
		phone.deliver({ t: 'session.prompt', reqId: 'p1', sessionKey: 'claude:cs1', promptId: 'p1', text: 'go on', when: 'now' });
		await w.until(2000);
		const before = phone.out.length;
		await w.moves('cs2');
		await w.until(3000);
		await w.answerSends();
		await w.until(4000);
		const after = phone.out.slice(before);
		expect(after[0]).toMatchObject({ t: 'sub.snap', sub: 1, body: { sessionKey: 'claude:cs2', replaces: 'claude:cs1', rows: [{ promptId: 'p1', state: 'sending' }] } });
		expect(after.map((m) => m.t).filter((t) => t === 'sub.end')).toEqual([]);
		expect(phone.held()).toMatchObject({ sessionKey: 'claude:cs2', turns: [{ prompt: 'two' }], rows: [{ promptId: 'p1', state: 'sent' }] });
		expect(w.life).toEqual(['0 open cs1', '2000 open cs2', '2000 close cs1']);
	});

	/** A phone on a session whose transcript is never read, and an agent in it that moves to one another phone has open. */
	async function moved(ask: (w: ReturnType<typeof world>) => Promise<unknown>, o: { state?: string } = {}) {
		const w = world({ ...o, silent: ['cs1'], terms: [['t3', 'cs1'], ['t4', 'cs2']], files: { cs1: [said('one')], cs2: [said('two'), o.state === 'blocked' ? CALL : replied('answer two'), ...(o.state === 'blocked' ? [] : [ended()])] } });
		const [phone, other] = [w.link('Pixel', 'phone'), w.link('Tab', 'phone')];
		phone.open('t3');
		other.open('t4');
		await w.until(READY + 1000);
		const asked = ask(w);
		await w.until(READY + 2000);
		await w.moves('cs2');
		const from = w.ms();
		await w.until(READY + 3000);
		return { w, from, asked: await asked, now: ask(w) };
	}

	// What waited for a session's words when the agent left it answers for that session, not for the next.
	it('the engine’s questions are answered from the session they were asked of', async () => {
		for (const q of ['answerText', 'answerLine'] as const) {
			const { asked, now } = await moved((w) => w.svc.engine[q]('t3'));
			expect([asked, await now]).toEqual([null, 'answer two']);
		}
	});

	it('so is the card, and an answer to the next session’s card given meanwhile', async () => {
		const pending = await moved((w) => w.svc.engine.pending('t3'), { state: 'blocked' });
		expect(pending.asked).toMatchObject({ id: expect.stringMatching(/^hc:t3:/) });
		expect(await pending.now).toMatchObject({ id: 'call-1' });
		const answer = await moved((w) => w.svc.engine.answer('t3', 'call-1', 'approve', 'voice'), { state: 'blocked' });
		expect(answer.asked).toMatchObject({ outcome: 'gone', code: 'request-gone' });
		expect(await answer.now).toMatchObject({ outcome: 'refused', code: 'unsupported' });
	});

	// Kept as it is: the queue's prompt goes out in the session it waited for, so the next one never shows its row.
	it('a queued prompt that waited for the session to be read is typed, and has no row in the next one', async () => {
		const w = world({ silent: ['cs1'], state: 'working', hangs: true });
		const phone = w.link('Pixel', 'phone');
		phone.open('t3');
		await w.until(READY + 1000);
		phone.deliver({ t: 'session.prompt', reqId: 'p1', sessionKey: 'claude:cs1', promptId: 'p1', text: 'go on', when: 'queue' });
		await w.says('idle');
		await w.until(READY + 2000);
		expect(w.typed()).toEqual([]);
		await w.moves('cs2');
		await w.until(READY + 3000);
		expect(w.typed()).toEqual(['go on']);
		expect(phone.held()).toMatchObject({ sessionKey: 'claude:cs2', rows: [{ promptId: 'p1', state: 'sending' }] });
		await w.answerSends();
		await w.until(READY + 4000);
		expect(phone.held().rows).toEqual([]);
		expect(await w.link().receipt('p1')).toMatchObject({ state: 'handed-over' });
	});

	it('a read by address is answered from the next one', async () => {
		const { asked } = await moved(async (w) => {
			const answer = w.link().post(read);
			await w.until(READY + 2500);
			return answer();
		});
		expect(asked).toMatchObject({ sessionKey: 'claude:cs2', turns: [{ prompt: 'two' }] });
	});

	it('a read finds the session gone when nothing of it went along: no link, no prompt on its way', async () => {
		const w = world({ silent: ['cs1'] });
		const answer = w.link().post(read);
		await w.until(2000);
		await w.moves('cs2');
		await w.until(3000);
		expect(answer()).toMatchObject({ t: 'error', code: 'not-ready' });
		expect(w.life).toEqual(['0 open cs1', '2000 close cs1']);
	});

	/** A prompt sent in cs1 that waits to land there, an `ask` under way as the agent moves, and a send in cs2 that hangs. */
	async function under(ask: (w: ReturnType<typeof world>) => void) {
		const w = world({ silent: ['cs1'], hangs: true });
		const cli = w.link();
		cli.post(send('p1'));
		await w.until(9000);
		await w.answerSends();
		await w.until(10_000);
		ask(w);
		await w.until(12_000);
		await w.moves('cs2');
		cli.post(send('p2'));
		await w.until(100_000);
		await w.answerSends();
		await w.until(200_000);
		return w.life;
	}
	it('a read that ends in the next session begins its 30 s there under another use; the engine’s question does not', async () => {
		expect(await under((w) => void w.link().post(read))).toEqual(['0 open cs1', '12000 open cs2', '12000 close cs1', '42200 close cs2']);
		expect(await under((w) => void w.svc.engine.answerText('t3'))).toEqual(['0 open cs1', '12000 open cs2', '12000 close cs1', '130000 close cs2']);
	});

	// A bug, kept: the link has not joined yet, so it is not moved. It gets the session the agent has just left, and nothing after.
	it('leaves a link behind that still waits for its first snapshot', async () => {
		const w = world({ silent: ['cs1'] });
		const phone = w.link('Pixel', 'phone');
		phone.open('t3');
		await w.until(1000);
		expect(phone.out).toEqual([]);
		await w.moves('cs2');
		await w.until(5000);
		expect(phone.out).toMatchObject([{ t: 'sub.snap', body: { sessionKey: 'claude:cs1', turns: [] } }]);
		expect(w.life).toEqual(['0 open cs1', '1000 close cs1']);
	});
});
