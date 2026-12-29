// SessionService (design 05, 5.5) through join() with a fake protocol 3 link (pageLink.ts), a real HerdrState, a fake hc
// (file.read, terminal.send) and a fake managed App Server: snapshots and patches by rev, prompt
// rows landing, the approval rule, one claim per request, and the targets.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { connectAppServer, type MessageChannel } from '@gjetr/codex';
import { fakeClock } from '@gjetr/protocol';
import type { FeatureMessage } from '@gjetr/engine';
import { HerdrState, parseTerminal } from '@gjetr/herdr';
import { readBindings } from '../src/session/managed.ts';
import type { ManagedCodex } from '../src/session/managed.ts';
import type { TranscriptSource } from '@gjetr/plugin/transcripts';
import { HOOK_MS, LINGER_MS } from '../src/session/held.ts';
import { createSessionService, type SessionAccounts } from '../src/session/service.ts';
import { resolveTarget, WHY } from '../src/session/target.ts';
import { shellLine } from '../src/session/view.ts';
import { pageLink, type DeviceKind } from './pageLink.ts';
import { SessionPage3, SessionSnap3 } from '@gjetr/protocol/v3';

const micro = async (n = 30) => {
	for (let i = 0; i < n; i++) await Promise.resolve();
};

const term = (address: string, o: Record<string, unknown>) => ({ address, argv: ['sh'], cwd: '/w', state: 'live', labels: {}, status: null, turn: 0, title: '', pid: 1, foreground: null, ...o });
const BINDING = 'b1b1b1b1-0000-4000-8000-000000000001';
const codexTerms = [
	term('t1', { labels: { 'gjetr.codex': BINDING, 'gjetr.codex.role': 'server', 'gjetr.codex.sock': '/s/b1.1.sock', 'gjetr.codex.bin': '/bin/codex', 'gjetr.codex.gen': '1', 'gjetr.codex.thread': 'th', 'gjetr.codex.scope': 'cwd:/w' } }),
	term('t2', { argv: ['codex'], status: { app: 'codex', state: 'idle' }, labels: { 'gjetr.codex': BINDING, 'gjetr.codex.role': 'tui', 'gjetr.codex.thread': 'th', 'gjetr.codex.gen': '1' } }),
];
const claudeLabel = (pid: number) => JSON.stringify({ v: 1, session: 'cs1', pid, transcript: '/w/.claude/cs1.jsonl' });
const claudeTerm = (pid: number, fg: number, state = 'idle') => term('t3', { argv: ['claude'], status: { app: 'claude-code', state }, foreground: { pid: fg, cwd: '/w' }, labels: { 'obsidian-herdr.session': claudeLabel(pid) } });

const userLine = (uuid: string, parent: string | null, text: string) => JSON.stringify({ type: 'user', uuid, parentUuid: parent, origin: { kind: 'human' }, message: { role: 'user', content: text }, timestamp: '2026-12-12T10:00:00Z', sessionId: 'cs1' });
const replyLine = (uuid: string, parent: string, id: string, text: string) => JSON.stringify({ type: 'assistant', uuid, parentUuid: parent, message: { id, role: 'assistant', content: [{ type: 'text', text }] }, timestamp: '2026-12-12T10:00:01Z', sessionId: 'cs1' });

/** Real Codex 0.174 command approvals and the replies it took (scripts/record-approvals.ts; NOTICE there). */
const RECORDED = readFileSync(join(import.meta.dirname, '../../../fixtures/conversation/codex/approvals-0.174/messages.jsonl'), 'utf8')
	.split('\n').filter(Boolean).map((l) => JSON.parse(l) as { dir: string; msg: { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown } });
/** Recorded request `id` (0: amend, 1: decline, 2: cancel) on our fake thread, and the reply Codex 0.174 took for it. */
function recorded(id: number) {
	const req = RECORDED.find((l) => l.dir === 'in' && l.msg.method === 'item/commandExecution/requestApproval' && l.msg.id === id)!.msg;
	const reply = RECORDED.find((l) => l.dir === 'out' && l.msg.id === id && 'result' in l.msg)!.msg;
	return { request: { ...req, params: { ...req.params, threadId: 'th' } }, reply };
}

/** A fake managed App Server on a socket: thread/resume answers the scripted thread; requests can be pushed. */
function fakeServer(version = '0.174.0') {
	const replies: unknown[] = [];
	let toClient: ((t: string) => void) | null = null;
	let ended: ((e: { reason: string }) => void) | null = null;
	/** A closing socket: sends are refused, though the end has not come yet. */
	const link = { refuse: false, opens: 0, closes: 0 };
	/** With `on`, thread/resume's answer waits for `release()`: everything else the host asks is answered first. */
	const resume = { on: false, release: (): void => {} };
	const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
	/** What thread/resume answers, newest first (`initialTurnsPage.data`); a test may change it. */
	const turns: unknown[] = [{ id: 'tu1', status: 'completed', startedAt: 1_700_000_000, items: [{ type: 'userMessage', id: 'u1', content: [{ type: 'text', text: 'hello' }] }, { type: 'agentMessage', id: 'a1', text: 'hi there', phase: 'final' }] }];
	const open = async (): Promise<MessageChannel> => (link.opens++, {
		send(text) {
			if (link.refuse) return false;
			const m = JSON.parse(text) as { id?: number | string; method?: string; params?: Record<string, unknown>; result?: unknown };
			if (m.method === undefined) return void replies.push(m);
			if (m.id === undefined) return;
			calls.push({ method: m.method, params: m.params ?? {} });
			let result: unknown = {};
			if (m.method === 'initialize') result = { userAgent: `codex/${version}` };
			if (m.method === 'thread/resume') result = { thread: { id: 'th', turns: [], cwd: '/w', cliVersion: version, status: { type: 'idle' } }, initialTurnsPage: { data: [...turns], nextCursor: null }, approvalPolicy: 'on-request', sandbox: { type: 'workspaceWrite' }, approvalsReviewer: 'user', model: 'gpt-x', reasoningEffort: 'medium' };
			if (m.method === 'model/list') result = { data: [{ model: 'gpt-x', displayName: 'GPT X', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }] }] };
			const answer = (): void => toClient?.(JSON.stringify({ id: m.id, result }));
			if (m.method === 'thread/resume' && resume.on) resume.release = answer;
			else queueMicrotask(answer);
		},
		onMessage(h) {
			toClient = h;
		},
		onEnd(h) {
			ended = h;
		},
		close() {
			link.closes++;
		},
	});
	return {
		open, replies, calls, link, turns, resume,
		push: (msg: unknown) => toClient?.(JSON.stringify(msg)),
		/** The App Server link falls; the thread reconnects after RECONNECT_MS[0]. */
		drop: () => {
			toClient = null;
			ended?.({ reason: 'gone' });
		},
	};
}

async function setup(terms: unknown[], o: { file?: string[]; version?: string; readMs?: number; documents?: Record<string, string>; accounts?: SessionAccounts; queueDir?: string; holdResume?: boolean; localTranscripts?: TranscriptSource; log?: (level: 'info' | 'warn', msg: string) => void; managed?: (w: { herdr: HerdrState; server: ReturnType<typeof fakeServer> }) => Partial<ManagedCodex> } = {}) {
	const clock = fakeClock(Date.parse('2026-12-12T12:00:00Z'));
	const herdr = new HerdrState();
	herdr.apply({ kind: 'snapshot', seq: 1, terminals: terms });
	const server = fakeServer(o.version);
	server.resume.on = o.holdResume ?? false;
	const sent: Array<Record<string, unknown>> = [];
	const file = o.file ?? [];
	/** Each transcript read: where it started and how many lines it answered. */
	const reads: Array<{ offset: number; lines: number }> = [];
	const request = async <T>(method: string, params?: Record<string, unknown>): Promise<T> => {
		if (method === 'file.read') {
			if (String(params?.path).endsWith('.md')) {
				sent.push({ method, ...params });
				const text = o.documents?.[`${params?.on ?? 'local'}:${params?.path}`];
				if (text === undefined) throw Object.assign(new Error('Missing file'), { kind: 'not_found' });
				return { text, first: 1, last: 1, lines: 1 } as T;
			}
			if (o.readMs) await new Promise((r) => clock.after(o.readMs!, () => r(undefined)));
			const offset = Number(params?.offset ?? 1);
			// As hc answers (herdr-core files.rs): an offset past the end is refused, not an empty read.
			if (offset === 0 || (offset > file.length && offset > 1)) throw Object.assign(new Error(`offset ${offset}: the file has ${file.length} lines`), { kind: 'invalid_params' });
			const lines = file.slice(offset - 1, offset - 1 + Number(params?.limit ?? 1e9));
			reads.push({ offset, lines: lines.length });
			return { text: lines.map((l) => `${l}\n`).join(''), first: offset, last: offset + lines.length - 1, lines: file.length } as T;
		}
		sent.push({ method, ...params });
		return {} as T;
	};
	let requireTap = false;
	const liveOptions = { cos: ['fused', 'stock'], codex: ['fused', 'stock', 'mediated'], claude: ['mediated'] };
	let live = { cos: 'fused', codex: 'fused', claude: 'mediated' };
	const svc = createSessionService({
		herdr, request, clock, hostId: 'h',
		connectCodex: () => connectAppServer(server.open, { client: { name: 't', version: '0' }, clock, unhandled: 'leave' }),
		managed: (o.managed?.({ herdr, server }) ?? {}) as ManagedCodex,
		settings: { get: () => ({ requireTap, parkAfterSec: 15, live, liveOptions }), set: (v) => { requireTap = v.requireTap ?? requireTap; live = v.live ?? live; } },
		...(o.accounts ? { accounts: o.accounts } : {}),
		...(o.queueDir ? { queueDir: o.queueDir } : {}),
		...(o.localTranscripts ? { localTranscripts: o.localTranscripts } : {}),
		...(o.log ? { log: o.log, trace: true } : {}),
	});
	const step = async (ms = 200) => {
		await micro();
		clock.advance(ms);
		await micro();
	};
	const link = (kind: DeviceKind = 'phone', name?: string) => pageLink(svc, step, kind, name);
	return { clock, herdr, svc, server, sent, file, reads, step, link, setTap: (v: boolean) => (requireTap = v) };
}

describe('SessionService: the account a session runs on (design 10)', () => {
	it('is in the info when known, and a change goes out as a patch', async () => {
		let account: string | undefined = 'acc-1';
		let touch = () => {};
		const asked: Array<[string | undefined, boolean]> = [];
		const host = await setup([claudeTerm(42, 42)], {
			file: [userLine('u1', null, 'hello')],
			accounts: { of: (t, cos) => (asked.push([t?.address, cos]), account), bind: (fn) => (touch = fn) },
		});
		const phone = host.link();
		await phone.follow('t3');
		await host.step();
		expect(phone.snaps().at(-1)!.info.account).toBe('acc-1');
		expect(asked.at(-1)).toEqual(['t3', false]);
		account = 'acc-2';
		touch();
		await host.step();
		expect(phone.patches().at(-1)!.info?.account).toBe('acc-2');
		account = undefined;
		touch();
		await host.step();
		const info = phone.patches().at(-1)!.info!;
		expect('account' in info).toBe(false);
	});
});

