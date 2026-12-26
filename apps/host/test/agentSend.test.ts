// agent.send and agent.receipt: a prompt to a session nobody has open, what became of it, and that a repeat
// is not typed twice, also when two come at once and when the host restarts in the middle.
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LEDGER_FILE, RESTARTED, UNRECORDED } from '../src/session/ledger.ts';
import { QUEUE_FILE } from '../src/session/queue.ts';
import { REPEAT_LEAST_MS, REPEAT_MS, SEND_ANSWER_MS } from '../src/session/prompts.ts';
import { agentHost, claude, ended, micro, newTranscript, replied, said } from './agentHost.ts';
import { filesWritten, forgetFiles } from './stateFiles.ts';

vi.mock('node:fs', async (real) => (await import('./stateFiles.ts')).recorded(await real()));
beforeEach(() => {
	newTranscript();
	forgetFiles();
});
// Every case holds what its hosts wrote to disk too, write by write: a later version reads these files.
afterEach(() => expect(filesWritten()).toMatchSnapshot());

const hang = () => new Promise<never>(() => {});

describe('agent.send: the receipt', () => {
	it('types at rest, with hc’s word on whether the agent began, and says landed once the conversation has it', async () => {
		const h = agentHost({ hc: (m) => (m === 'terminal.send' ? { started: false, turn: 1 } : undefined) });
		const c = h.link();
		expect(await c.send('p1', 'run the tests')).toMatchObject({ promptId: 'p1', addr: 't3', state: 'handed-over', started: false });
		expect(h.calls.filter((x) => x.method === 'terminal.send')).toEqual([{ method: 'terminal.send', terminal: 't3', text: 'run the tests', if: 'idle' }]);
		await h.grow(said('run the tests'));
		expect(await c.receipt('p1')).toMatchObject({ promptId: 'p1', state: 'landed' });
	});

	it('holds it while the agent works, and says so until it has gone', async () => {
		const h = agentHost({ state: 'working' });
		const c = h.link();
		expect(await c.send('p1', 'later')).toMatchObject({ state: 'queued' });
		expect(await c.receipt('p1')).toMatchObject({ state: 'queued' });
		expect(h.typed()).toEqual([]);
		await h.status('idle');
		expect(h.typed()).toEqual(['later']);
		expect(await c.receipt('p1')).toMatchObject({ state: 'handed-over' });
	});

	it('says a held one the user took out was not sent', async () => {
		const h = agentHost({ state: 'working' });
		const c = h.link();
		await c.send('p1', 'later');
		const phone = h.link('phone', 'phone');
		phone.open('t3');
		await h.settle();
		await phone.rawSend({ t: 'session.queue', reqId: 'd', sessionKey: 'claude:cs1', promptId: 'p1', action: 'discard' });
		expect(await c.receipt('p1')).toMatchObject({ state: 'not-sent', code: 'removed' });
		const kept = () => (JSON.parse(readFileSync(join(h.dir, LEDGER_FILE), 'utf8')) as { sent: Array<{ promptId: string; state: string }> }).sent.map((e) => [e.promptId, e.state]);
		expect(kept()).toEqual([['p1', 'refused']]);
		// Settled, it goes with the old ones.
		await h.step(8 * 24 * 60 * 60_000);
		await c.send('p2', 'something else');
		expect(kept().map(([id]) => id)).toEqual(['p2']);
	});

	it('says so too of one the queue no longer had when the host started again', async () => {
		const h = agentHost({ state: 'working' });
		await h.link().send('p1', 'later');
		h.svc.close();
		rmSync(join(h.dir, QUEUE_FILE));
		const next = agentHost({ dir: h.dir, file: h.file });
		expect(await next.link().receipt('p1')).toMatchObject({ state: 'not-sent', code: 'removed' });
		expect(readFileSync(join(h.dir, LEDGER_FILE), 'utf8')).toContain('"state":"refused"');
	});

	it('says why it was not sent', async () => {
		const h = agentHost({ state: 'blocked', terms: [claude('blocked'), claude('idle', { address: 't4', labels: {} })] });
		const c = h.link();
		expect(await c.send('p1', 'x', { when: 'now' })).toMatchObject({ state: 'not-sent', code: 'blocked' });
		expect(await c.send('p2', 'x', { addr: 't9' })).toMatchObject({ state: 'not-sent', code: 'unknown-terminal' });
		const none = await c.send('p3', 'x', { addr: 't4' });
		expect(none).toMatchObject({ state: 'not-sent', code: 'no-session' });
		expect(none.reason).toMatch(/hook/);
		expect(h.typed()).toEqual([]);
		// Not sent leaves nothing behind it: the same id may go once the agent is at rest.
		await h.status('idle');
		expect(await c.send('p1', 'x', { when: 'now' })).toMatchObject({ state: 'handed-over' });
	});

	it('answers unknown in time when hc does not, and the receipt settles later', async () => {
		let answer = (_: unknown): void => {};
		const h = agentHost({ hc: (m) => (m === 'terminal.send' ? new Promise((r) => (answer = r)) : undefined) });
		const c = h.link();
		const first = c.post({ t: 'agent.send', addr: 't3', promptId: 'p1', text: 'one', when: 'queue' });
		await h.settle();
		expect(first()).toBeUndefined();
		await h.step(SEND_ANSWER_MS);
		expect(first()).toMatchObject({ promptId: 'p1', state: 'unknown' });
		answer({ started: true });
		await h.settle();
		expect(await c.receipt('p1')).toMatchObject({ state: 'handed-over', started: true });
	});

	it('says unknown when hc took the send and never answered', async () => {
		const h = agentHost({ hc: (m) => { if (m === 'terminal.send') throw Object.assign(new Error('no answer'), { kind: 'timeout' }); } });
		const c = h.link();
		expect(await c.send('p1', 'one')).toMatchObject({ state: 'unknown', reason: 'no answer' });
		await h.grow(said('one'));
		expect(await c.receipt('p1')).toMatchObject({ state: 'landed' });
	});

	// hc: the line to another machine fell during the call, or its registry was not saved after it typed.
	it.each([
		{ kind: 'unavailable', message: 'lost the line to mac during the call', hint: 'it may have happened there; check, then retry' },
		{ kind: 'unavailable', message: 'registry persistence timed out; the operation may already have completed', hint: 'check the terminal and disk before retrying' },
		{ kind: 'internal', message: 'something new', hint: null },
	])('says unknown when hc’s error leaves it open ($message), and types it once', async ({ message, ...e }) => {
		const h = agentHost({ hc: (m) => { if (m === 'terminal.send') throw Object.assign(new Error(message), e); } });
		const c = h.link();
		expect(await c.send('p1', 'deploy')).toMatchObject({ state: 'unknown', reason: message });
		expect(await c.send('p2', 'deploy')).toMatchObject({ state: 'unknown', repeatOf: 'p1' });
		expect(h.typed()).toEqual(['deploy']);
	});

	it.each([
		{ kind: 'finished', hint: 'hc read t3' },
		{ kind: 'not_found', hint: '' },
		{ kind: 'invalid_params', hint: '' },
		{ kind: 'unavailable', hint: 'nothing was typed; check hc read t3, then retry' },
		{ kind: 'unavailable', hint: '', message: 'mac is unreachable: no route to host' },
		{ kind: 'disconnected', hint: null, message: 'herdr-core is not connected' },
	])('says not-sent when hc’s error proves nothing was typed ($kind, "$hint", $message)', async ({ message = 'no', ...e }: { kind: string; hint: string | null; message?: string }) => {
		const h = agentHost({ hc: (m) => { if (m === 'terminal.send') throw Object.assign(new Error(message), e); } });
		expect(await h.link().send('p1', 'deploy')).toMatchObject({ state: 'not-sent', reason: message });
	});

	it('has no receipt for an id it never saw', async () => {
		const c = agentHost().link();
		expect(c.error(await c.receipt('nope'))).toBe('unknown-prompt');
	});
});

