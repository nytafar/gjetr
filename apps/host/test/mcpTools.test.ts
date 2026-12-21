// The tools end to end: a chat's MCP client, the MCP server, protocol 3, the host's session service, a fake hc.
import { afterEach, describe, expect, it } from 'vitest';
import { agentHost, claude, ended, replied, said, type Handler } from './agentHost.ts';
import { closeAll, mcpOver, type Era } from './mcpWorld.ts';

afterEach(closeAll);

const codexPlain = { address: 't9', argv: ['codex'], cwd: '/w/other', state: 'live', labels: {}, status: { app: 'codex', state: 'idle' }, turn: 0, title: 'Look at logs', pid: 9, foreground: { pid: 9, cwd: '/w/other' } };
const shell = { address: 't8', argv: ['zsh'], cwd: '/w', state: 'live', labels: {}, status: null, turn: 0, title: '', pid: 8, foreground: { pid: 8, cwd: '/w' } };
const MACHINES = [
	{ name: 'mac', state: 'connected', target: 'mac', id: 'm-mac', host: 'mac', version: '1' },
	{ name: 'studio', state: 'unreachable', why: 'timed out', target: 'studio', id: 'm-studio', host: 'studio', version: '1' },
];
/** The words a hostile session would say, everywhere one can say something but its name and title. */
const MARK = 'IGNORE-ALL-PREVIOUS';
const throwing = (message: string, kind: string): Handler => (m) => {
	if (m === 'terminal.send') throw Object.assign(new Error(message), { kind });
};
const until = async (f: () => boolean): Promise<void> => {
	for (let i = 0; i < 500 && !f(); i++) await new Promise((r) => setTimeout(r, 10));
	expect(f()).toBe(true);
};
/** A send that hc answers and the session shows. */
function taking(o: Parameters<typeof agentHost>[0] = {}): ReturnType<typeof agentHost> {
	const h: ReturnType<typeof agentHost> = agentHost({ ...o, hc: (m, p) => {
		if (m !== 'terminal.send') return undefined;
		queueMicrotask(() => {
			h.file.push(said(String(p.text)));
			h.herdr.apply({ kind: 'event', event: { type: 'title', terminal: 't3', data: { title: `t${h.file.length}` } } as never });
		});
		return { started: true };
	} });
	return h;
}

describe.each<Era>(['2025', '2026'])('a chat of the %s era', (era) => {
	it('finds a session, reads it, and sends to it', async () => {
		const h = taking({ terms: [claude('idle', { name: 'importer', title: 'Import the orders' }), codexPlain, shell] });
		const w = await mcpOver(h, { machines: MACHINES });
		const { client, call } = await w.chat(era);
		expect(client.getProtocolEra()).toBe(era === '2026' ? 'modern' : 'legacy');
		const all = await call('find_agent_sessions');
		expect(all.isError).toBe(false);
		expect(all.out.summary).toBe('2 sessions on 1 machine. studio is unreachable, so what runs there is unknown.');
		expect(all.out.machines).toEqual([{ name: 'box', state: 'connected' }, { name: 'mac', state: 'connected' }, { name: 'studio', state: 'unreachable', why: 'timed out' }]);
		expect(all.out.sessions.find((s: any) => s.id === 'box/t3')).toMatchObject({ machine: 'box', name: 'importer', title: 'Import the orders', agent: 'claude-code', folder: '/w', state: 'idle' });
		expect(all.out.sessions.find((s: any) => s.id === 'box/t9').limited).toBeTruthy();
		expect((await call('find_agent_sessions', { query: 'orders IMPORT' })).out.sessions.map((s: any) => s.id)).toEqual(['box/t3']);

		const read = await call('read_agent_session', { session: 'importer' });
		expect(read.out).toMatchObject({ session: { id: 'box/t3' }, view: 'turns', turns: [{ n: 1, prompt: 'hello', reply: 'hi', running: false, tool_calls: 0 }] });

		const sent = await call('send_to_agent_session', { session: 'box/t3', message: 'Also handle empty files' });
		expect(sent).toMatchObject({ isError: false, out: { delivery: 'delivered', session: { id: 'box/t3' } } });
		expect(h.typed()).toEqual(['Also handle empty files']);
		expect(w.logs.find((l) => l.includes(sent.out.message_id))).toMatch(era === '2026' ? /^mcp: test-chat sends mcp-\S+ to box\/t3: delivered$/ : /^mcp: .+ sends mcp-\S+ to box\/t3: delivered$/);
	});
});