describe('SessionService: linked Markdown', () => {
	it('reads only references in the open session and uses that agent’s working directory and machine', async () => {
		const local = claudeTerm(42, 42);
		const remote = { ...local, address: 'remote/t3' };
		const transcript = [
			userLine('u1', null, 'Open /w/private.md'),
			replyLine('a1', 'u1', 'a1', 'Read `docs/spec.md` or [the missing file](missing.md).'),
		];
		const host = await setup([local], { file: transcript, documents: { 'local:/w/docs/spec.md': '# Local spec' } });
		const other = await setup([remote], { file: transcript, documents: { 'remote:/w/docs/spec.md': '# Remote spec' } });
		for (const [server, address, content, machine] of [[host, 't3', '# Local spec', {}], [other, 'remote/t3', '# Remote spec', { on: 'remote' }]] as const) {
			const phone = server.link();
			const ref = { t: 'session.readMarkdown', sessionKey: 'claude:cs1', reference: 'docs/spec.md' } as const;
			await phone.send({ ...ref, reqId: 'closed' });
			expect(phone.of('error').at(-1)).toMatchObject({ reqId: 'closed', code: 'stale' });
			await phone.follow(address);
			await server.step();
			expect(server.sent.filter((m) => m.method === 'file.read')).toEqual([]);
			await phone.send({ ...ref, reqId: 'unlinked', reference: '/w/private.md' });
			expect(phone.of('error').at(-1)).toMatchObject({ reqId: 'unlinked', code: 'unlinked-file' });
			expect(server.sent.filter((m) => m.method === 'file.read')).toEqual([]);
			await phone.send({ ...ref, reqId: 'read' });
			expect(phone.of('session.markdown').at(-1)).toMatchObject({ reqId: 'read', name: 'spec.md', text: content });
			expect(server.sent.at(-1)).toEqual({ method: 'file.read', path: '/w/docs/spec.md', offset: 1, ...machine });
			await phone.send({ ...ref, reqId: 'missing', reference: 'missing.md' });
			expect(phone.of('error').at(-1)).toMatchObject({ reqId: 'missing', code: 'file-not-found' });
		}
	});

	it('reads a file linked from a plan (ExitPlanMode), as the page shows it', async () => {
		const plan = JSON.stringify({ type: 'assistant', uuid: 'a1', parentUuid: 'u1', message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 'tp1', name: 'ExitPlanMode', input: { plan: 'Follow [the plan](docs/plan.md).' } }] }, timestamp: '2026-12-12T10:00:01Z', sessionId: 'cs1' });
		const host = await setup([claudeTerm(42, 42)], { file: [userLine('u1', null, 'plan it'), plan], documents: { 'local:/w/docs/plan.md': '# Plan' } });
		const phone = host.link();
		await phone.follow('t3');
		await host.step();
		await phone.send({ t: 'session.readMarkdown', reqId: 'r', sessionKey: 'claude:cs1', reference: 'docs/plan.md' });
		expect(phone.of('session.markdown').at(-1)).toMatchObject({ reqId: 'r', name: 'plan.md', text: '# Plan' });
	});

	it('opens a Codex file citation with a line range and reports a document that cannot fit the wire', async () => {
		const host = await setup(codexTerms, { documents: { 'local:/tmp/Feature spec.md': '# Spec', 'local:/tmp/large.md': 'æ'.repeat(150_000) } });
		const phone = host.link();
		await phone.follow('t2');
		await host.step();
		const sessionKey = phone.snaps().at(-1)!.sessionKey;
		host.server.push({ method: 'item/completed', params: {
			threadId: 'th',
			turnId: 'tu1',
			item: { type: 'agentMessage', id: 'a2', text: ':codex-file-citation{path="/tmp/Feature spec.md#L3-L4" purpose="output"} and [another file](/tmp/large.md)' },
		} });
		await host.step();
		await phone.send({ t: 'session.readMarkdown', reqId: 'spec', sessionKey, reference: '/tmp/Feature spec.md' });
		expect(phone.of('session.markdown').at(-1)).toMatchObject({ reqId: 'spec', name: 'Feature spec.md', text: '# Spec' });
		await phone.send({ t: 'session.readMarkdown', reqId: 'large', sessionKey, reference: '/tmp/large.md' });
		expect(phone.of('error').at(-1)).toMatchObject({ reqId: 'large', code: 'file-too-large' });
	});
});

describe('SessionService: images (ADR-0018)', () => {
	const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
	const transcript = [
		userLine('u1', null, 'Look at it'),
		JSON.stringify({ type: 'assistant', uuid: 'a1', parentUuid: 'u1', message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 'tr1', name: 'Read', input: { file_path: '/tmp/a.png' } }] }, timestamp: '2026-12-12T10:00:01Z', sessionId: 'cs1' }),
		JSON.stringify({ type: 'user', uuid: 'r1', parentUuid: 'a1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tr1', content: [
			{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PIXEL } },
			{ type: 'image', source: { type: 'base64', data: '/9j/AAAA' } },
		] }] }, timestamp: '2026-12-12T10:00:02Z', sessionId: 'cs1' }),
	];

	it('serves an image the session names, from its transcript, and nothing else', async () => {
		const host = await setup([claudeTerm(42, 42)], { file: transcript });
		const phone = host.link();
		const ask = { t: 'session.readImage', sessionKey: 'claude:cs1', record: 'r1', index: 0 } as const;
		await phone.send({ ...ask, reqId: 'closed' });
		expect(phone.of('error').at(-1)).toMatchObject({ reqId: 'closed', code: 'stale' });
		await phone.follow('t3');
		await host.step();
		await phone.send({ ...ask, reqId: 'png' });
		await micro();
		expect(phone.of('session.image').at(-1)).toEqual({ v: 1, t: 'session.image', reqId: 'png', mediaType: 'image/png', data: PIXEL });
		// No media type in the transcript: told by its bytes.
		await phone.send({ ...ask, reqId: 'jpeg', index: 1 });
		await micro();
		expect(phone.of('session.image').at(-1)).toMatchObject({ reqId: 'jpeg', mediaType: 'image/jpeg', data: '/9j/AAAA' });
		await phone.send({ ...ask, reqId: 'none', index: 2 });
		expect(phone.of('error').at(-1)).toMatchObject({ reqId: 'none', code: 'image-not-found' });
		await phone.send({ ...ask, reqId: 'prompt', record: 'u1' });
		expect(phone.of('error').at(-1)).toMatchObject({ reqId: 'prompt', code: 'image-not-found' });
	});
});

describe('targets', () => {
	const parse = (t: unknown) => parseTerminal(t)!;
	it('reads the source of each kind of terminal', () => {
		const all = [...codexTerms, claudeTerm(42, 42)].map(parse);
		const b = readBindings(all);
		expect(resolveTarget(all[1]!, b)).toMatchObject({ via: 'thread', key: `codex:${BINDING}:th`, addr: 't2' });
		expect(resolveTarget(all[0]!, b)).toMatchObject({ via: 'thread', addr: 't2' });
		expect(resolveTarget(all[2]!, b)).toMatchObject({ via: 'transcript', key: 'claude:cs1', path: '/w/.claude/cs1.jsonl', machine: null });
		expect(resolveTarget(parse(claudeTerm(42, 77)), b)).toEqual({ via: 'none', why: WHY.stalePid, agent: 'claude-code' });
		expect(resolveTarget(parse(term('t4', { argv: ['claude'], status: { app: 'claude-code', state: 'idle' } })), b)).toMatchObject({ why: WHY.noHook });
		expect(resolveTarget(parse(term('t5', { argv: ['codex'], status: { app: 'codex', state: 'idle' } })), b)).toMatchObject({ why: WHY.plainCodex });
		const draft = parse(term('t6', { labels: { 'gjetr.codex': 'd2', 'gjetr.codex.role': 'server', 'gjetr.codex.sock': '/s/d2.1.sock', 'gjetr.codex.bin': '/bin/codex' } }));
		expect(resolveTarget(draft, readBindings([draft]))).toMatchObject({ via: 'draft', key: 'codex:d2:new' });
		const remote = parse({ ...codexTerms[0], address: 'mac/t1' });
		expect(resolveTarget(remote, readBindings([remote]))).toMatchObject({ via: 'none', why: WHY.remoteCodex });
	});
});