describe('agent.send: landing', () => {
	it('does not take a prompt that was there before, or a word inside another, for the one sent', async () => {
		const h = agentHost({ file: [said('ok'), replied('fine'), ended()] });
		const c = h.link();
		expect(await c.send('p1', 'ok')).toMatchObject({ state: 'handed-over' });
		await h.grow(said('look at the tokens'), replied('looking'));
		expect(await c.receipt('p1')).toMatchObject({ state: 'handed-over' });
		await h.grow(ended(), said('ok'));
		expect(await c.receipt('p1')).toMatchObject({ state: 'landed' });
	});

	describe('of a long prompt', () => {
		const long = (end: string, chars = 5000) => `Look at this log: ${'line of it, '.repeat(chars / 12)}${end}`;

		it('is only of the one said, when two begin alike', async () => {
			for (const chars of [1200, 5000]) {
				const h = agentHost();
				const c = h.link();
				await c.send('a', long('Fix the first error.', chars));
				await c.send('b', long('Fix the other error.', chars));
				await h.grow(said(long('Fix the first error.', chars)));
				expect((await c.receipt('b')).state).toBe('handed-over');
				expect((await c.receipt('a')).state).toBe('landed');
			}
		});

		it('is seen when Claude joined it with others that waited, and not when it says less or something else', async () => {
			const h = agentHost();
			const c = h.link();
			await c.send('p1', long('Fix it.'));
			await h.grow(said(`first this\n${long('Leave it be.')}\nthen that`));
			expect((await c.receipt('p1')).state).toBe('handed-over');
			await h.grow(ended(), said(long('Fix it.').slice(0, 3000)));
			expect((await c.receipt('p1')).state).toBe('handed-over');
			await h.grow(ended(), said(`first this\n${long('Fix it.')}\nthen that`));
			expect((await c.receipt('p1')).state).toBe('landed');
		});
	});

	it('gives the same words sent twice a prompt each', async () => {
		const h = agentHost();
		const c = h.link();
		await c.send('p1', 'continue');
		await c.send('p2', 'continue', { allowRepeat: true });
		expect(h.typed()).toEqual(['continue', 'continue']);
		// One of them is there, and nothing says which.
		await h.grow(said('continue'));
		expect((await c.receipt('p1')).state).toBe('handed-over');
		expect((await c.receipt('p2')).state).toBe('handed-over');
		await h.grow(ended(), said('continue'));
		expect((await c.receipt('p1')).state).toBe('landed');
		expect((await c.receipt('p2')).state).toBe('landed');
	});

	it('knows the first of two by what was said before the second was sent', async () => {
		const h = agentHost();
		const c = h.link();
		await c.send('p1', 'continue');
		await h.grow(said('continue'), replied('on it'));
		await c.send('p2', 'continue', { allowRepeat: true });
		expect((await c.receipt('p1')).state).toBe('landed');
		expect((await c.receipt('p2')).state).toBe('handed-over');
	});

	it('does not take what is said long after for one that never came, and gives it to the one sent then', async () => {
		const h = agentHost();
		const c = h.link();
		const saidAt = (text: string, ms: number) => JSON.stringify({ ...(JSON.parse(said(text)) as object), timestamp: new Date(ms).toISOString() });
		await c.send('p1', 'continue');
		await h.step(REPEAT_MS + 60_000);
		await h.grow(saidAt('continue', h.clock.now()), ended());
		expect((await c.receipt('p1')).state).toBe('handed-over');
		await c.send('p2', 'continue');
		await h.grow(saidAt('continue', h.clock.now()));
		expect((await c.receipt('p1')).state).toBe('handed-over');
		expect((await c.receipt('p2')).state).toBe('landed');
	});
});