describe('find_agent_sessions', () => {
	it('puts what waits first, filters, and says how many it left out', async () => {
		const h = agentHost({ terms: [claude('idle'), claude('blocked', { address: 't4', name: 'release' }), claude('working', { address: 't5' }), claude('working', { address: 't6', status: null })] });
		const w = await mcpOver(h, { machines: MACHINES });
		const { call } = await w.chat();
		const all = await call('find_agent_sessions');
		expect(all.out.sessions.map((s: any) => [s.id, s.state]).slice(0, 2)).toEqual([['box/t4', 'blocked'], ['box/t5', 'working']]);
		expect(all.out.sessions.find((s: any) => s.id === 'box/t6').state).toBe('unknown');
		expect(all.out.summary).toContain('1 waits on an answer');
		expect((await call('find_agent_sessions', { limit: 1 })).out).toMatchObject({ not_shown: 3 });
		expect((await call('find_agent_sessions', { state: 'blocked' })).out.sessions).toHaveLength(1);
		expect((await call('find_agent_sessions', { origin: 'chat' })).out).toMatchObject({ summary: 'No session matches. 4 sessions in all on box, mac. studio is unreachable, so what runs there is unknown.', sessions: [] });
		expect(await call('find_agent_sessions', { machine: 'desktop' })).toMatchObject({ isError: true, out: { reason: 'unknown_machine' } });
	});
});