describe('SessionService: managed Codex', () => {
	it('opens a thread, shows a command approval, answers it once, and keeps the approval rule', async () => {
		const t = await setup(codexTerms);
		const phone = t.link('phone');
		expect(phone.of('host.settings')[0]).toMatchObject({ requireTap: false });
		await phone.follow('t2');
		await t.step();
		await t.step();
		let h = phone.held();
		expect(h.turns.map((x) => x.prompt)).toEqual(['hello']);
		const key = phone.snaps().at(-1)!.sessionKey;
		expect(key).toBe(`codex:${BINDING}:th`);
		expect(phone.snaps().at(-1)!.info).toMatchObject({ agent: 'codex', agentVersion: '0.174.0', mode: { current: { id: 'ask' } } });

		t.server.push({ method: 'turn/started', params: { threadId: 'th', turn: { id: 'tu2', status: 'inProgress', items: [], startedAt: 1_700_000_100 } } });
		t.server.push({ method: 'item/started', params: { threadId: 'th', turnId: 'tu2', item: { type: 'commandExecution', id: 'c1', command: 'npm test', status: 'inProgress' } } });
		t.server.push({ id: 5, method: 'item/commandExecution/requestApproval', params: { threadId: 'th', turnId: 'tu2', itemId: 'c1', command: 'npm test', cwd: '/w', availableDecisions: ['accept', 'acceptForSession', 'cancel'] } });
		await t.step();
		h = phone.held();
		expect(h.pending).toMatchObject({ kind: 'codex-command', id: `${BINDING}:1:5`, decisions: ['accept', 'acceptForSession', 'decline', 'cancel'], state: 'open' });
		expect(t.svc.extras(parseTerminal(codexTerms[1])!).request).toMatchObject({ kind: 'codex-command', decidable: true });

		// requireTap on: links on the local token (whatever kind they claim) and voice are refused, nothing is sent.
		t.setTap(true);
		for (const kind of ['cli', 'local', 'mod'] as const) {
			const cli = t.link(kind);
			await cli.follow('t2');
			await cli.send({ t: 'session.answer', reqId: 'a0', sessionKey: key, requestId: h.pending!.id, answer: { t: 'codex', decision: 'accept' } });
			expect(cli.of('error').at(-1)).toMatchObject({ reqId: 'a0', code: 'tap-required' });
			await cli.send({ t: 'term.decide', reqId: 'd0', addr: 't2', requestId: h.pending!.id, decision: 'approve' });
			expect(cli.of('error').at(-1)).toMatchObject({ reqId: 'd0', code: 'tap-required' });
		}
		expect(await t.svc.engine.answer('t2', h.pending!.id, 'approve', 'voice')).toMatchObject({ outcome: 'refused', code: 'tap-required' });
		expect(t.server.replies).toEqual([]);

		// The phone's answer is always taken; the second one is gone (one claim per request).
		await phone.send({ t: 'session.answer', reqId: 'a1', sessionKey: key, requestId: h.pending!.id, answer: { t: 'codex', decision: 'accept' } });
		expect(phone.of('session.answered').at(-1)).toMatchObject({ reqId: 'a1', ok: true, outcome: 'sent', sent: 'Allow (accept)' });
		await phone.send({ t: 'term.decide', reqId: 'd1', addr: 't2', requestId: h.pending!.id, decision: 'deny' });
		expect(phone.of('session.answered').at(-1)).toMatchObject({ reqId: 'd1', ok: false, outcome: 'gone' });
		expect(t.server.replies).toEqual([{ id: 5, result: { decision: 'accept' } }]);
		expect(phone.held().pending).toMatchObject({ state: 'sent', answerable: { now: 'terminal' } });

		// Resolved: the card goes, the call runs.
		t.server.push({ method: 'serverRequest/resolved', params: { threadId: 'th', requestId: 5 } });
		await t.step();
		expect(phone.held().pending).toBeNull();
	});

	it('voice and CoS approve with the lasting decision when Codex offers it', async () => {
		const t = await setup(codexTerms);
		const phone = t.link('phone');
		await phone.follow('t2');
		await t.step();
		t.server.push({ id: 9, method: 'item/commandExecution/requestApproval', params: { threadId: 'th', turnId: 'tu1', itemId: 'cx', command: 'ls', cwd: '/w', availableDecisions: ['accept', 'acceptForSession'] } });
		await t.step();
		const id = (await t.svc.engine.pending('t2'))!.id;
		expect(await t.svc.engine.answer('t2', id, 'approve', 'voice')).toMatchObject({ outcome: 'sent', sent: 'Allow for this session (acceptForSession)' });
		expect(t.server.replies).toEqual([{ id: 9, result: { decision: 'acceptForSession' } }]);
	});

	it('prompts with turn/start and our clientUserMessageId; the row lands on its clientId', async () => {
		const t = await setup(codexTerms);
		const phone = t.link('phone');
		await phone.follow('t2');
		await t.step();
		const key = phone.snaps().at(-1)!.sessionKey;
		await phone.send({ t: 'session.prompt', reqId: 'p1', sessionKey: key, promptId: 'pr1', text: 'run it', when: 'now' });
		expect(t.server.calls.find((c) => c.method === 'turn/start')?.params).toMatchObject({ threadId: 'th', clientUserMessageId: 'gjetr:h:pr1', input: [{ type: 'text', text: 'run it' }] });
		expect(phone.of('ack').map((a) => a.reqId)).toContain('p1');
		await t.step();
		expect(phone.held().rows).toMatchObject([{ promptId: 'pr1', state: 'sent' }]);
		t.server.push({ method: 'item/started', params: { threadId: 'th', turnId: 'tu3', item: { type: 'userMessage', id: 'u3', clientId: 'gjetr:h:pr1', content: [{ type: 'text', text: 'run it' }] } } });
		await t.step();
		expect(phone.held().rows).toEqual([]);
		await phone.send({ t: 'session.prompt', reqId: 'p2', sessionKey: key, promptId: 'pr2', text: 'more', when: 'steer' });
		expect(t.server.calls.find((c) => c.method === 'turn/steer')?.params).toMatchObject({ expectedTurnId: 'tu3', clientUserMessageId: 'gjetr:h:pr2' });
	});

	it('runs Codex\u2019s own commands as their calls, leaving no row, and none but a rename while a turn runs', async () => {
		const t = await setup(codexTerms, { queueDir: mkdtempSync(join(tmpdir(), 'gjetr-queue-')) });
		const phone = t.link('phone');
		await phone.follow('t2');
		await t.step();
		const sessionKey = phone.snaps().at(-1)!.sessionKey;
		let n = 0;
		const send = async (text: string, when: 'now' | 'steer' | 'queue' = 'now') => {
			const reqId = `c${++n}`;
			await phone.send({ t: 'session.prompt', reqId, sessionKey, promptId: `p-${reqId}`, text, when });
			await t.step();
			return phone.of('error').find((e) => e.reqId === reqId)?.code ?? 'ack';
		};
		const ran = () => t.server.calls.filter((c) => ['thread/compact/start', 'thread/name/set', 'review/start', 'turn/start', 'turn/steer'].includes(c.method)).map((c) => [c.method, c.params]);
		expect([await send('/compact'), await send('/rename The plan'), await send('/review'), await send('/review the parser'), await send('/rename')]).toEqual(['ack', 'ack', 'ack', 'ack', 'unsupported']);
		const all = [
			['thread/compact/start', { threadId: 'th' }],
			['thread/name/set', { threadId: 'th', name: 'The plan' }],
			['review/start', { threadId: 'th', target: { type: 'uncommittedChanges' } }],
			['review/start', { threadId: 'th', target: { type: 'custom', instructions: 'the parser' } }],
		];
		expect(ran()).toEqual(all);
		expect(phone.held().rows).toEqual([]);

		t.server.push({ method: 'turn/started', params: { threadId: 'th', turn: { id: 'tu2', status: 'inProgress', items: [], startedAt: 1_700_000_100 } } });
		await t.step();
		expect([await send('/compact'), await send('/compact', 'steer'), await send('/rename Two', 'steer'), await send('/compact', 'queue')]).toEqual(['busy', 'unsupported', 'ack', 'ack']);
		expect(ran().slice(all.length)).toEqual([['thread/name/set', { threadId: 'th', name: 'Two' }]]);
		expect(phone.held().rows).toMatchObject([{ text: '/compact', state: 'queued' }]);
		t.server.push({ method: 'turn/completed', params: { threadId: 'th', turn: { id: 'tu2', status: 'completed', items: [], startedAt: 1_700_000_100, completedAt: 1_700_000_200 } } });
		await t.step();
		await t.step();
		expect(ran().at(-1)).toEqual(['thread/compact/start', { threadId: 'th' }]);
		expect(phone.held().rows).toEqual([]);
	});

	// The plugin's turn has a prompt's words; the images it came with are counted from the thread's own items.
	it('shows a prompt of images alone as a prompt, read or as it arrives', async () => {
		const t = await setup(codexTerms);
		const image = { type: 'image', url: 'data:image/png;base64,AAAA' };
		// The page is newest first.
		t.server.turns.unshift(
			{ id: 'tu3', status: 'completed', startedAt: 1_700_000_200, items: [{ type: 'userMessage', id: 'u3', content: [{ type: 'text', text: 'and this' }, image] }] },
			{ id: 'tu2', status: 'completed', startedAt: 1_700_000_100, items: [{ type: 'userMessage', id: 'u2', content: [image, { type: 'localImage', path: '/tmp/shot.png' }] }, { type: 'agentMessage', id: 'a2', text: 'Two images.', phase: 'final' }] },
		);
		const phone = t.link('phone');
		await phone.follow('t2');
		await t.step();
		expect(phone.held().turns.map((x) => [x.prompt, x.promptImages])).toEqual([['hello', undefined], ['', 2], ['and this', 1]]);
		t.server.push({ method: 'turn/started', params: { threadId: 'th', turn: { id: 'tu4', status: 'inProgress', items: [], startedAt: 1_700_000_300 } } });
		t.server.push({ method: 'item/started', params: { threadId: 'th', turnId: 'tu4', item: { type: 'userMessage', id: 'u4', content: [image] } } });
		await t.step();
		expect([phone.held().turns.at(-1)!.prompt, phone.held().turns.at(-1)!.promptImages]).toEqual(['', 1]);
	});

	it('queues a prompt while a turn runs and starts a turn with it when that one ends, with nobody connected', async () => {
		const t = await setup(codexTerms, { queueDir: mkdtempSync(join(tmpdir(), 'gjetr-queue-')) });
		const phone = t.link('phone');
		await phone.follow('t2');
		await t.step();
		const key = phone.snaps().at(-1)!.sessionKey;
		t.server.push({ method: 'turn/started', params: { threadId: 'th', turn: { id: 'tu2', status: 'inProgress', items: [], startedAt: 1_700_000_100 } } });
		await t.step();
		await phone.send({ t: 'session.prompt', reqId: 'q1', sessionKey: key, promptId: 'pq1', text: 'then this', when: 'queue' });
		expect(phone.of('ack').map((a) => a.reqId)).toContain('q1');
		expect(phone.held().rows).toMatchObject([{ promptId: 'pq1', state: 'queued' }]);
		expect(t.server.calls.some((c) => c.method === 'turn/start')).toBe(false);
		phone.close();
		await t.step(LINGER_MS + 1000);
		t.server.push({ method: 'turn/completed', params: { threadId: 'th', turn: { id: 'tu2', status: 'completed', items: [], startedAt: 1_700_000_100, completedAt: 1_700_000_200 } } });
		await t.step();
		await t.step();
		expect(t.server.calls.find((c) => c.method === 'turn/start')?.params).toMatchObject({ threadId: 'th', clientUserMessageId: 'gjetr:h:pq1', input: [{ type: 'text', text: 'then this' }] });
	});

	it('sends a prompt the queue file brought back once the thread is read and at rest, with nobody connected', async () => {
		const queueDir = mkdtempSync(join(tmpdir(), 'gjetr-queue-'));
		const before = await setup(codexTerms, { queueDir });
		const phone = before.link('phone');
		await phone.follow('t2');
		await before.step();
		const key = phone.snaps().at(-1)!.sessionKey;
		before.server.push({ method: 'turn/started', params: { threadId: 'th', turn: { id: 'tu2', status: 'inProgress', items: [], startedAt: 1_700_000_100 } } });
		await before.step();
		await phone.send({ t: 'session.prompt', reqId: 'q1', sessionKey: key, promptId: 'pq1', text: 'then this', when: 'queue' });
		expect(phone.held().rows).toMatchObject([{ promptId: 'pq1', state: 'queued' }]);
		// The host stops there and starts again. The thread it resumes is at rest and is the last thing to
		// answer (the model list came first), so nothing after it wakes the queue.
		const after = await setup(codexTerms, { queueDir, holdResume: true });
		await after.step(600);
		await after.step();
		expect(after.server.calls.some((c) => c.method === 'model/list')).toBe(true);
		after.server.resume.release();
		await after.step();
		await after.step();
		expect(after.server.calls.find((c) => c.method === 'turn/start')?.params).toMatchObject({ threadId: 'th', clientUserMessageId: 'gjetr:h:pq1', input: [{ type: 'text', text: 'then this' }] });
	});

	// A Codex started from the phone's New agent: its server terminal (t1) is the line until the first
	// prompt; ManagedCodex.first starts the thread, labels the server with it and starts the TUI (t2),
	// which carries the line from then on (790749d). The phone opens the session on t1, then on t2.
	describe('a fresh one, from its server terminal to its TUI at the first turn', () => {
		const fresh = 'f2f2f2f2-0000-4000-8000-000000000002';
		const serverLabels = { 'gjetr.codex': fresh, 'gjetr.codex.role': 'server', 'gjetr.codex.sock': '/s/f2.1.sock', 'gjetr.codex.bin': '/bin/codex', 'gjetr.codex.gen': '1', 'gjetr.codex.scope': 'cwd:/w' };
		const firstTurn = (clientId: string) => ({
			id: 'tu1', status: 'inProgress', startedAt: 1_700_000_000,
			items: [{ type: 'userMessage', id: 'u1', clientId, content: [{ type: 'text', text: 'build it' }] }, { type: 'agentMessage', id: 'a1', text: 'On it.', phase: 'commentary' }],
		});
		/**
		 * ManagedCodex.first as it runs: turn/start, the thread label on the server (the commit point), the TUI.
		 * `labelLate`: hc's label event comes only after it answered, when the test calls `commit`.
		 */
		function managed(labelLate = false) {
			const firsts: string[] = [];
			let commit = () => {};
			const make = ({ herdr, server }: { herdr: HerdrState; server: ReturnType<typeof fakeServer> }): Partial<ManagedCodex> => ({
				async first(_b, _text, clientId) {
					firsts.push(clientId);
					server.turns.splice(0, server.turns.length, firstTurn(clientId));
					commit = () => {
						herdr.apply({ kind: 'event', event: { type: 'labels', terminal: 't1', data: { labels: { ...serverLabels, 'gjetr.codex.thread': 'th' } } } as never });
						herdr.apply({ kind: 'event', event: { type: 'created', terminal: 't2', data: term('t2', { argv: ['codex'], status: { app: 'codex', state: 'working' }, labels: { 'gjetr.codex': fresh, 'gjetr.codex.role': 'tui', 'gjetr.codex.thread': 'th', 'gjetr.codex.gen': '1', 'gjetr.codex.server': 't1' } }) } as never });
					};
					if (!labelLate) commit();
					return { threadId: 'th', tui: 't2' };
				},
			});
			return { firsts, make, commit: () => commit() };
		}

		async function started(labelLate = false) {
			const m = managed(labelLate);
			const t = await setup([term('t1', { labels: serverLabels })], { queueDir: mkdtempSync(join(tmpdir(), 'gjetr-queue-')), managed: m.make });
			const phone = t.link('phone');
			await phone.follow('t1');
			const draft = phone.snaps().at(-1)!;
			expect(draft).toMatchObject({ sessionKey: `codex:${fresh}:new`, addr: 't1', turns: [] });
			await phone.send({ t: 'session.prompt', reqId: 'p1', sessionKey: draft.sessionKey, promptId: 'pr1', text: 'build it', when: 'now' });
			await t.step();
			expect(m.firsts).toEqual(['gjetr:h:pr1']);
			expect(phone.of('ack').map((a) => a.reqId)).toContain('p1');
			if (labelLate) {
				expect(phone.held().rows).toMatchObject([{ promptId: 'pr1', state: 'sent' }]);
				m.commit();
			}
			await t.step();
			await t.step();
			return { t, phone, key: `codex:${fresh}:th` };
		}

		it('the link follows it: the thread replaces the draft, the TUI carries it, and the first prompt lands', async () => {
			const { t, phone, key } = await started();
			const moved = phone.snaps().find((s) => s.replaces === `codex:${fresh}:new`);
			expect(moved).toMatchObject({ sessionKey: key });
			// The phone follows the line to the TUI and opens it there: the same session.
			await phone.follow('t2');
			expect(phone.snaps().at(-1)).toMatchObject({ sessionKey: key, addr: 't2' });
			await t.step();
			let h = phone.held();
			expect(h.turns.map((x) => [x.prompt, x.entries.map((i) => i.kind)])).toEqual([['build it', ['text']]]);
			// The first prompt's row leaves `sending`: it landed in the turn, so it is gone.
			expect(h.rows).toEqual([]);

			// The turn goes on: a command waits on an approval, and the link gets the card.
			t.server.push({ method: 'item/started', params: { threadId: 'th', turnId: 'tu1', item: { type: 'commandExecution', id: 'c1', command: 'npm test', status: 'inProgress' } } });
			t.server.push({ id: 7, method: 'item/commandExecution/requestApproval', params: { threadId: 'th', turnId: 'tu1', itemId: 'c1', command: 'npm test', cwd: '/w', availableDecisions: ['accept', 'cancel'] } });
			await t.step();
			h = phone.held();
			expect(h.pending).toMatchObject({ kind: 'codex-command', id: `${fresh}:1:7`, state: 'open' });

			// A prompt queued meanwhile is held on the host, and a row action on it is taken.
			await phone.send({ t: 'session.prompt', reqId: 'q1', sessionKey: key, promptId: 'pq1', text: 'then this', when: 'queue' });
			expect(phone.of('ack').map((a) => a.reqId)).toContain('q1');
			expect(phone.held().rows).toMatchObject([{ promptId: 'pq1', state: 'queued' }]);
			await phone.send({ t: 'session.queue', reqId: 'q2', sessionKey: key, promptId: 'pq1', action: 'discard' });
			expect(phone.of('ack').map((a) => a.reqId)).toContain('q2');
			expect(phone.of('error')).toEqual([]);

			// The turn ends: the link hears it.
			t.server.push({ method: 'serverRequest/resolved', params: { threadId: 'th', requestId: 7 } });
			t.server.push({ method: 'turn/completed', params: { threadId: 'th', turn: { id: 'tu1', status: 'completed', items: [], startedAt: 1_700_000_000, completedAt: 1_700_000_050 } } });
			await t.step();
			h = phone.held();
			expect(h.pending).toBeNull();
			expect(h.turns.at(-1)?.live).toBe(false);
			expect(h.rows).toEqual([]);
		});

		it('a row already sent when hc\'s label comes moves along and lands', async () => {
			const { t, phone, key } = await started(true);
			expect(phone.snaps().find((s) => s.replaces === `codex:${fresh}:new`)).toMatchObject({ sessionKey: key });
			await t.step();
			expect(phone.held().rows).toEqual([]);
		});
	});
});