describe('agent.send: repeats', () => {
	it('types the same words once, until a turn has ended there or the caller allows it', async () => {
		const h = agentHost();
		const c = h.link();
		await c.send('p1', 'continue');
		expect(await c.send('p2', 'continue')).toMatchObject({ promptId: 'p2', repeatOf: 'p1', state: 'handed-over' });
		await h.grow(said('continue'), replied('on it'));
		expect(await c.send('p3', 'continue')).toMatchObject({ promptId: 'p3', repeatOf: 'p1', state: 'landed' });
		expect(await c.receipt('p2')).toMatchObject({ repeatOf: 'p1', state: 'landed' });
		expect(h.typed()).toEqual(['continue']);
		await h.grow(ended());
		// A turn can be over before a client repeats the call that began it.
		expect(await c.send('p3b', 'continue')).toMatchObject({ repeatOf: 'p1', state: 'landed' });
		await h.step(REPEAT_LEAST_MS);
		expect(await c.send('p4', 'continue')).toMatchObject({ promptId: 'p4', state: 'handed-over' });
		expect(await c.send('p5', 'continue', { allowRepeat: true })).toMatchObject({ promptId: 'p5', state: 'handed-over' });
		expect(h.typed()).toEqual(['continue', 'continue', 'continue']);
	});

	it('does not type a steer again while the agent works on it, though the turn it was sent into has ended', async () => {
		const h = agentHost({ state: 'working', file: [said('build it'), replied('building')] });
		const c = h.link();
		expect(await c.send('p1', 'and test it', { when: 'steer' })).toMatchObject({ state: 'handed-over' });
		await h.grow(ended());
		expect(await c.send('p2', 'and test it', { when: 'steer' })).toMatchObject({ repeatOf: 'p1' });
		await h.grow(said('and test it'), replied('testing'));
		expect(await c.send('p3', 'and test it', { when: 'steer' })).toMatchObject({ repeatOf: 'p1', state: 'landed' });
		expect(h.typed()).toEqual(['and test it']);
		await h.grow(ended());
		await h.step(REPEAT_LEAST_MS);
		expect((await c.send('p4', 'and test it', { when: 'steer' })).repeatOf).toBeUndefined();
		expect(h.typed()).toHaveLength(2);
	});

	it.each([['unknown', { kind: 'timeout' }], ['handed-over', null]])('is not released by another turn’s end while it is %s', async (state, fails) => {
		const h = agentHost({ hc: (m) => { if (m === 'terminal.send' && fails) throw Object.assign(new Error('no answer'), fails); } });
		const c = h.link();
		expect(await c.send('p1', 'deploy')).toMatchObject({ state });
		await h.grow(said('what is this?'), replied('a repo'), ended());
		expect(await c.send('p2', 'deploy')).toMatchObject({ state, repeatOf: 'p1' });
		expect(h.typed()).toEqual(['deploy']);
		await c.send('p3', 'deploy', { allowRepeat: true });
		expect(h.typed()).toHaveLength(2);
	});

	it('finds one the host still holds, however long ago it was sent', async () => {
		const h = agentHost({ state: 'working' });
		const c = h.link();
		await c.send('p1', 'then deploy');
		await h.step(REPEAT_MS + 60_000);
		expect(await c.send('p2', 'then deploy')).toMatchObject({ state: 'queued', repeatOf: 'p1' });
		await h.status('idle');
		expect(h.typed()).toEqual(['then deploy']);
	});

	// Some turns of Claude's end without a record of it: hc's word that it rests since then stands in.
	it('sees a turn end that Claude did not write down, and not one from before the prompt', async () => {
		const h = agentHost();
		const c = h.link();
		const rest = async (state: string, ms: number) => {
			h.herdr.apply({ kind: 'event', event: { seq: 0, type: 'status', terminal: 't3', data: { status: { app: 'claude-code', state }, status_ms: ms } } });
			await h.settle();
		};
		await c.send('p1', 'continue');
		const mine = said('continue');
		await h.grow(mine, replied('done'));
		const began = Date.parse((JSON.parse(mine) as { timestamp: string }).timestamp);
		await rest('idle', began - 1);
		expect(await c.send('p2', 'continue')).toMatchObject({ repeatOf: 'p1' });
		await rest('working', began + 10);
		expect(await c.send('p3', 'continue')).toMatchObject({ repeatOf: 'p1' });
		await rest('idle', began + 5000);
		await h.step(REPEAT_LEAST_MS);
		expect((await c.send('p4', 'continue')).repeatOf).toBeUndefined();
		expect(h.typed()).toEqual(['continue', 'continue']);
	});

	it('types them again after ten minutes', async () => {
		const h = agentHost();
		const c = h.link();
		await c.send('p1', 'continue');
		await h.step(REPEAT_MS);
		expect((await c.send('p2', 'continue')).repeatOf).toBeUndefined();
		expect(h.typed()).toHaveLength(2);
	});

	it('types once when two come at once, before the session is read and while the send hangs', async () => {
		let answer = (_: unknown): void => {};
		const h = agentHost({ hc: (m) => (m === 'terminal.send' ? new Promise((r) => (answer = r)) : undefined) });
		const a = h.link('a');
		const b = h.link('b');
		const first = a.post({ t: 'agent.send', addr: 't3', promptId: 'p1', text: 'deploy', when: 'queue' });
		const second = b.post({ t: 'agent.send', addr: 't3', promptId: 'p2', text: 'deploy', when: 'queue' });
		const same = b.post({ t: 'agent.send', addr: 't3', promptId: 'p1', text: 'deploy', when: 'queue' });
		await h.settle();
		expect(h.typed()).toEqual(['deploy']);
		answer({ started: true });
		await h.settle();
		expect(first()).toMatchObject({ promptId: 'p1', state: 'handed-over' });
		expect(second()).toMatchObject({ promptId: 'p2', repeatOf: 'p1', state: 'handed-over' });
		expect(same()).toMatchObject({ promptId: 'p1', state: 'handed-over' });
		expect(h.typed()).toEqual(['deploy']);
	});

	it('sends the second of two at once when the first was refused', async () => {
		let fail = true;
		const h = agentHost({ hc: (m) => { if (m === 'terminal.send' && fail) { fail = false; throw Object.assign(new Error('the core said no'), { kind: 'finished' }); } } });
		const c = h.link();
		const first = c.post({ t: 'agent.send', addr: 't3', promptId: 'p1', text: 'deploy', when: 'queue' });
		const second = c.post({ t: 'agent.send', addr: 't3', promptId: 'p2', text: 'deploy', when: 'queue' });
		await h.settle();
		expect(first()).toMatchObject({ state: 'not-sent', reason: 'the core said no' });
		expect(second()).toMatchObject({ state: 'handed-over' });
	});

	it('counts what another client sent', async () => {
		const h = agentHost();
		const phone = h.link('phone', 'phone');
		phone.open('t3');
		await h.settle();
		await phone.rawSend({ t: 'session.prompt', reqId: 'r', sessionKey: 'claude:cs1', promptId: 'x1', text: 'deploy', when: 'now' });
		expect(await h.link().send('p1', 'deploy')).toMatchObject({ repeatOf: 'x1' });
		expect(h.typed()).toEqual(['deploy']);
	});
});

