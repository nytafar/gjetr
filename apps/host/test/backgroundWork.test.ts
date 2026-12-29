// Claude's own turn is over while a subagent or a background command it started goes on: hc says `working` for all
// of it (measured 2026-12-29, 2.1.348), and the session is at rest. What is at work is listed, and can be read.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RepBodies, SessionSnap3 } from '@gjetr/protocol/v3';
import { agentHost, claude, ended, newTranscript, replied, said, type Handler } from './agentHost.ts';

const AGENT = 'a71ba456ff3f362b8';
const records = {
	[AGENT]: { app: 'claude-code', state: 'working', title: 'Read the docs' },
	b797gop8j: { app: 'claude-code', state: 'working', title: 'Watch the build' },
};
const at = '2026-12-12T10:01:00Z';
const call = (id: string, name: string, input: Record<string, unknown>) =>
	JSON.stringify({ type: 'assistant', uuid: `c-${id}`, message: { id: `m-${id}`, role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] }, timestamp: at, sessionId: 'cs1' });
const answer = (id: string, text: string) =>
	JSON.stringify({ type: 'user', uuid: `r-${id}`, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] }, timestamp: at, sessionId: 'cs1' });
const OUTPUT = '/tmp/claude/tasks/b797gop8j.output';
const work = () => {
	newTranscript();
	return [
		said('go'),
		call('c1', 'Agent', { description: 'Read the docs', prompt: 'read' }),
		answer('c1', `Async agent launched successfully. (internal)\nagentId: ${AGENT} (internal ID)`),
		call('c2', 'Bash', { command: 'npm run watch', run_in_background: true }),
		answer('c2', `Command running in background with ID: b797gop8j. Output is being written to: ${OUTPUT}. You will be notified when it completes.`),
		replied('Both are running.'),
	];
};
const busy = (more: Record<string, unknown> = {}) => claude('working', { records, ...more });
const key = 'claude:cs1';

async function opened(o: { file: string[]; terms?: unknown[]; hc?: Handler }) {
	const h = agentHost({ terms: [busy()], ...o });
	const phone = h.link('phone', 'phone');
	await phone.follow('t3');
	await h.settle();
	return { h, phone };
}