describe('SessionService: Codex 0.174 decisions (recorded)', () => {
	async function opened(version?: string) {
		const t = await setup(codexTerms, version ? { version } : {});
		const phone = t.link('phone');
		await phone.follow('t2');
		await t.step();
		return { t, phone, key: phone.snaps().at(-1)!.sessionKey };
	}

	it('shows Allow always with the rule it adds, and voice approves with it in Codex\'s tagged shape', async () => {
		const { t, phone } = await opened();
		const amend = recorded(0);
		t.server.push(amend.request);
		await t.step();
		const card = (await t.svc.engine.pending('t2'));
		expect(card).toMatchObject({
			kind: 'codex-command',
			decisions: ['accept', 'acceptWithExecpolicyAmendment', 'decline', 'cancel'],
			amendment: shellLine(['/usr/bin/bash', '-lc', 'echo amend >> /rig/count && echo 42']),
		});
		expect(phone.held().pending).toMatchObject({ amendment: "/usr/bin/bash -lc 'echo amend >> /rig/count && echo 42'" });
		expect(await t.svc.engine.answer('t2', card!.id, 'approve', 'cos')).toMatchObject({ outcome: 'sent', sent: 'Allow always (acceptWithExecpolicyAmendment)' });
		// The very reply real Codex 0.174 took (and wrote a prefix_rule for).
		expect(t.server.replies).toEqual([amend.reply]);
	});

	it('takes Allow always from the card, and a plain accept stays one decision', async () => {
		const { t, phone, key } = await opened();
		const amend = recorded(0);
		t.server.push(amend.request);
		await t.step();
		const id = phone.held().pending!.id;
		await phone.send({ t: 'session.answer', reqId: 'a1', sessionKey: key, requestId: id, answer: { t: 'codex', decision: 'acceptWithExecpolicyAmendment' } });
		expect(phone.of('session.answered').at(-1)).toMatchObject({ reqId: 'a1', ok: true, sent: 'Allow always (acceptWithExecpolicyAmendment)' });
		expect(t.server.replies).toEqual([amend.reply]);

		const again = await opened();
		again.t.server.push(recorded(0).request);
		await again.t.step();
		await again.phone.send({ t: 'term.decide', reqId: 'd1', addr: 't2', requestId: again.phone.held().pending!.id, decision: 'approve' });
		expect(again.t.server.replies).toEqual([{ id: 0, result: { decision: 'accept' } }]);
	});

	it('denies with decline on 0.174 (taken there unlisted), and with cancel where decline is not known', async () => {
		const tested = await opened();
		const decline = recorded(1);
		tested.t.server.push(decline.request);
		await tested.t.step();
		expect((await tested.t.svc.engine.pending('t2'))).toMatchObject({ decisions: ['accept', 'acceptWithExecpolicyAmendment', 'decline', 'cancel'] });
		await tested.phone.send({ t: 'term.decide', reqId: 'd1', addr: 't2', requestId: tested.phone.held().pending!.id, decision: 'deny' });
		expect(tested.phone.of('session.answered').at(-1)).toMatchObject({ reqId: 'd1', ok: true, sent: 'Deny (decline)' });
		expect(tested.t.server.replies).toEqual([decline.reply]);

		// A version we have not tested: decline is not offered, so deny is cancel (the recorded reply to request 2).
		const untested = await opened('0.175.0');
		const cancel = recorded(2);
		untested.t.server.push(cancel.request);
		await untested.t.step();
		const card = (await untested.t.svc.engine.pending('t2'))!;
		expect(card).toMatchObject({ decisions: ['accept', 'acceptWithExecpolicyAmendment', 'cancel'] });
		expect(untested.t.svc.extras(parseTerminal(codexTerms[1])!).request).toMatchObject({ decidable: true });
		expect(await untested.t.svc.engine.answer('t2', card.id, 'deny', 'voice')).toMatchObject({ outcome: 'sent', sent: 'Deny and stop (cancel)' });
		expect(untested.t.server.replies).toEqual([cancel.reply]);
	});

	it('is decidable only with both a yes and a no', async () => {
		const { t } = await opened('0.175.0');
		t.server.push({ id: 3, method: 'item/commandExecution/requestApproval', params: { threadId: 'th', turnId: 'tu1', itemId: 'cz', command: 'ls', cwd: '/w', availableDecisions: ['accept'] } });
		await t.step();
		expect((await t.svc.engine.pending('t2'))).toMatchObject({ decisions: ['accept'] });
		expect(t.svc.extras(parseTerminal(codexTerms[1])!).request).toMatchObject({ decidable: false });
		expect(await t.svc.engine.answer('t2', (await t.svc.engine.pending('t2'))!.id, 'deny', 'voice')).toMatchObject({ outcome: 'refused', code: 'unsupported' });
		expect(t.server.replies).toEqual([]);
	});

	it('claims a request only once the answer went out; a failed send leaves it open', async () => {
		const { t, phone, key } = await opened();
		t.server.push(recorded(0).request);
		await t.step();
		const id = phone.held().pending!.id;
		t.server.link.refuse = true;
		await phone.send({ t: 'term.decide', reqId: 'd1', addr: 't2', requestId: id, decision: 'approve' });
		expect(phone.of('error').at(-1)).toMatchObject({ reqId: 'd1', code: 'unavailable' });
		expect(phone.held().pending).toMatchObject({ id, state: 'open' });
		t.server.link.refuse = false;
		await phone.send({ t: 'session.answer', reqId: 'a2', sessionKey: key, requestId: id, answer: { t: 'codex', decision: 'accept' } });
		expect(phone.of('session.answered').at(-1)).toMatchObject({ reqId: 'a2', ok: true, outcome: 'sent' });
		expect(t.server.replies).toEqual([{ id: 0, result: { decision: 'accept' } }]);
	});

	it('an answer while the link is down is refused; the replay on the new epoch is answered', async () => {
		const { t, phone } = await opened();
		const amend = recorded(0);
		t.server.push(amend.request);
		await t.step();
		const id = phone.held().pending!.id;
		t.server.drop();
		await t.step(10);
		await phone.send({ t: 'term.decide', reqId: 'd1', addr: 't2', requestId: id, decision: 'approve' });
		expect(phone.of('error').at(-1)).toMatchObject({ reqId: 'd1', code: 'unavailable' });
		expect(phone.of('session.answered').filter((m) => m.reqId === 'd1')).toEqual([]);
		// Reconnect: a new epoch, and Codex replays the unanswered request with the same id.
		await t.step(1500);
		await t.step();
		expect(t.server.link.opens).toBe(2);
		t.server.push(amend.request);
		await t.step();
		expect(phone.held().pending).toMatchObject({ id, state: 'open' });
		await phone.send({ t: 'term.decide', reqId: 'd2', addr: 't2', requestId: id, decision: 'approve' });
		expect(phone.of('session.answered').at(-1)).toMatchObject({ reqId: 'd2', ok: true, outcome: 'sent' });
		expect(t.server.replies).toEqual([{ id: 0, result: { decision: 'accept' } }]);
	});

	it('a sent answer that never landed: the replay on a new epoch clears the claim', async () => {
		const { t, phone } = await opened();
		const amend = recorded(0);
		t.server.push(amend.request);
		await t.step();
		const id = phone.held().pending!.id;
		expect(await t.svc.engine.answer('t2', id, 'approve', 'voice')).toMatchObject({ outcome: 'sent' });
		await t.step();
		expect(phone.held().pending).toMatchObject({ state: 'sent' });
		// The link falls before Codex took it; Codex replays it on the next epoch.
		t.server.drop();
		await t.step(1500);
		await t.step();
		t.server.push(amend.request);
		await t.step();
		expect(phone.held().pending).toMatchObject({ id, state: 'open', answerable: { now: 'yes' } });
		expect(await t.svc.engine.answer('t2', id, 'approve', 'voice')).toMatchObject({ outcome: 'sent' });
		expect(t.server.replies).toEqual([amend.reply, amend.reply]);
	});

	// The claim belongs to the session it was made in: a session let go and opened again reads the thread anew
	// (its epochs start over), and Codex replays the request our answer never reached.
	it('a sent answer that never landed: the replay after the session was let go and opened again is answered', async () => {
		const { t, phone, key } = await opened();
		const amend = recorded(0);
		t.server.push(amend.request);
		await t.step();
		const id = phone.held().pending!.id;
		await phone.send({ t: 'session.answer', reqId: 'a1', sessionKey: key, requestId: id, answer: { t: 'codex', decision: 'accept' } });
		expect(phone.of('session.answered').at(-1)).toMatchObject({ reqId: 'a1', ok: true });
		phone.close();
		await t.step(LINGER_MS + 100);
		expect(t.server.link.closes).toBe(1);
		const again = t.link('phone', 'again');
		await again.follow('t2');
		await t.step();
		t.server.push(amend.request);
		await t.step();
		expect(again.held().pending).toMatchObject({ id, state: 'open' });
		await again.send({ t: 'session.answer', reqId: 'a2', sessionKey: key, requestId: id, answer: { t: 'codex', decision: 'accept' } });
		expect(again.of('session.answered').at(-1)).toMatchObject({ reqId: 'a2', ok: true, outcome: 'sent' });
	});

	// The model list waits up to 5 s for the thread to connect: a session let go meanwhile ends that wait, so a
	// host stopping right after a quick open does not wait it out.
	it('leaves no wait for the model list behind once a Codex session that never connected is let go', async () => {
		const t = await setup(codexTerms);
		t.server.link.refuse = true;
		const phone = t.link('phone');
		await phone.follow('t2');
		await t.step(100);
		phone.close();
		await t.step(LINGER_MS + 100);
		await t.step(10);
		expect(t.clock.pending()).toBe(0);
	});

	it('lets go of a session it opened for engine.* or term.decide once used', async () => {
		const t = await setup(codexTerms);
		// Cold: engine.pending opens the session, waits for thread/resume and the request Codex replays after it.
		const cold = t.svc.engine.pending('t2');
		await t.step(100);
		expect(t.server.link.opens).toBe(1);
		t.server.push(recorded(0).request);
		await t.step(300);
		const id = (await cold)!.id;
		expect(await t.svc.engine.answer('t2', id, 'approve', 'cos')).toMatchObject({ outcome: 'sent' });
		await t.step(LINGER_MS + 1000);
		expect(t.server.link.closes).toBe(1);

		// term.decide from a link that never opened the session.
		const phone = t.link('phone');
		await phone.send({ t: 'term.decide', reqId: 'd1', addr: 't2', requestId: 'nope', decision: 'approve' });
		expect(phone.of('session.answered').at(-1)).toMatchObject({ reqId: 'd1', outcome: 'gone' });
		expect(t.server.link.opens).toBe(2);
		await t.step(LINGER_MS + 1000);
		expect(t.server.link.closes).toBe(2);
	});

	it('the CLI reads the card with term.pending and answers with term.answer: lasting, --once, the id check and the gate', async () => {
		const { t } = await opened();
		const amend = recorded(0);
		t.server.push(amend.request);
		await t.step();
		const cli = t.link('cli');
		await cli.send({ t: 'term.pending', reqId: 'p1' });
		await t.step(300);
		// t2 reports idle here, so the list has it because its open session shows a card.
		const w = cli.of('term.waiting').at(-1)!;
		expect(w.waiting).toMatchObject([{ addr: 't2', request: { kind: 'codex-command', amendment: "/usr/bin/bash -lc 'echo amend >> /rig/count && echo 42'" } }]);
		const id = w.waiting[0]!.request.id;

		await cli.send({ t: 'term.answer', reqId: 'x1', addr: 't2', requestId: 'stale', answer: 'approve' });
		expect(cli.of('session.answered').at(-1)).toMatchObject({ reqId: 'x1', ok: false, outcome: 'gone' });
		t.setTap(true);
		await cli.send({ t: 'term.answer', reqId: 'x2', addr: 't2', requestId: id, answer: 'approve' });
		expect(cli.of('error').at(-1)).toMatchObject({ reqId: 'x2', code: 'tap-required' });
		expect(t.server.replies).toEqual([]);
		t.setTap(false);
		await cli.send({ t: 'term.answer', reqId: 'x3', addr: 't2', requestId: id, answer: 'approve' });
		expect(cli.of('session.answered').at(-1)).toMatchObject({ reqId: 'x3', ok: true, sent: 'Allow always (acceptWithExecpolicyAmendment)' });
		expect(t.server.replies).toEqual([amend.reply]);
		await cli.send({ t: 'term.answer', reqId: 'x4', addr: 't2', requestId: id, answer: 'deny' });
		expect(cli.of('session.answered').at(-1)).toMatchObject({ reqId: 'x4', ok: false, outcome: 'gone' });

		// "Just this once": --once is the plain accept.
		const once = await opened();
		once.t.server.push(recorded(0).request);
		await once.t.step();
		const c2 = once.t.link('cli');
		await c2.send({ t: 'term.answer', reqId: 'y1', addr: 't2', requestId: id, answer: 'approve', once: true });
		expect(once.t.server.replies).toEqual([{ id: 0, result: { decision: 'accept' } }]);
	});

	it('refuses the amendment when Codex did not offer one', async () => {
		const { t, phone, key } = await opened();
		t.server.push({ id: 4, method: 'item/commandExecution/requestApproval', params: { threadId: 'th', turnId: 'tu1', itemId: 'cy', command: 'ls', cwd: '/w', availableDecisions: ['accept', 'cancel'] } });
		await t.step();
		expect(phone.held().pending).not.toHaveProperty('amendment');
		await phone.send({ t: 'session.answer', reqId: 'a1', sessionKey: key, requestId: phone.held().pending!.id, answer: { t: 'codex', decision: 'acceptWithExecpolicyAmendment' } });
		expect(phone.of('error').at(-1)).toMatchObject({ reqId: 'a1', code: 'unsupported' });
		expect(t.server.replies).toEqual([]);
	});
});