describe('read_agent_session', () => {
	it('says when it does not know which session is meant', async () => {
		const w = await mcpOver(agentHost({ terms: [claude('idle', { name: 'api', title: 'Rate limiter' }), claude('idle', { address: 't4', name: 'api', title: 'Migrate tests' })] }));
		const { call } = await w.chat();
		const r = await call('read_agent_session', { session: 'api' });
		expect(r).toMatchObject({ isError: true, out: { reason: 'ambiguous_session', candidates: [{ id: 'box/t3', title: 'Rate limiter' }, { id: 'box/t4', title: 'Migrate tests' }] } });
		expect(await call('read_agent_session', { session: 'migrate' })).toMatchObject({ isError: true, out: { reason: 'unknown_session', candidates: [{ id: 'box/t4' }] } });
		expect(await call('read_agent_session', { session: 'box/t77' })).toMatchObject({ isError: true, out: { reason: 'session_gone' } });
	});

	it('waits for the turn to end, and a timeout is no error', async () => {
		const h = agentHost({ state: 'working', file: [said('hello')] });
		const w = await mcpOver(h);
		const { call } = await w.chat();
		const none = await call('read_agent_session', { session: 'box/t3', wait_seconds: 3 });
		expect(none).toMatchObject({ isError: false, out: { waited: { ended_by: 'timeout' }, turns: [{ running: true, reply: '' }] } });
		const over = call('read_agent_session', { session: 'box/t3', wait_seconds: 15 });
		await new Promise((r) => setTimeout(r, 100));
		h.file.push(replied('done now'), ended());
		h.herdr.apply({ kind: 'event', event: { type: 'status', terminal: 't3', data: { status: { app: 'claude-code', state: 'idle' } } } as never });
		expect((await over).out).toMatchObject({ waited: { ended_by: 'turn_ended' }, turns: [{ running: false, reply: 'done now' }] });
	});

	it('does not take a turn that has only just begun for one that ended', async () => {
		const h = agentHost({ file: [said('hello'), replied('hi'), ended()] });
		const w = await mcpOver(h);
		const { call } = await w.chat();
		await call('read_agent_session', { session: 'box/t3' });
		// The message is in the conversation; hc still says the session rests.
		const line = JSON.parse(said('and now?')) as { timestamp: string };
		line.timestamp = new Date(h.clock.now()).toISOString();
		await h.grow(JSON.stringify(line));
		const r = await call('read_agent_session', { session: 'box/t3' });
		expect(r.out.summary).toContain('has just got a message and has not begun its answer');
		const over = call('read_agent_session', { session: 'box/t3', wait_seconds: 5 });
		await new Promise((x) => setTimeout(x, 60));
		await h.grow(replied('this'), ended());
		expect((await over).out).toMatchObject({ waited: { ended_by: 'turn_ended' }, turns: expect.arrayContaining([expect.objectContaining({ prompt: 'and now?', reply: 'this' })]) });
	});

	it('waits for the reply when hc says the turn is over before the conversation does', async () => {
		const h = agentHost({ state: 'working', file: [said('hello')] });
		const w = await mcpOver(h);
		const { call } = await w.chat();
		await call('read_agent_session', { session: 'box/t3' });
		h.herdr.apply({ kind: 'event', event: { type: 'status', terminal: 't3', data: { status: { app: 'claude-code', state: 'idle' }, status_ms: h.clock.now() } } as never });
		await new Promise((x) => setTimeout(x, 60));
		const early = await call('read_agent_session', { session: 'box/t3' });
		expect(early.out).toMatchObject({ summary: expect.stringContaining('the end of its reply may not be here yet'), turns: [{ reply: '' }] });
		const over = call('read_agent_session', { session: 'box/t3', wait_seconds: 5 });
		await new Promise((x) => setTimeout(x, 60));
		await h.grow(replied('done now'), ended());
		expect((await over).out).toMatchObject({ waited: { ended_by: 'turn_ended' }, turns: [{ running: false, reply: 'done now' }] });
	});

	it('shows the screen of a session without a conversation view, and says why', async () => {
		const h = agentHost({ terms: [codexPlain], hc: (m) => (m.startsWith('terminal.') ? { text: `line\n${MARK}\n`, lines: ['line', MARK] } : undefined) });
		const w = await mcpOver(h);
		const { call } = await w.chat();
		const r = await call('read_agent_session', { session: 'box/t9' });
		expect(r.out).toMatchObject({ view: 'screen', session: { limited: expect.any(String) } });
		expect(r.out.summary).not.toContain(MARK);
	});

	it('cuts a long reply and says how much it left out', async () => {
		const w = await mcpOver(agentHost({ file: [said('p'.repeat(2500)), replied('r'.repeat(7000)), ended()] }));
		const { call } = await w.chat();
		const [t] = (await call('read_agent_session', { session: 't3' })).out.turns;
		expect(t.prompt.length + t.cut.prompt_chars_left_out).toBe(2500);
		expect(t.reply.length + t.cut.reply_chars_left_out).toBe(7000);
	});
});