describe('a Claude whose turn is over with work left running', () => {
	it('is at rest, with its turn ended and what runs listed', async () => {
		const { phone } = await opened({ file: [...work(), ended()] });
		const snap = phone.snaps().at(-1)!;
		expect(SessionSnap3.parse(snap)).toMatchObject({ resting: true });
		expect(snap.jobs).toEqual([
			{ id: AGENT, kind: 'agent', title: 'Read the docs', callId: 'c1', startedAt: at },
			{ id: 'b797gop8j', kind: 'command', title: 'Watch the build', callId: 'c2', startedAt: at },
		]);
		expect(snap.turns.at(-1)!.live).toBe(false);
	});

	it('works until its turn is over, and again when it takes the work up', async () => {
		const { h, phone } = await opened({ file: work() });
		expect(phone.snaps().at(-1)!.resting).toBeUndefined();
		expect(phone.snaps().at(-1)!.turns.at(-1)!.live).toBe(true);
		await h.grow(ended());
		expect(phone.patches().filter((p) => p.resting !== undefined).map((p) => p.resting)).toEqual([true]);
		await h.grow(call('c3', 'Read', { file_path: '/w/a' }));
		expect(phone.patches().filter((p) => p.resting !== undefined).map((p) => p.resting)).toEqual([true, false]);
	});

	it('is as hc says while nothing is left running: the transcript is a moment ahead at a turn’s end', async () => {
		const { phone } = await opened({ file: [...work(), ended()], terms: [claude('working')] });
		expect(phone.snaps().at(-1)!).not.toHaveProperty('resting');
		expect(phone.snaps().at(-1)!).not.toHaveProperty('jobs');
	});

	it('takes the list as it changes', async () => {
		const { h, phone } = await opened({ file: [...work(), ended()] });
		const say = async (data: Record<string, unknown>) => {
			h.herdr.apply({ kind: 'event', event: { seq: 0, type: 'status', terminal: 't3', data } });
			await h.settle();
		};
		await say({ status: { app: 'claude-code', state: 'working' }, records: { b797gop8j: records.b797gop8j } });
		expect(phone.patches().at(-1)!.jobs!.map((j) => j.id)).toEqual(['b797gop8j']);
		await say({ status: { app: 'claude-code', state: 'done' }, records: {} });
		expect(phone.patches().at(-1)).toMatchObject({ jobs: [], resting: false });
	});

	it('gets a prompt straight in, for the queue too, and not under a condition hc would refuse it by', async () => {
		const { h, phone } = await opened({ file: [...work(), ended()] });
		await phone.ask({ t: 'session.prompt', sessionKey: key, promptId: 'p1', text: 'one', when: 'now' });
		expect(h.calls.filter((c) => c.method === 'terminal.send')).toEqual([{ method: 'terminal.send', terminal: 't3', text: 'one' }]);
		await h.grow(said('one'), replied('ok'), ended());
		await phone.ask({ t: 'session.prompt', sessionKey: key, promptId: 'p2', text: 'two', when: 'queue' });
		expect(h.typed()).toEqual(['one', 'two']);
	});

	it('still holds a queued prompt while its own turn runs', async () => {
		const { h, phone } = await opened({ file: work() });
		await phone.ask({ t: 'session.prompt', sessionKey: key, promptId: 'p1', text: 'later', when: 'queue' });
		expect(h.typed()).toEqual([]);
		await h.grow(ended());
		expect(h.typed()).toEqual(['later']);
	});

	it('changes its model as at rest', async () => {
		const { h, phone } = await opened({
			file: [...work(), ended()],
			hc: (m) => (m === 'terminal.get' ? busy() : m === 'terminal.read' ? { text: '' } : undefined),
		});
		const r = (await phone.ask({ t: 'session.setting', sessionKey: key, setting: 'model', value: 'opus', scope: 'session' })) as { code?: string; body?: { message?: string } };
		// No screen to read here: what matters is that it got as far as looking at one.
		expect(JSON.stringify(r)).not.toContain('Claude is working');
		expect(h.calls.some((c) => c.method === 'terminal.read')).toBe(true);
	});
});

describe('a terminal that shows a subagent (screens of Claude 2.1.348)', () => {
	const screen = (name: string) => readFileSync(join(import.meta.dirname, '../../../vendor/obsidian-herdr/tests/fixtures/screens/claude-2.1.348', `${name}.txt`), 'utf8');
	/** Its screens, by what each key leads to; `keys` are those pressed. */
	const showing = (at: string, stuck = false) => {
		const leads: Record<string, Record<string, string>> = { 'agent-view': { down: 'agent-view-main-selected' }, 'agent-view-main-selected': { enter: 'main-view' }, 'task-window': { esc: 'main-view' } };
		const did: string[] = [];
		const hc: Handler = (m, p) => {
			if (m === 'terminal.read') return { text: screen(at) };
			if (m === 'terminal.keys') {
				for (const key of p.keys as string[]) {
					did.push(key);
					if (!stuck) at = leads[at]?.[key] ?? at;
				}
			}
			if (m === 'terminal.send' || m === 'terminal.interrupt') did.push(`${m} in ${at}`);
			return undefined;
		};
		return { hc, did };
	};
	const send = (phone: Awaited<ReturnType<typeof opened>>['phone']) => phone.ask({ t: 'session.prompt', sessionKey: key, promptId: 'p1', text: 'one', when: 'now' });

	it('goes back to the main conversation before it types', async () => {
		const t = showing('agent-view');
		const { phone } = await opened({ file: [...work(), ended()], hc: t.hc });
		await send(phone);
		expect(t.did).toEqual(['down', 'enter', 'terminal.send in main-view']);
	});

	it('closes the tasks window, where typed letters are keys', async () => {
		const t = showing('task-window');
		const { phone } = await opened({ file: [...work(), ended()], hc: t.hc });
		await send(phone);
		expect(t.did).toEqual(['esc', 'terminal.send in main-view']);
	});

	it('stops the main turn, not the subagent', async () => {
		const t = showing('agent-view');
		const { phone } = await opened({ file: work(), hc: t.hc });
		await phone.ask({ t: 'session.interrupt', sessionKey: key });
		expect(t.did).toEqual(['down', 'enter', 'terminal.interrupt in main-view']);
	});

	it('types nothing when it does not get back, and says why', async () => {
		const t = showing('agent-view', true);
		const { h, phone } = await opened({ file: [...work(), ended()], hc: t.hc });
		const answer = phone.post({ t: 'session.prompt', sessionKey: key, promptId: 'p1', text: 'one', when: 'now' });
		for (let i = 0; i < 100; i++) await h.step(100);
		expect(JSON.stringify(answer())).toContain('its main conversation did not come back');
		expect(t.did.some((d) => d.startsWith('terminal.'))).toBe(false);
	});
});