describe('SessionService: Claude transcript', () => {
	it('reads the transcript, sends a prompt through hc, lands the row and patches by rev', async () => {
		const file = [userLine('u1', null, 'first question'), replyLine('a1', 'u1', 'm1', 'first answer')];
		const t = await setup([claudeTerm(42, 42)], { file });
		const phone = t.link('phone');
		await phone.follow('t3');
		await t.step();
		expect(phone.held().turns.map((x) => x.prompt)).toEqual(['first question']);
		const key = phone.snaps().at(-1)!.sessionKey;
		expect(key).toBe('claude:cs1');

		await phone.send({ t: 'session.prompt', reqId: 'p1', sessionKey: key, promptId: 'pr1', text: 'second  question', when: 'now' });
		expect(t.sent).toContainEqual({ method: 'terminal.send', terminal: 't3', text: 'second  question', if: 'idle' });
		await t.step();
		expect(phone.held().rows).toMatchObject([{ promptId: 'pr1', state: 'sent' }]);

		// The file grows: the prompt lands (same words, whitespace aside) and the answer follows.
		file.push(userLine('u2', 'a1', 'second question'), replyLine('a2', 'u2', 'm2', 'second answer'));
		t.herdr.apply({ kind: 'event', event: { type: 'status', terminal: 't3', data: { status: { app: 'claude-code', state: 'working' } } } as never });
		await t.step();
		await t.step();
		const h = phone.held();
		expect(h.turns.map((x) => x.prompt)).toEqual(['first question', 'second question']);
		expect(h.rows).toEqual([]);
	});

	// /clear (or a resume) starts a new Claude session in the same terminal: the hook writes the label again
	// with the new session id, and the link and the rows not yet landed follow the agent there.
	it('follows the agent to its next session when the label names a new one, with its rows; ends when the terminal exits', async () => {
		const file = [userLine('u1', null, 'first question'), replyLine('a1', 'u1', 'm1', 'first answer')];
		const t = await setup([claudeTerm(42, 42)], { file });
		const phone = t.link('phone');
		await phone.follow('t3');
		await t.step();
		await phone.send({ t: 'session.prompt', reqId: 'p1', sessionKey: 'claude:cs1', promptId: 'pr1', text: 'not yet there', when: 'now' });
		await t.step();
		expect(phone.held().rows).toMatchObject([{ promptId: 'pr1', state: 'sent' }]);
		const next = JSON.stringify({ v: 1, session: 'cs2', pid: 42, transcript: '/w/.claude/cs2.jsonl' });
		t.herdr.apply({ kind: 'event', event: { type: 'labels', terminal: 't3', data: { labels: { 'obsidian-herdr.session': next } } } as never });
		await t.step();
		await t.step();
		expect(phone.snaps().find((x) => x.replaces === 'claude:cs1')).toMatchObject({ sessionKey: 'claude:cs2', addr: 't3' });
		expect(phone.held().rows).toMatchObject([{ promptId: 'pr1', state: 'sent' }]);
		// The prompt asked on in the new session goes there.
		await phone.send({ t: 'session.prompt', reqId: 'p2', sessionKey: 'claude:cs2', promptId: 'pr2', text: 'and this', when: 'now' });
		expect(phone.of('ack').map((a) => a.reqId)).toContain('p2');
		await phone.send({ t: 'session.prompt', reqId: 'p3', sessionKey: 'claude:cs1', promptId: 'pr3', text: 'old key', when: 'now' });
		expect(phone.of('error').at(-1)).toMatchObject({ reqId: 'p3', code: 'stale' });
		t.herdr.apply({ kind: 'event', event: { type: 'removed', terminal: 't3', data: {} } } as never);
		await t.step();
		expect(phone.out.filter((o) => o.t === 'sub.end').map((o) => o.code)).toEqual(['exited']);
	});

	// A long transcript takes seconds to read: the snapshot waits for it (up to READY_MS), so a view opened
	// cold shows its turns at once instead of "No turns yet" until a patch brings them.
	it('sends the first snapshot once a slow transcript is read, not empty before it', async () => {
		const file = [userLine('u1', null, 'first question'), replyLine('a1', 'u1', 'm1', 'first answer')];
		const t = await setup([claudeTerm(42, 42)], { file, readMs: 3000 });
		const phone = t.link('phone');
		await phone.follow('t3');
		expect(phone.snaps()).toEqual([]);
		for (let i = 0; i < 35; i++) await t.step();
		const snaps = phone.snaps();
		expect(snaps).toHaveLength(1);
		expect(snaps[0]!.turns.map((x) => x.prompt)).toEqual(['first question']);
		// Closed while it still reads: no snapshot comes after.
		const u = await setup([claudeTerm(42, 42)], { file, readMs: 3000 });
		const p = u.link('phone');
		await p.follow('t3');
		await p.leave('claude:cs1');
		for (let i = 0; i < 20; i++) await u.step();
		expect(p.snaps()).toEqual([]);
	});

	// It goes as the read ends, not on a later tick of a poll (finding F1: every cold open cost up to 100 ms more).
	it('sends the first snapshot as soon as a slow transcript is read', async () => {
		// Read at 230 ms and shown at 260 ms; a 100 ms poll showed it at 300 ms.
		const file = [userLine('u1', null, 'first question'), replyLine('a1', 'u1', 'm1', 'first answer')];
		const t = await setup([claudeTerm(42, 42)], { file, readMs: 230 });
		const phone = t.link('phone');
		await phone.follow('t3');
		let at = 0;
		while (!phone.snaps().length && at < 1000) {
			await t.step(5);
			at += 5;
		}
		expect(phone.snaps()).toHaveLength(1);
		expect(at).toBeLessThan(290);
	});

	// The tail of a long answer begins in the middle of its turn: that turn has a temporary id until the whole
	// file is read. Asked for the turns before it meanwhile, the host has no turn of that name afterwards.
	it('answers earlier for a turn the whole read renamed with no turns and the count its snapshot gave', async () => {
		const file: string[] = [];
		for (let i = 1; i <= 30; i++) file.push(userLine(`u${i}`, i > 1 ? `a${i - 1}` : null, `question ${i}`), replyLine(`a${i}`, `u${i}`, `m${i}`, `answer ${i}`));
		file.push(userLine('u31', 'a30', 'question 31'));
		const pad = 'x'.repeat(1500);
		for (let j = 1; j <= 400; j++) file.push(replyLine(`b${j}`, j > 1 ? `b${j - 1}` : 'u31', `long${j}`, `part ${j} ${pad}`));
		const t = await setup([claudeTerm(42, 42)], { file, readMs: 300 });
		const phone = t.link('phone');
		phone.open('t3');
		for (let i = 0; i < 100 && phone.snaps().length < 1; i++) await t.step(50);
		const [tail] = phone.snaps();
		expect(tail!.earlier).toBe('unknown');
		expect(tail!.turns).toHaveLength(1);
		expect(tail!.turns[0]!.id).not.toBe('u31');
		phone.deliver({ t: 'session.earlier', reqId: 'e1', sessionKey: tail!.sessionKey, before: tail!.turns[0]!.id, turns: 20 });
		for (let i = 0; i < 30; i++) await t.step();
		const whole = phone.snaps()[1]!;
		expect(whole.turns.at(-1)!.id).toBe('u31');
		expect(whole.earlier).toBe(31 - whole.turns.length);
		expect(whole.earlier).toBeGreaterThan(0);
		const page = phone.pages()[0]!;
		expect(page).toMatchObject({ reqId: 'e1', turns: [], earlier: whole.earlier });
		// The next page comes from the snapshot's ids.
		phone.deliver({ t: 'session.earlier', reqId: 'e2', sessionKey: whole.sessionKey, before: whole.turns[0]!.id, turns: 20 });
		for (let i = 0; i < 10; i++) await t.step();
		expect(phone.pages()[1]!.turns.at(-1)!.n).toBe(whole.turns[0]!.n - 1);
	});

	// Paging past the held page reads the file again from its start. A turn written since the tail last looked
	// comes with that read and no other: it is not one of the page's turns, so it still has to go out.
	it('sends a turn that the read for an earlier page was the first to see', async () => {
		const file: string[] = [];
		for (let i = 1; i <= 300; i++) file.push(userLine(`u${i}`, i > 1 ? `a${i - 1}` : null, `question ${i}`), replyLine(`a${i}`, `u${i}`, `m${i}`, `answer ${i}`));
		// A file on the host's disk that nothing watches: each read gives what the file holds then, and no more.
		const disk: TranscriptSource = {
			read: async () => file.join('\n'),
			open: (_path, onLines) => {
				let open = true;
				queueMicrotask(() => open && onLines([...file], false, '', 0));
				return { close: () => void (open = false) };
			},
		};
		const t = await setup([claudeTerm(42, 42)], { file, localTranscripts: disk });
		const phone = t.link('phone');
		await phone.follow('t3');
		for (let i = 0; i < 5; i++) await t.step();
		const opened = phone.snaps().at(-1)!;
		expect(opened.earlier).toBe(280);
		await phone.send({ t: 'session.earlier', reqId: 'e1', sessionKey: opened.sessionKey, before: opened.turns[0]!.id, turns: 50 });
		const first = phone.pages()[0]!.turns[0]!;
		expect(first.n).toBe(231);
		file.push(userLine('u301', 'a300', 'question 301'), replyLine('a301', 'u301', 'm301', 'answer 301'));
		const snapshots = phone.snaps().length;
		await phone.send({ t: 'session.earlier', reqId: 'e2', sessionKey: opened.sessionKey, before: first.id, turns: 50 });
		for (let i = 0; i < 5; i++) await t.step();
		expect(phone.pages()[1]!.turns.map((x) => x.n)).toEqual(Array.from({ length: 50 }, (_, i) => 181 + i));
		expect(phone.snaps()).toHaveLength(snapshots);
		expect(phone.held().turns.at(-1)!.prompt).toBe('question 301');
	});

	// Tail first (plan samling 1.5): a long transcript opens on its newest turns in one read near the end,
	// the turns before them not counted yet; the file is then read whole once, and the session is sent
	// again with every turn counted and each turn under the id the whole file gives it.
	it('opens a long transcript on its tail, then sends the whole session once', async () => {
		const file: string[] = [];
		const pad = 'x'.repeat(1500);
		for (let i = 1; i <= 300; i++) file.push(userLine(`u${i}`, i > 1 ? `a${i - 1}` : null, `question ${i}`), replyLine(`a${i}`, `u${i}`, `m${i}`, `answer ${i} ${pad}`));
		const logs: string[] = [];
		// Every read takes a while, as over a connection: the tail is there long before the whole.
		const t = await setup([claudeTerm(42, 42)], { file, readMs: 300, log: (_l, m) => logs.push(m) });
		const phone = t.link('phone');
		phone.open('t3');
		for (let i = 0; i < 100 && phone.snaps().length < 1; i++) await t.step(50);
		const [tail] = phone.snaps();
		expect(tail!.earlier).toBe('unknown');
		expect(tail!.turns.at(-1)!.prompt).toBe('question 300');
		expect(tail!.turns.length).toBeLessThanOrEqual(20);
		// Far fewer lines were asked for than the file has.
		const asked = t.reads.reduce((n, r) => n + r.lines, 0);
		expect(asked).toBeLessThan(400);

		// Asking for earlier turns meanwhile waits for the whole read, and is answered from its ids.
		const before = tail!.turns[0]!.id;
		phone.deliver({ t: 'session.earlier', reqId: 'e1', sessionKey: tail!.sessionKey, before, turns: 5 });
		for (let i = 0; i < 20; i++) await t.step();
		const snaps = phone.snaps();
		expect(snaps).toHaveLength(2);
		const whole = snaps[1]!;
		expect(whole.sessionKey).toBe(tail!.sessionKey);
		expect(whole.rev).toBe(tail!.rev + 1);
		expect(whole.turns).toHaveLength(20);
		expect(whole.turns.map((x) => x.n)).toEqual(Array.from({ length: 20 }, (_, i) => 281 + i));
		expect(whole.turns.at(-1)!.id).toBe('u300');
		expect(whole.earlier).toBe(280);
		const page = phone.pages()[0]!;
		expect(phone.out.findIndex((m) => m.t === 'rep' && m.rid === 'e1')).toBeGreaterThan(phone.out.findIndex((m) => m.t === 'sub.snap' && m.rev === whole.rev));
		expect(page.reqId).toBe('e1');
		expect(page.turns.at(-1)!.n).toBeLessThan(300);
		expect(page.turns.every((x) => /^u\d+$/.test(x.id))).toBe(true);
		// One line says how long the cold open took.
		expect(logs.filter((l) => /^session\.open claude:cs1 .*tail \d+ ms, settle \d+ ms, \d+ bytes, 300 turns \(100 held\)$/.test(l))).toHaveLength(1);
		// Paging back past the 100 turns the host holds reads one more page of the file; the view keeps its place
		// (no snapshot), and the pages go on to the first turn.
		let first = page.turns[0]!;
		let pages = 0;
		while (first.n > 1 && pages < 40) {
			phone.deliver({ t: 'session.earlier', reqId: `m${++pages}`, sessionKey: whole.sessionKey, before: first.id, turns: 50 });
			for (let i = 0; i < 20; i++) await t.step();
			const got = phone.pages().at(-1)!;
			expect(got.reqId).toBe(`m${pages}`);
			expect(got.turns.length).toBeGreaterThan(0);
			expect(got.turns.at(-1)!.n).toBe(first.n - 1);
			expect(got.earlier).toBe(got.turns[0]!.n - 1);
			first = got.turns[0]!;
		}
		expect(first.id).toBe('u1');
		expect(phone.snaps()).toHaveLength(2);
		expect(phone.patches().filter((p) => p.turns?.length || p.earlier !== undefined)).toEqual([]);
		// The file grows: a patch on the new rev, no third snapshot.

		file.push(userLine('u301', 'a300', 'question 301'));
		t.herdr.apply({ kind: 'event', event: { type: 'status', terminal: 't3', data: { status: { app: 'claude-code', state: 'working' } } } as never });
		for (let i = 0; i < 10; i++) await t.step();
		expect(phone.snaps()).toHaveLength(2);
		expect(phone.held().turns.at(-1)!.prompt).toBe('question 301');
	});

	it('refuses the session view on a stale label and a prompt now while Claude works', async () => {
		const t = await setup([claudeTerm(42, 77)]);
		const phone = t.link('phone');
		await phone.follow('t3');
		// A Claude started again in its terminal writes the label anew within a moment.
		t.clock.advance(HOOK_MS);
		expect(phone.ends()[0]).toMatchObject({ code: 'no-session', body: { message: WHY.stalePid } });
		const w = await setup([claudeTerm(42, 42, 'working')], { file: [userLine('u1', null, 'q')] });
		const p = w.link('phone');
		await p.follow('t3');
		await p.send({ t: 'session.prompt', reqId: 'p1', sessionKey: 'claude:cs1', promptId: 'x', text: 'now', when: 'now' });
		expect(p.of('error').at(-1)).toMatchObject({ reqId: 'p1', code: 'busy' });
		await p.send({ t: 'session.prompt', reqId: 'p2', sessionKey: 'claude:cs1', promptId: 'y', text: 'steer', when: 'steer' });
		expect(w.sent).toContainEqual({ method: 'terminal.send', terminal: 't3', text: 'steer' });
		await p.send({ t: 'session.answer', reqId: 'a1', sessionKey: 'nope', requestId: 'r', answer: { t: 'trust' } });
		expect(p.of('error').at(-1)).toMatchObject({ reqId: 'a1', code: 'stale' });
	});

	it('host.setting from a device goes to every session link and is kept; a local-token link cannot change it', async () => {
		const t = await setup([claudeTerm(42, 42)]);
		const phone = t.link('phone');
		const other = t.link('phone');
		for (const kind of ['cli', 'local', 'mod'] as const) {
			const cli = t.link(kind);
			await cli.send({ t: 'host.setting', reqId: 'c1', requireTap: true });
			expect(cli.of('error').at(-1)).toMatchObject({ code: 'tap-required' });
		}
		await phone.send({ t: 'host.setting', reqId: 'h1', requireTap: true });
		expect(phone.of('ack').at(-1)).toMatchObject({ reqId: 'h1' });
		expect(other.of('host.settings').at(-1)).toMatchObject({ requireTap: true });
	});

	it('host.setting picks the live provider for a kind of line among those the host offers there', async () => {
		const t = await setup([claudeTerm(42, 42)]);
		const phone = t.link('phone');
		const other = t.link('phone');
		expect(phone.of('host.settings')[0]).toMatchObject({ live: { cos: 'fused', codex: 'fused', claude: 'mediated' }, liveOptions: { claude: ['mediated'] } });
		await phone.send({ t: 'host.setting', reqId: 'l1', live: { kind: 'codex', provider: 'stock' } });
		expect(phone.of('ack').at(-1)).toMatchObject({ reqId: 'l1' });
		expect(other.of('host.settings').at(-1)).toMatchObject({ live: { cos: 'fused', codex: 'stock', claude: 'mediated' } });
		await phone.send({ t: 'host.setting', reqId: 'l2', live: { kind: 'claude', provider: 'stock' } });
		expect(phone.of('error').at(-1)).toMatchObject({ reqId: 'l2', code: 'bad-setting' });
		expect(other.of('host.settings').at(-1)).toMatchObject({ live: { claude: 'mediated' } });
	});
});