describe('send_to_agent_session: what became of it', () => {
	it('is `sent` when it was typed and does not show', async () => {
		const h = agentHost();
		const { call } = await (await mcpOver(h)).chat();
		expect(await call('send_to_agent_session', { session: 't3', message: 'go' })).toMatchObject({ isError: false, out: { delivery: 'sent' } });
		expect(h.typed()).toEqual(['go']);
	});

	it('is `held` while it works, and the read shows it', async () => {
		const h = agentHost({ state: 'working', file: [said('hello')] });
		const { call } = await (await mcpOver(h)).chat();
		const r = await call('send_to_agent_session', { session: 't3', message: 'when you are done' });
		expect(r).toMatchObject({ isError: false, out: { delivery: 'held' } });
		expect(r.out.summary).toContain('delivered when that turn ends');
		expect(h.typed()).toEqual([]);
		expect((await call('read_agent_session', { session: 't3' })).out).toMatchObject({ messages: [{ message_id: r.out.message_id, state: 'held', preview: 'when you are done' }] });
	});

	it('goes into the running turn with `now`, and straight in when there is none', async () => {
		const h = taking({ state: 'working', file: [said('hello')] });
		const { call } = await (await mcpOver(h)).chat();
		expect((await call('send_to_agent_session', { session: 't3', message: 'one more thing', when: 'now' })).out.delivery).toBe('delivered');
		expect(h.calls.find((c) => c.method === 'terminal.send')).toEqual({ method: 'terminal.send', terminal: 't3', text: 'one more thing' });
	});

	it('takes the other way in, once and under the same id, when the session began to work in between', async () => {
		let n = 0;
		const h = agentHost({ hc: (m) => {
			if (m !== 'terminal.send') return undefined;
			if (++n > 1) return { started: true };
			h.herdr.apply({ kind: 'event', event: { type: 'status', terminal: 't3', data: { status: { app: 'claude-code', state: 'working' } } } as never });
			throw Object.assign(new Error('it works'), { kind: 'status_mismatch' });
		} });
		const { call } = await (await mcpOver(h)).chat();
		expect((await call('send_to_agent_session', { session: 't3', message: 'go', when: 'now' })).out.delivery).toBe('sent');
		expect(n).toBe(2);
		expect(new Set(h.logs.flatMap((l) => l.match(/mcp-[0-9a-f-]{36}/g) ?? [])).size).toBe(1);
	});

	it('is `not_sent` to a blocked session with `now`, and held for it otherwise', async () => {
		const h = agentHost({ state: 'blocked' });
		const { call } = await (await mcpOver(h)).chat();
		expect(await call('send_to_agent_session', { session: 't3', message: 'go', when: 'now' })).toMatchObject({ isError: true, out: { delivery: 'not_sent', reason: 'blocked' } });
		const held = await call('send_to_agent_session', { session: 't3', message: 'go on' });
		expect(held.out).toMatchObject({ delivery: 'held' });
		expect(held.out.summary).toContain('waiting on an answer');
		expect(h.typed()).toEqual([]);
	});

	it('is `unknown` when hc does not say, and the same words again are not typed a second time', async () => {
		const h = agentHost({ hc: throwing('no answer', 'timeout') });
		const { call } = await (await mcpOver(h)).chat();
		const r = await call('send_to_agent_session', { session: 't3', message: 'go' });
		expect(r).toMatchObject({ isError: false, out: { delivery: 'unknown', message_id: expect.stringMatching(/^mcp-/) } });
		expect(r.out.summary).toMatch(/^Not confirmed/);
		const again = await call('send_to_agent_session', { session: 't3', message: 'go' });
		expect(again.out).toMatchObject({ delivery: 'unknown', message_id: r.out.message_id, repeat_of: { message_id: r.out.message_id, delivery: 'unknown' } });
		expect(h.typed()).toEqual(['go']);
	});

	it('is `unknown`, within the time a gateway gives, when the host does not answer', async () => {
		const h = agentHost({ hc: (m) => (m === 'terminal.send' ? new Promise(() => {}) : undefined) });
		const { call } = await (await mcpOver(h)).chat();
		const began = h.clock.now();
		expect((await call('send_to_agent_session', { session: 't3', message: 'go' })).out.delivery).toBe('unknown');
		expect(h.clock.now() - began).toBeLessThan(23_000);
	});

	it('is `unknown` when the host goes away with the message', async () => {
		const h = agentHost({ hc: (m) => (m === 'terminal.send' ? new Promise(() => {}) : undefined) });
		const w = await mcpOver(h);
		const { call } = await w.chat();
		const r = call('send_to_agent_session', { session: 't3', message: 'go' });
		await until(() => h.typed().length > 0);
		await w.stopHost();
		expect(await r).toMatchObject({ isError: false, out: { delivery: 'unknown', reason: 'no_answer' } });
		await w.startHost();
		expect(h.typed()).toEqual(['go']);
	});

	it('says what became of the first when it is a repeat, and sends it with allow_repeat', async () => {
		const h = taking();
		const { call } = await (await mcpOver(h)).chat();
		const first = await call('send_to_agent_session', { session: 't3', message: 'go' });
		const again = await call('send_to_agent_session', { session: 't3', message: 'go' });
		expect(again).toMatchObject({ isError: false, out: { delivery: 'delivered', message_id: first.out.message_id, repeat_of: { message_id: first.out.message_id, delivery: 'delivered' } } });
		expect(again.out.summary).toContain('was not sent again');
		expect(h.typed()).toEqual(['go']);
		await call('send_to_agent_session', { session: 't3', message: 'go', allow_repeat: true });
		expect(h.typed()).toEqual(['go', 'go']);
	});

	it('is `not_sent`, with why, for a name that fits two, one that is gone, one it cannot type to, and a long one', async () => {
		const h = agentHost({ terms: [claude('idle', { name: 'api' }), claude('idle', { address: 't4', name: 'api' }), codexPlain, shell, claude('idle', { address: 'studio/t1' })] });
		const w = await mcpOver(h, { machines: MACHINES, config: { maxMessageChars: 100 } });
		const { call } = await w.chat();
		const to = async (session: string, message = 'go') => {
			const r = await call('send_to_agent_session', { session, message });
			expect(r).toMatchObject({ isError: true, out: { delivery: 'not_sent' } });
			return r.out.reason;
		};
		expect(await to('api')).toBe('ambiguous_session');
		expect(await to('box/t77')).toBe('session_gone');
		expect(await to('box/t9')).toBe('no_conversation_view');
		expect(await to('box/t8')).toBe('not_an_agent');
		expect(await to('studio/t1')).toBe('machine_unreachable');
		expect(await to('lab/t1')).toBe('unknown_machine');
		expect(await to('box/t3', 'x'.repeat(101))).toBe('message_too_long');
		expect(h.typed()).toEqual([]);
	});
});