describe('agent.send: a host restart', () => {
	it('remembers what was sent before it', async () => {
		const h = agentHost();
		await h.link().send('p1', 'deploy');
		h.svc.close();
		const next = agentHost({ dir: h.dir, file: h.file });
		const c = next.link();
		expect(await c.send('p2', 'deploy')).toMatchObject({ repeatOf: 'p1', state: 'handed-over' });
		expect(next.typed()).toEqual([]);
		await next.grow(said('deploy'));
		expect(await c.receipt('p1')).toMatchObject({ state: 'landed' });
		await next.grow(ended());
		await next.step(REPEAT_LEAST_MS);
		expect(await c.send('p3', 'deploy')).toMatchObject({ state: 'handed-over' });
		expect(next.typed()).toEqual(['deploy']);
	});

	it('does not type a prompt again that was being typed when the host stopped', async () => {
		const h = agentHost({ hc: (m) => (m === 'terminal.send' ? hang() : undefined) });
		h.link().post({ t: 'agent.send', addr: 't3', promptId: 'p1', text: 'deploy', when: 'queue' });
		await h.settle();
		expect(h.typed()).toEqual(['deploy']);
		// The first host is gone without a word: nothing of it is closed.
		const next = agentHost({ dir: h.dir, file: h.file });
		const c = next.link();
		expect(await c.send('p1', 'deploy')).toMatchObject({ state: 'unknown', reason: RESTARTED });
		expect(await c.send('p2', 'deploy')).toMatchObject({ state: 'unknown', repeatOf: 'p1' });
		// A client that follows the session and repeats its prompt: acked, shown as not confirmed, not typed.
		const phone = next.link('phone', 'phone');
		phone.open('t3');
		await next.settle();
		await phone.rawSend({ t: 'session.prompt', reqId: 'r', sessionKey: 'claude:cs1', promptId: 'p1', text: 'deploy', when: 'now' });
		expect(phone.of('ack').map((a) => a.reqId)).toContain('r');
		await next.settle();
		expect(phone.held().rows).toMatchObject([{ promptId: 'p1', state: 'unconfirmed' }]);
		expect(next.typed()).toEqual([]);
	});

	it('says a prompt it had not begun to type was not sent, and sends it when asked again', async () => {
		const h = agentHost({ readWaits: hang });
		h.link().post({ t: 'agent.send', addr: 't3', promptId: 'p1', text: 'deploy', when: 'queue' });
		await micro();
		expect(h.typed()).toEqual([]);
		const next = agentHost({ dir: h.dir, file: h.file });
		const c = next.link();
		expect(await c.receipt('p1')).toMatchObject({ state: 'not-sent' });
		expect(await c.send('p1', 'deploy')).toMatchObject({ state: 'handed-over' });
		expect(next.typed()).toEqual(['deploy']);
	});

	it('keeps an unreadable file beside the new one, and its own for its owner only', async () => {
		const h = agentHost();
		const path = join(h.dir, LEDGER_FILE);
		writeFileSync(path, 'not json');
		const next = agentHost({ dir: h.dir });
		await next.link().send('p1', 'x');
		expect(readFileSync(`${path}.bad`, 'utf8')).toBe('not json');
		expect(statSync(path).mode & 0o777).toBe(0o600);
	});
});