describe('SessionService: protocol 3 (design 11, 4.2)', () => {
	/** A page's link with the subscription numbers and request ids the test chooses. */
	const link3 = (t: Awaited<ReturnType<typeof setup>>, name = 'p3') => {
		const l = t.link('phone', name);
		const sub = async (n: number, addr: string, epoch?: string, rev?: number) => {
			l.fs.sub!(n, addr, epoch, rev);
			await t.step();
		};
		const req = async (rid: string, m: Record<string, unknown>) => {
			l.fs.message({ v: 1, ...m, reqId: rid } as FeatureMessage);
			await t.step();
		};
		return { ...l, sub, req };
	};

	it('carries the plugin\'s turns with keys, and patches that give what a new snapshot gives', async () => {
		const file = [userLine('u1', null, 'first question'), replyLine('a1', 'u1', 'm1', 'first answer')];
		const t = await setup([claudeTerm(42, 42)], { file });
		const page = link3(t);
		const phone = t.link('phone');
		await page.sub(1, 't3');
		await phone.follow('t3');
		await t.step();
		const snap = page.out.find((m) => m.t === 'sub.snap')!;
		const s = SessionSnap3.parse(snap.body);
		expect(s.sessionKey).toBe('claude:cs1');
		expect(s.turns.map((x) => x.prompt)).toEqual(['first question']);
		expect(s.turns[0]!.entries).toMatchObject([{ kind: 'text', key: 'x:m1', text: 'first answer' }]);
		expect(s.turns[0]!.n).toBe(1);

		file.push(userLine('u2', 'a1', 'second question'), replyLine('a2', 'u2', 'm2', 'second answer'));
		t.herdr.apply({ kind: 'event', event: { type: 'status', terminal: 't3', data: { status: { app: 'claude-code', state: 'working' } } } as never });
		await t.step();
		await t.step();
		expect(page.out.some((m) => m.t === 'sub.patch')).toBe(true);
		const h = page.held(1);
		// A second page subscribing now gets the whole session: the first one holds the same.
		const fresh = link3(t, 'p3b');
		await fresh.sub(7, 't3');
		expect(h.turns).toEqual(fresh.held(7).turns);
		expect(h.turns.map((x) => x.prompt)).toEqual(['first question', 'second question']);
		expect(h.turns.at(-1)!.live).toBe(true);
		// A viewer that opened it after the page holds the same, by the same rev.
		expect(phone.held().turns.map((x) => x.prompt)).toEqual(['first question', 'second question']);
		expect(phone.held().rev).toBe(h.rev);
	});

	it('a page that resumes with the epoch and rev it holds gets nothing; after a change it was away for, the whole', async () => {
		const file = [userLine('u1', null, 'q'), replyLine('a1', 'u1', 'm1', 'a')];
		const t = await setup([claudeTerm(42, 42)], { file });
		const a = link3(t, 'a');
		await a.sub(1, 't3');
		const snap = a.out.find((m) => m.t === 'sub.snap')!;
		a.fs.unsub!(1);
		await t.step();

		const b = link3(t, 'b');
		await b.sub(2, 't3', snap.epoch, snap.rev);
		expect(b.out).toEqual([]);
		b.fs.unsub!(2);
		await t.step();

		// Nobody follows it (it lingers): the transcript grows all the same.
		file.push(userLine('u2', 'a1', 'q2'), replyLine('a2', 'u2', 'm2', 'a2'));
		t.herdr.apply({ kind: 'event', event: { type: 'status', terminal: 't3', data: { status: { app: 'claude-code', state: 'working' } } } as never });
		await t.step();
		await t.step();
		const c = link3(t, 'c');
		await c.sub(3, 't3', snap.epoch, snap.rev);
		const again = c.out.find((m) => m.t === 'sub.snap')!;
		expect(again.epoch).toBe(snap.epoch);
		expect(again.rev!).toBeGreaterThan(snap.rev!);
		expect(SessionSnap3.parse(again.body).turns.map((x) => x.prompt)).toEqual(['q', 'q2']);
	});

	it('pages earlier turns as rep, ends a subscription to a terminal it cannot follow, and refuses past the limit', async () => {
		const file: string[] = [];
		for (let i = 1; i <= 25; i++) file.push(userLine(`u${i}`, i > 1 ? `a${i - 1}` : null, `q${i}`), replyLine(`a${i}`, `u${i}`, `m${i}`, `a${i}`));
		const t = await setup([claudeTerm(42, 42)], { file });
		const page = link3(t);
		await page.sub(1, 't3');
		const s = SessionSnap3.parse(page.out.find((m) => m.t === 'sub.snap')!.body);
		expect(s.turns.length).toBe(20);
		expect(s.earlier).toBe(5);
		await page.req('r1', { t: 'session.earlier', sessionKey: s.sessionKey, before: s.turns[0]!.id, turns: 10 });
		const rep = page.out.find((m) => m.t === 'rep' && m.rid === 'r1')!;
		const p = SessionPage3.parse(rep.body);
		expect(p.turns.map((x) => x.prompt)).toEqual(['q1', 'q2', 'q3', 'q4', 'q5']);
		expect(p.earlier).toBe(0);
		expect(p.turns[0]!.n).toBe(1);

		await page.sub(2, 'nope');
		expect(page.out.find((m) => m.sub === 2)).toMatchObject({ t: 'sub.end', code: 'unknown-terminal' });
	});
});