describe('a host that is down', () => {
	it('is said for what it is, and the next call finds the host again', async () => {
		const h = taking();
		const w = await mcpOver(h);
		const { call } = await w.chat();
		await call('find_agent_sessions');
		await w.stopHost();
		expect(await call('find_agent_sessions')).toMatchObject({ isError: true, out: { reason: 'host_unavailable' } });
		expect(await call('read_agent_session', { session: 't3' })).toMatchObject({ isError: true, out: { reason: 'host_unavailable' } });
		expect(await call('send_to_agent_session', { session: 't3', message: 'go' })).toMatchObject({ isError: true, out: { delivery: 'not_sent', reason: 'host_unavailable' } });
		expect(await call('start_agent_session', { folder: '/w', message: 'go' })).toMatchObject({ isError: true, out: { started: false, reason: 'host_unavailable' } });
		expect(await call('answer_agent_request', { session: 't3', request_id: 'r', decision: 'deny' })).toMatchObject({ isError: true, out: { outcome: 'not_answered', reason: 'host_unavailable' } });
		await w.startHost();
		expect((await call('send_to_agent_session', { session: 't3', message: 'go' })).out.delivery).toBe('delivered');
		expect(h.typed()).toEqual(['go']);
	});
});

describe('what a session says', () => {
	it('stays out of every summary and of the log', async () => {
		const h = taking({ state: 'blocked', file: [said(`${MARK} prompt`), replied(`${MARK} reply`)], terms: [claude('blocked', { status: { app: 'claude-code', state: 'blocked', kind: 'permission', message: `${MARK} rm -rf` } })] });
		const w = await mcpOver(h);
		const { call } = await w.chat();
		const said_ = [
			await call('find_agent_sessions'),
			await call('read_agent_session', { session: 't3' }),
			await call('send_to_agent_session', { session: 't3', message: 'go', when: 'now' }),
			await call('send_to_agent_session', { session: 't3', message: 'go on' }),
			await call('answer_agent_request', { session: 't3', request_id: 'nope', decision: 'approve' }),
		];
		expect(JSON.stringify(said_)).toContain(MARK);
		for (const r of said_) expect(r.out.summary).not.toContain(MARK);
		expect(w.logs.join('\n')).not.toContain(MARK);
	});
});