describe('a ledger that cannot be written', () => {
	it('sends nothing for a client that may repeat it, and says why, until it can be', async () => {
		const h = agentHost();
		const c = h.link();
		const path = join(h.dir, LEDGER_FILE);
		mkdirSync(path);
		expect(await c.send('p1', 'deploy')).toMatchObject({ state: 'not-sent', code: 'unavailable', reason: UNRECORDED });
		expect(await c.send('p2', 'deploy', { when: 'now' })).toMatchObject({ state: 'not-sent' });
		await h.status('working');
		expect(await c.send('p3', 'deploy')).toMatchObject({ state: 'not-sent', reason: UNRECORDED });
		await h.status('idle');
		expect(h.typed()).toEqual([]);
		rmSync(path, { recursive: true });
		expect(await c.send('p1', 'deploy')).toMatchObject({ state: 'handed-over' });
	});

	it('does not hold back what the user types in the app', async () => {
		const h = agentHost();
		mkdirSync(join(h.dir, LEDGER_FILE));
		const phone = h.link('phone', 'phone');
		phone.open('t3');
		await h.settle();
		await phone.rawSend({ t: 'session.prompt', reqId: 'r', sessionKey: 'claude:cs1', promptId: 'x1', text: 'deploy', when: 'now' });
		expect(h.typed()).toEqual(['deploy']);
	});

	it('keeps one held when it broke from going', async () => {
		const h = agentHost({ state: 'working' });
		const c = h.link();
		await c.send('p1', 'deploy');
		rmSync(join(h.dir, LEDGER_FILE));
		mkdirSync(join(h.dir, LEDGER_FILE));
		await h.status('idle');
		expect(h.typed()).toEqual([]);
		expect(await c.receipt('p1')).toMatchObject({ state: 'not-sent', reason: expect.stringContaining('cannot write down') });
	});
});