describe('engine.answerText: the answer read aloud for another agent (the plugin’s rule, ADR-0009)', () => {
	const toolUse = (uuid: string, parent: string, id: string, call: string) => JSON.stringify({ type: 'assistant', uuid, parentUuid: parent, message: { id, role: 'assistant', content: [{ type: 'tool_use', id: call, name: 'Bash', input: { command: 'ls' } }] }, timestamp: '2026-12-12T10:00:01Z', sessionId: 'cs1' });
	const toolResult = (uuid: string, parent: string, call: string) => JSON.stringify({ type: 'user', uuid, parentUuid: parent, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: call, content: 'a b' }] }, timestamp: '2026-12-12T10:00:02Z', sessionId: 'cs1' });
	const answerOf = async (file: string[]) => {
		const t = await setup([claudeTerm(42, 42)], { file });
		const answer = t.svc.engine.answerText('t3');
		await t.step(300);
		await t.step(300);
		return answer;
	};

	it('is every prose block after the turn’s last tool call, a blank line apart', async () => {
		expect(await answerOf([
			userLine('u1', null, 'list it'),
			replyLine('a1', 'u1', 'm1', 'Looking.'),
			toolUse('a2', 'a1', 'm2', 'c1'),
			toolResult('r1', 'a2', 'c1'),
			replyLine('a3', 'r1', 'm3', 'Two files.'),
			replyLine('a4', 'a3', 'm4', 'Both are empty.'),
		])).toBe('Two files.\n\nBoth are empty.');
	});

	it('is none for a turn that ends on a tool call, or a newest turn with only its prompt', async () => {
		expect(await answerOf([
			userLine('u1', null, 'list it'),
			replyLine('a1', 'u1', 'm1', 'Looking.'),
			toolUse('a2', 'a1', 'm2', 'c1'),
		])).toBeNull();
		expect(await answerOf([
			userLine('u1', null, 'hello'),
			replyLine('a1', 'u1', 'm1', 'Hi.'),
			userLine('u2', 'a1', 'and now?'),
		])).toBeNull();
	});

	it('sees an answer written just after the turn was said done, when asked again a moment later', async () => {
		const t = await setup([claudeTerm(42, 42)], { file: [userLine('u1', null, 'list it'), toolUse('a1', 'u1', 'm1', 'c1'), toolResult('r1', 'a1', 'c1')] });
		const first = t.svc.engine.answerText('t3');
		await t.step(300);
		await t.step(300);
		expect(await first).toBeNull();
		// Written after hc said done, with no event after it: the page's next ask reads the file, the one after has it.
		t.file.push(replyLine('a2', 'r1', 'm2', 'Two files.'));
		await t.step(500);
		await t.svc.engine.answerText('t3');
		await t.step(1500);
		expect(await t.svc.engine.answerText('t3')).toBe('Two files.');
	});

	it('stays the last final text for Codex', async () => {
		const t = await setup(codexTerms);
		t.server.turns.splice(0, t.server.turns.length, { id: 'tu1', status: 'completed', startedAt: 1_700_000_000, items: [
			{ type: 'userMessage', id: 'u1', content: [{ type: 'text', text: 'hello' }] },
			{ type: 'agentMessage', id: 'a1', text: 'Looking.', phase: 'commentary' },
			{ type: 'agentMessage', id: 'a2', text: 'Done.', phase: 'final_answer' },
		] });
		const answer = t.svc.engine.answerText('t2');
		await t.step(300);
		await t.step(300);
		expect(await answer).toBe('Done.');
	});
});

describe('engine.answerLine: a done notification’s line', () => {
	const claudeLine = async (file: string[]) => {
		const t = await setup([claudeTerm(42, 42)], { file });
		const line = t.svc.engine.answerLine('t3');
		await t.step(300);
		await t.step(300);
		return line;
	};
	const codexLine = async (items: Array<Record<string, unknown>>) => {
		const t = await setup(codexTerms);
		t.server.turns.splice(0, t.server.turns.length, { id: 'tu1', status: 'completed', startedAt: 1_700_000_000, items: [{ type: 'userMessage', id: 'u1', content: [{ type: 'text', text: 'hello' }] }, ...items] });
		const line = t.svc.engine.answerLine('t2');
		await t.step(300);
		await t.step(300);
		return line;
	};
	const reply = (md: string) => claudeLine([userLine('u1', null, 'go'), replyLine('a1', 'u1', 'm1', md)]);
	const thought = (n: number, text: string) => JSON.stringify({ type: 'assistant', uuid: `th${n}`, parentUuid: n ? `th${n - 1}` : 'u1', message: { id: `mt${n}`, role: 'assistant', content: [{ type: 'thinking', thinking: text, signature: '' }] }, timestamp: '2026-12-12T10:00:01Z', sessionId: 'cs1' });

	it('is the last text’s first line that has words, without Markdown', async () => {
		expect(await reply('- `npm test` passes\n- two left')).toBe('npm test passes');
		expect(await reply('| a | b |\n---\n> See [the log](x.md).')).toBe('See the log.');
		expect(await reply('x'.repeat(500))).toBe(`${'x'.repeat(399)}…`);
		expect(await reply('---')).toBeNull();
		expect(await claudeLine([userLine('u1', null, 'go'), replyLine('a1', 'u1', 'm1', 'First.'), replyLine('a2', 'a1', 'm2', 'Then this.')])).toBe('Then this.');
	});

	it('is none for a newest turn with only its prompt', async () => {
		expect(await claudeLine([userLine('u1', null, 'go'), replyLine('a1', 'u1', 'm1', 'Done.'), userLine('u2', 'a1', 'and now?')])).toBeNull();
	});

	it('is the last final text’s for Codex, else the last text’s', async () => {
		const looking = { type: 'agentMessage', id: 'a1', text: 'Looking.', phase: 'commentary' };
		expect(await codexLine([
			looking,
			{ type: 'agentMessage', id: 'a2', text: '## Done\n\nThe **tests** pass.', phase: 'final_answer' },
			{ type: 'agentMessage', id: 'a3', text: 'One more thing.', phase: 'commentary' },
		])).toBe('Done');
		expect(await codexLine([looking])).toBe('Looking.');
	});

	it('is of the answer’s first 200 characters in a turn too long to carry whole', async () => {
		const long = `${'word '.repeat(70)}end`;
		const thoughts = (count: number) => Array.from({ length: count }, (_, i) => thought(i, 'y'.repeat(30_000)));
		expect(await claudeLine([userLine('u1', null, 'go'), ...thoughts(2), replyLine('a1', 'th1', 'm1', long)])).toBe(long);
		expect(await claudeLine([userLine('u1', null, 'go'), ...thoughts(4), replyLine('a1', 'th3', 'm1', long)])).toBe('word '.repeat(40).trim());
		const items = (count: number) => [
			...Array.from({ length: count }, (_, i) => ({ type: 'agentMessage', id: `a${i}`, text: 'Looking.', phase: 'commentary' })),
			...Array.from({ length: count }, (_, i) => ({ type: 'reasoning', id: `r${i}`, summary: ['y'.repeat(30_000)], content: [] })),
			{ type: 'agentMessage', id: 'z', text: long, phase: 'final_answer' },
		];
		expect(await codexLine(items(2))).toBe(long);
		expect(await codexLine(items(4))).toBe('word '.repeat(40).trim());
	});
});