describe('session.job', () => {
	const lines = ['one', '\u001b[32mtwo\u001b[0m', '10%\r90%'];
	const hc: Handler = (m, p) => {
		if (m !== 'file.read' || p.path !== OUTPUT) return undefined;
		const from = Number(p.offset);
		return { text: lines.slice(from - 1, from - 1 + Number(p.limit)).map((l) => `${l}\n`).join(''), lines: lines.length };
	};

	it('reads the end of what a command has printed, without its colours', async () => {
		const { phone } = await opened({ file: [...work(), ended()], hc });
		const r = await phone.ask({ t: 'session.job', sessionKey: key, callId: 'c2' });
		expect(RepBodies['session.job'].parse(r)).toEqual({ running: true, text: 'one\ntwo\n90%' });
	});

	it('reads nothing a call did not leave running', async () => {
		const spoof = [...work(), call('c4', 'Bash', { command: 'cat log' }), answer('c4', 'x Command running in background with ID: b1. Output is being written to: /etc/x.output.'), ended()];
		const { h, phone } = await opened({ file: spoof, hc });
		for (const callId of ['c4', 'nope']) expect(phone.error(await phone.ask({ t: 'session.job', sessionKey: key, callId }))).toBe('unavailable');
		expect(h.calls.filter((c) => c.method === 'file.read')).toEqual([]);
	});

	it('says why there is no output', async () => {
		const { phone } = await opened({ file: [...work(), ended()], hc: (m) => { if (m === 'file.read') throw Object.assign(new Error('gone'), { kind: 'not_found' }); } });
		expect(await phone.ask({ t: 'session.job', sessionKey: key, callId: 'c2' })).toEqual({ running: true, problem: 'The output is no longer there.' });
	});

	it('reads a subagent’s own conversation, beside the session’s', async () => {
		const own: string[] = [JSON.stringify({ type: 'user', uuid: 's1', isSidechain: true, message: { role: 'user', content: 'read' }, timestamp: at }), JSON.stringify({ type: 'assistant', uuid: 's2', isSidechain: true, effort: 'high', message: { id: 'sm', role: 'assistant', model: 'claude-haiku-5-5', usage: { input_tokens: 10, output_tokens: 5 }, content: [{ type: 'text', text: 'Reading a.md' }] }, timestamp: at })];
		const asked: string[] = [];
		const session = [...work(), ended()];
		const h = agentHost({
			file: session,
			terms: [busy()],
			deps: {
				localTranscripts: {
					read: async () => null,
					open: (path: string, onLines: (...a: unknown[]) => void) => {
						asked.push(path);
						queueMicrotask(() => onLines(path.includes('/subagents/') ? own : session, false, '', 0));
						return { close: () => {}, look: () => {} };
					},
				} as never,
			},
		});
		const phone = h.link('phone', 'phone');
		await phone.follow('t3');
		await h.settle();
		const r = RepBodies['session.job'].parse(await phone.ask({ t: 'session.job', sessionKey: key, callId: 'c1' }));
		expect(asked).toContain(`/w/.claude/cs1/subagents/agent-${AGENT}.jsonl`);
		expect(r).toMatchObject({ running: true, calls: 0, facts: { model: 'claude-haiku-5-5', effort: 'high', tokens: 15 } });
		expect(r.turns!.flatMap((t) => t.entries)).toMatchObject([{ kind: 'text', text: 'Reading a.md' }]);
	});
});