describe('a promptId used before', () => {
	it('is refused for other words or another session, by every way of sending', async () => {
		const h = agentHost({ terms: [claude('idle'), claude('idle', { address: 't5' })] });
		const c = h.link();
		await c.send('p1', 'one');
		expect(c.error(await c.send('p1', 'two'))).toBe('prompt-id-used');
		expect(c.error(await c.send('p1', 'one', { addr: 't5' }))).toBe('prompt-id-used');
		const phone = h.link('phone', 'phone');
		phone.open('t3');
		await h.settle();
		for (const when of ['now', 'queue'] as const) await phone.rawSend({ t: 'session.prompt', reqId: `r-${when}`, sessionKey: 'claude:cs1', promptId: 'p1', text: 'two', when });
		expect(phone.of('error').map((e) => [e.reqId, e.code])).toEqual([['r-now', 'prompt-id-used'], ['r-queue', 'prompt-id-used']]);
		expect(h.typed()).toEqual(['one']);
	});
});

describe('the log', () => {
	it('has a line for each send: who, where, what and how it went', async () => {
		const h = agentHost();
		const c = h.link('chat');
		await c.send('p1', 'run the tests\nand say how it went');
		await c.send('p2', 'run the tests\nand say how it went');
		expect(h.logs.filter((l) => l.includes(' sends '))).toEqual([
			'session: cli chat sends p1 to t3 (33 characters, "run the tests"): handed-over',
			'session: cli chat sends p2 to t3 (33 characters, "run the tests"): handed-over, repeat of p1',
		]);
	});

	it('has a line for each answer, also one that came too late', async () => {
		const h = agentHost();
		await h.link('chat').ask({ t: 'term.answer', addr: 't3', requestId: 'r1', answer: 'approve', once: true });
		expect(h.logs).toContain('session: cli chat answers r1 on t3 with approve once: gone (request-gone)');
	});
});