// What the card says for the call hc says Claude waits on, as it is now. An alert's id is made of the card's
// kind and id, so a change here notifies the owner's phone again.
describe('a waiting Claude session’s card, per tool', () => {
	const later = { now: 'later', why: 'Answering from here comes later. Answer in the terminal.', voice: false };
	const inTerminal = { now: 'terminal', why: 'Answer in the terminal.', voice: false };
	const options = [{ id: 'allow', label: 'Yes' }, { id: 'allow-always', label: 'Yes, and don\'t ask again' }, { id: 'deny', label: 'No' }];
	const permission = (id: string, tool: string, title: string) => ({ kind: 'permission', id, answerable: later, tool, title, options });
	const call = (name: string, input: unknown, id = 'c1', uuid = 'a1', parent = 'u1') => JSON.stringify({ type: 'assistant', uuid, parentUuid: parent, message: { id: `m-${id}`, role: 'assistant', content: [{ type: 'tool_use', id, name, input }] }, timestamp: '2026-12-12T10:00:01Z', sessionId: 'cs1' });
	const result = (id: string, content: string, o: Record<string, unknown> = {}, uuid = 'r1', parent = 'a1') => JSON.stringify({ type: 'user', uuid, parentUuid: parent, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...o }] }, timestamp: '2026-12-12T10:00:02Z', sessionId: 'cs1' });
	const card = async (status: Record<string, unknown>, calls: string[]) => {
		const t = await setup([{ ...claudeTerm(42, 42), status: { app: 'claude-code', state: 'blocked', ...status } }], { file: [userLine('u1', null, 'go'), ...calls] });
		const pending = t.svc.engine.pending('t3');
		await t.step(300);
		await t.step(300);
		return pending;
	};
	const asks = { kind: 'permission', msg: 'Claude needs your permission\nto go on' };
	const title = 'Claude needs your permission';
	const question = { questions: [{ question: 'Which?', header: 'Pick', multiSelect: false, options: [{ label: 'One', description: 'the first' }, { label: 'Two' }] }] };

	it('names a waiting call by its id and its tool, with hc’s words and never the call’s own', async () => {
		for (const [name, input] of [
			['Bash', { command: 'rm -rf build' }], ['Read', { file_path: '/w/a.ts' }], ['Grep', { pattern: 'x' }], ['Glob', { pattern: '*' }], ['Task', { description: 'look', prompt: 'look' }],
			['mcp__srv__do', { a: 1 }], ['TaskCreate', { subject: 's' }], ['SomethingNew', {}], ['TodoWrite', {}], ['AskUserQuestion', {}],
		] as const) expect(await card(asks, [call(name, input)]), name).toEqual(permission('c1', name, title));
	});

	it('calls every edit a change', async () => {
		for (const [name, input] of [
			['Edit', { file_path: '/w/a.ts', old_string: 'a', new_string: 'b' }], ['MultiEdit', { file_path: '/w/a.ts', edits: [] }], ['Write', { file_path: '/w/a.ts', content: 'x' }], ['NotebookEdit', { notebook_path: '/w/a.ipynb' }],
		] as const) expect(await card(asks, [call(name, input)]), name).toEqual(permission('c1', 'change', title));
	});

	it('shows a question as a permission, and a plan with hc’s words for the plan’s', async () => {
		expect(await card({ kind: 'question', msg: 'Which?' }, [call('AskUserQuestion', question)])).toEqual(permission('c1', 'asked', 'Which?'));
		expect(await card({ kind: 'plan', msg: 'A plan is ready' }, [call('ExitPlanMode', { plan: '1. Build' })])).toEqual({ kind: 'plan', id: 'c1', answerable: later, md: 'A plan is ready' });
		expect(await card(asks, [call('ExitPlanMode', { plan: '1. Build' })])).toEqual(permission('c1', 'plan', title));
	});

	it('knows no call for a web tool or a to-do list: the id is hc’s', async () => {
		for (const [name, input] of [['WebFetch', { url: 'https://example.com', prompt: 'p' }], ['WebSearch', { query: 'q' }], ['TodoWrite', { todos: [] }]] as const) {
			expect(await card(asks, [call(name, input)]), name).toEqual(permission('hc:t3:0:1q447i3', 'tool', title));
		}
		// The call before it, when that one waits too.
		expect(await card(asks, [call('Bash', { command: 'ls' }), call('WebSearch', { query: 'q' }, 'c2', 'a2', 'a1')])).toEqual(permission('c1', 'Bash', title));
	});

	it('takes the newest call that waits, in the newest turn only', async () => {
		expect(await card(asks, [call('Bash', { command: 'a' }), call('Edit', { file_path: '/a' }, 'c2', 'a2', 'a1')])).toEqual(permission('c2', 'change', title));
		expect(await card(asks, [call('Bash', { command: 'a' }), call('Edit', { file_path: '/a' }, 'c2', 'a2', 'a1'), result('c2', 'ok', {}, 'r1', 'a2')])).toEqual(permission('c1', 'Bash', title));
		expect(await card(asks, [call('Bash', { command: 'a' }), userLine('u2', 'a1', 'never mind')])).toEqual(permission('hc:t3:0:1q447i3', 'tool', title));
	});

	it('takes an answered question for a waiting one when its answer cannot be read', async () => {
		expect(await card(asks, [call('AskUserQuestion', question), result('c1', 'Your questions have been answered: "Which?"="One".')])).toEqual(permission('hc:t3:0:1q447i3', 'tool', title));
		expect(await card(asks, [call('AskUserQuestion', question), result('c1', 'said something else')])).toEqual(permission('c1', 'asked', title));
		expect(await card(asks, [call('AskUserQuestion', question), result('c1', 'The user doesn\'t want to proceed', { is_error: true })])).toEqual(permission('hc:t3:0:1q447i3', 'tool', title));
	});

	it('goes by what hc says where it says no permission', async () => {
		expect(await card({ kind: 'trust' }, [])).toEqual({ kind: 'trust', id: 'hc:t3:0:5igood', answerable: inTerminal, folder: '/w' });
		expect(await card({}, [])).toEqual({ kind: 'other', id: 'hc:t3:0:46bd25', answerable: inTerminal, label: 'Claude is waiting' });
		expect(await card({}, [call('Bash', { command: 'ls' })])).toEqual(permission('c1', 'Bash', 'Bash'));
		expect(await card({ kind: 'permission' }, [])).toEqual(permission('hc:t3:0:4s8qe0', 'tool', 'Tillatelse'));
		expect(await card({ kind: 'plan', msg: 'long '.repeat(8000) }, [])).toMatchObject({ kind: 'plan', md: 'long '.repeat(8000) });
	});
});

// Interrupt, settings and term.stop through join(), for both kinds of agent: what each sends where.
describe('SessionService: interrupt, settings and stop', () => {
	const liveTurn = { method: 'item/started', params: { threadId: 'th', turnId: 'tu3', item: { type: 'userMessage', id: 'u3', content: [{ type: 'text', text: 'go' }] } } };

	it('interrupts a Codex turn that runs with turn/interrupt, and sends nothing when none runs', async () => {
		const t = await setup(codexTerms);
		const phone = t.link('phone');
		await phone.follow('t2');
		await t.step();
		const key = phone.snaps().at(-1)!.sessionKey;
		await phone.send({ t: 'session.interrupt', reqId: 'i0', sessionKey: key });
		await t.step();
		expect(t.server.calls.filter((c) => c.method === 'turn/interrupt')).toEqual([]);
		expect(phone.of('ack').map((a) => a.reqId)).toContain('i0');
		t.server.push(liveTurn);
		await t.step();
		await phone.send({ t: 'session.interrupt', reqId: 'i1', sessionKey: key });
		await t.step();
		expect(t.server.calls.filter((c) => c.method === 'turn/interrupt').map((c) => c.params)).toEqual([{ threadId: 'th', turnId: 'tu3' }]);
		expect(phone.of('ack').map((a) => a.reqId)).toContain('i1');
		expect(t.sent.filter((s) => s.method === 'terminal.interrupt')).toEqual([]);
	});

	it('interrupts Claude through hc', async () => {
		const t = await setup([claudeTerm(42, 42, 'working')], { file: [userLine('u1', null, 'hello')] });
		const phone = t.link('phone');
		await phone.follow('t3');
		await t.step();
		await phone.send({ t: 'session.interrupt', reqId: 'i1', sessionKey: 'claude:cs1' });
		await t.step();
		expect(t.sent).toContainEqual({ method: 'terminal.interrupt', terminal: 't3' });
		expect(phone.of('ack').map((a) => a.reqId)).toContain('i1');
	});

	it('term.stop interrupts the Claude terminal it names when two show one session', async () => {
		const t = await setup([claudeTerm(42, 42, 'working'), { ...claudeTerm(42, 42, 'working'), address: 't4' }], { file: [userLine('u1', null, 'hello')] });
		const phone = t.link('phone');
		await phone.follow('t3');
		await t.step();
		await phone.send({ t: 'term.stop', reqId: 'x1', addr: 't4', how: 'interrupt' });
		await t.step();
		expect(t.sent.filter((s) => s.method === 'terminal.interrupt')).toEqual([{ method: 'terminal.interrupt', terminal: 't4' }]);
		expect(phone.of('ack').map((a) => a.reqId)).toContain('x1');
	});

	it('changes a Codex setting with thread/settings/update; Claude has no such model', async () => {
		const t = await setup([...codexTerms, claudeTerm(42, 42)], { file: [userLine('u1', null, 'hello')] });
		const phone = t.link('phone');
		await phone.follow('t2');
		await phone.follow('t3');
		await t.step();
		const codexKey = phone.snaps().find((s) => s.sessionKey.startsWith('codex:'))!.sessionKey;
		await phone.send({ t: 'session.setting', reqId: 's1', sessionKey: codexKey, setting: 'model', value: 'gpt-y', scope: 'session' });
		await phone.send({ t: 'session.setting', reqId: 's2', sessionKey: codexKey, setting: 'effort', value: 'low', scope: 'session' });
		await phone.send({ t: 'session.setting', reqId: 's3', sessionKey: codexKey, setting: 'mode', value: 'no-such-mode', scope: 'session' });
		await phone.send({ t: 'session.setting', reqId: 's4', sessionKey: codexKey, setting: 'model', value: 'gpt-y', scope: 'default' });
		await phone.send({ t: 'session.setting', reqId: 's5', sessionKey: 'claude:cs1', setting: 'model', value: 'gpt-y', scope: 'session' });
		await t.step();
		expect(t.server.calls.filter((c) => c.method === 'thread/settings/update').map((c) => c.params)).toEqual([{ threadId: 'th', model: 'gpt-y' }, { threadId: 'th', effort: 'low' }]);
		expect(phone.of('ack').map((a) => a.reqId)).toEqual(expect.arrayContaining(['s1', 's2']));
		expect(phone.of('error').map((e) => [e.reqId, e.code])).toEqual(expect.arrayContaining([['s3', 'unsupported'], ['s4', 'unsupported'], ['s5', 'unsupported']]));
	});

	it('term.stop interrupts a Codex turn through its open session, and through hc when none is open', async () => {
		const t = await setup([...codexTerms, claudeTerm(42, 42, 'working')], { file: [userLine('u1', null, 'hello')] });
		const phone = t.link('phone');
		// No session open: the terminal is interrupted, whatever the agent.
		await phone.send({ t: 'term.stop', reqId: 'x0', addr: 't2', how: 'interrupt' });
		await phone.send({ t: 'term.stop', reqId: 'x1', addr: 't3', how: 'interrupt' });
		await t.step();
		expect(t.sent.filter((s) => s.method === 'terminal.interrupt')).toEqual([{ method: 'terminal.interrupt', terminal: 't2' }, { method: 'terminal.interrupt', terminal: 't3' }]);
		await phone.follow('t2');
		await t.step();
		t.server.push(liveTurn);
		await t.step();
		await phone.send({ t: 'term.stop', reqId: 'x2', addr: 't2', how: 'interrupt' });
		await t.step();
		expect(t.server.calls.filter((c) => c.method === 'turn/interrupt').map((c) => c.params)).toEqual([{ threadId: 'th', turnId: 'tu3' }]);
		expect(t.sent.filter((s) => s.method === 'terminal.interrupt')).toHaveLength(2);
		expect(phone.of('ack').map((a) => a.reqId)).toEqual(expect.arrayContaining(['x0', 'x1', 'x2']));
	});
});
