// What fixtures/protocol3 holds (design 11), built from v1's fixtures and the samples below. The writer
// (scripts/write-v3-fixtures.ts) puts it on disk; v3.test.ts checks the files equal it.
import { encodeControlParts, encodePipe, encodeTerm, type Header } from '../src/v3/framing.ts';

export interface V3Fixture {
	dir: 'host' | 'client';
	/** Who opens the body: the shell, or the pages (the shell routes it by the header and never parses it). */
	opens: 'shell' | 'pages';
	header: Header;
	/** The body as JSON; absent for a message without one. */
	body?: unknown;
	/** A body that is not JSON: bytes the shell must pass on as they are. */
	bodyText?: string;
	/** For `sub.*`: what the subscription follows, so a page knows the body's schema. */
	what?: { kind: string; addr?: string };
	/** For `rep`: the request it answers, so a page knows the body's schema (the header does not say). */
	answers?: string;
	/** The body is new to every schema here (a content kind added later): only routing is checked. */
	passthrough?: true;
}
export interface V3Invalid {
	dir: 'host' | 'client';
	header: Record<string, unknown>;
	body?: unknown;
	what?: { kind: string; addr?: string };
	why: string;
}

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const enc = new TextEncoder();
/** A v1 page request as a `req` body: its `t` stays, `v` and `reqId` go. */
const asReq = (m: Record<string, unknown>) => Object.fromEntries(Object.entries(m).filter(([k]) => k !== 'v' && k !== 'reqId'));
const strip = (m: Record<string, unknown>, ...more: string[]) => Object.fromEntries(Object.entries(m).filter(([k]) => !['v', 't', ...more].includes(k)));

/** A Claude session with one entry of each kind the plugin's model has. */
function sessionSnap(info: unknown, pending: unknown, rows: unknown) {
	return {
		sessionKey: '/home/user/.claude/projects/demo/7f3a.jsonl',
		addr: 't7',
		agent: 'claude-code',
		info,
		turns: [
			{
				id: 'u-1',
				n: 1,
				live: false,
				prompt: 'Fix the parser and run the tests.',
				headings: [{ level: 2, text: 'What changed' }],
				outcome: 'completed',
				ts: '2026-12-16T10:00:00.000Z',
				endedTs: '2026-12-16T10:02:10.000Z',
				workedMs: 130000,
				failedCalls: 1,
				entries: [
					{ key: 'th-1', kind: 'thinking', messageId: 'm-1', text: 'The offset is off by one.' },
					{ key: 'tx-1', kind: 'text', messageId: 'm-1', text: "I'll look at the parser.", phase: 'commentary' },
					{
						key: 'call-1',
						kind: 'tool',
						id: 'toolu_1',
						name: 'Read',
						input: { file_path: '/home/user/code/demo/src/parser.ts' },
						result: 'export function parse(line: string) {\n\treturn line.slice(1);\n}',
						status: 'done',
						notification: null,
						report: null,
						startTs: '2026-12-16T10:00:05.000Z',
						endTs: '2026-12-16T10:00:05.200Z',
					},
					{
						key: 'call-2',
						kind: 'tool',
						id: 'toolu_2',
						name: 'Write',
						input: { file_path: '/home/user/code/demo/src/big.ts', content: 'x'.repeat(8192) },
						cuts: [{ path: ['input', 'content'], omitted: 51200 }],
						result: 'File written.',
						status: 'done',
						notification: null,
						report: null,
					},
					{
						key: 'call-3',
						kind: 'tool',
						id: 'toolu_3',
						name: 'Agent',
						input: { description: 'Check the tests', prompt: 'Run the tests and report.' },
						result: null,
						status: 'running',
						notification: { taskId: 'task-9', kind: 'agent', outputFile: '/tmp/task-9.out', at: '2026-12-16T10:01:00.000Z' },
						report: null,
						subagent: {
							running: true,
							calls: 2,
							latest: { kind: 'tool', id: 'toolu_s1', name: 'Bash', input: { command: 'npm test' }, result: null, status: 'running', notification: null, report: null },
						},
					},
					{ key: 'st-0', kind: 'steer', text: 'Also check the edge case.', spoken: true },
					{ key: 'img-1', kind: 'image', id: 'u-1:0', record: 'u-1', index: 0, mediaType: 'image/png' },
					{ key: 'cp-0', kind: 'compaction', summary: 'Earlier: the parser was read.', trigger: 'auto', preTokens: 180000, postTokens: 30000 },
					{ key: 'no-0', kind: 'notice', text: 'API error: overloaded', at: '2026-12-16T10:01:30.000Z', tone: 'warn' },
					{ key: 'sh-0', kind: 'shell', command: 'ls', stdout: 'src\ntest', stderr: '' },
					{ key: 'rs-1', kind: 'resume', id: 'r-1', cause: 'notification', text: 'Task task-9 finished.', ts: '2026-12-16T10:02:00.000Z' },
					{ key: 'tx-2', kind: 'text', messageId: 'm-2', text: '## What changed\nThe slice starts at 0.', phase: 'final' },
				],
			},
			{
				id: 'u-2',
				n: 2,
				live: true,
				prompt: 'And the docs?',
				headings: [],
				entries: [{ key: 'call-4', kind: 'tool', id: 'call_7', name: 'commandExecution', input: { command: 'rg parse docs' }, result: null, status: 'running', notification: null, report: null, row: { kind: 'command', exitCode: null } }],
				backgroundRunning: 1,
			},
		],
		earlier: 4,
		pending,
		rows,
	};
}

export function buildV3Fixtures(v1: (name: string) => Record<string, unknown>) {
	const valid: Record<string, V3Fixture> = {};
	const invalid: Record<string, V3Invalid> = {};
	const snap = v1('host.session.snapshot.json');
	const pendingSnap = v1('host.session.patch.pending.json');
	const welcome = v1('host.welcome.features.json');
	const ws = v1('host.workspace.json');
	const wsPatch = v1('host.workspace.patch.json');

	// ---- the link ----
	valid['client.hello'] = {
		dir: 'client',
		opens: 'shell',
		header: { t: 'hello' },
		body: {
			token: 'dev-token-1',
			device: { kind: 'phone', name: 'Pixel' },
			app: { name: 'gjetr-android', version: '0.4.0' },
			caps: ['calls', 'alerts', 'subs', 'term', 'usage', 'park', 'session-markdown'],
			subs: [
				{ sub: 1, what: { kind: 'alerts' }, epoch: 'h7-alerts', rev: 12 },
				{ sub: 2, what: { kind: 'session', addr: 't7' }, epoch: 's-1c9e', rev: 40 },
			],
		},
	};
	valid['client.hello.watch'] = {
		dir: 'client',
		opens: 'shell',
		header: { t: 'hello' },
		body: { token: 'dev-token-2', device: { kind: 'watch', name: 'Watch' }, app: { name: 'gjetr-wear', version: '0.4.0' }, caps: ['calls', 'park'] },
	};
	valid['host.welcome'] = { dir: 'host', opens: 'shell', header: { t: 'welcome' }, body: { ...strip(welcome, 'features', 'protocol'), caps: ['calls', 'alerts', 'subs', 'term', 'usage', 'park', 'session-markdown'] } };
	valid['host.error'] = { dir: 'host', opens: 'shell', header: { t: 'error' }, body: strip(v1('host.error.json')) };
	valid['host.ack'] = { dir: 'host', opens: 'shell', header: { t: 'ack' }, body: { reqId: 'r-9' } };
	valid['client.ping'] = { dir: 'client', opens: 'shell', header: { t: 'ping' } };
	valid['host.pong'] = { dir: 'host', opens: 'shell', header: { t: 'pong' } };

	// ---- subscriptions ----
	valid['client.sub.workspace'] = { dir: 'client', opens: 'pages', header: { t: 'sub', sub: 3 }, body: { kind: 'workspace' } };
	valid['client.sub.session'] = { dir: 'client', opens: 'pages', header: { t: 'sub', sub: 2, epoch: 's-1c9e', rev: 40 }, body: { kind: 'session', addr: 't7' } };
	valid['client.sub.alerts'] = { dir: 'client', opens: 'shell', header: { t: 'sub', sub: 1 }, body: { kind: 'alerts' } };
	valid['client.unsub'] = { dir: 'client', opens: 'pages', header: { t: 'unsub', sub: 2 } };
	valid['host.sub.snap.workspace'] = { dir: 'host', opens: 'pages', what: { kind: 'workspace' }, header: { t: 'sub.snap', sub: 3, epoch: 'h7-ws', rev: Number(ws.rev) }, body: strip(ws, 'rev') };
	valid['host.sub.patch.workspace.agent'] = {
		dir: 'host', opens: 'pages', what: { kind: 'workspace' }, header: { t: 'sub.patch', sub: 3, epoch: 'h7-ws', rev: Number(wsPatch.rev) + 1 },
		body: { terms: [{ addr: 't21', machine: 'box', agent: 'claude-code', isAgent: true, cwd: '/home/user/code/demo', attention: 'working', turn: 2, pinned: false, lastTurnEndedAt: '2026-12-16T10:04:00.000Z', origin: 'mcp', heldMessages: 1 }] },
	};
	valid['host.sub.patch.workspace'] = { dir: 'host', opens: 'pages', what: { kind: 'workspace' }, header: { t: 'sub.patch', sub: 3, epoch: 'h7-ws', rev: Number(wsPatch.rev) }, body: strip(wsPatch, 'rev') };
	const session = sessionSnap(snap.info, snap.pending, snap.rows);
	valid['host.sub.snap.session'] = { dir: 'host', opens: 'pages', what: { kind: 'session', addr: 't7' }, header: { t: 'sub.snap', sub: 2, epoch: 's-1c9e', rev: 41 }, body: session };
	valid['host.sub.snap.session.rotated'] = {
		dir: 'host',
		opens: 'pages',
		what: { kind: 'session', addr: 't7' },
		header: { t: 'sub.snap', sub: 2, epoch: 's-77aa', rev: 1 },
		body: { ...session, sessionKey: '/home/user/.claude/projects/demo/9b21.jsonl', replaces: session.sessionKey, turns: [], earlier: 0, pending: null, rows: [] },
	};
	valid['host.sub.patch.session'] = {
		dir: 'host',
		opens: 'pages',
		what: { kind: 'session', addr: 't7' },
		header: { t: 'sub.patch', sub: 2, epoch: 's-1c9e', rev: 42 },
		body: {
			turns: [
				{
					id: 'u-2',
					head: { live: false, outcome: 'completed', endedTs: '2026-12-16T10:03:00.000Z', backgroundRunning: 0 },
					set: [{ key: 'call-4', kind: 'tool', id: 'call_7', name: 'commandExecution', input: { command: 'rg parse docs' }, result: 'docs/parser.md:3', status: 'done', notification: null, report: null, row: { kind: 'command', exitCode: 0 } }, { key: 'tx-3', kind: 'text', messageId: 'm-3', text: 'The docs are right.', phase: 'final' }],
					order: ['call-4', 'tx-3'],
				},
			],
			pending: pendingSnap.pending,
			rows: [],
		},
	};
	valid['host.sub.patch.session.full'] = {
		dir: 'host',
		opens: 'pages',
		what: { kind: 'session', addr: 't7' },
		header: { t: 'sub.patch', sub: 2, epoch: 's-1c9e', rev: 43 },
		body: { turns: [{ full: { id: 'u-3', n: 3, live: true, prompt: 'Thanks.', headings: [], entries: [] } }], earlier: 'unknown' },
	};
	// Longer than one part: three parts on the wire.
	const long = sessionSnap(snap.info, null, []);
	long.turns[0]!.entries.push({ key: 'tx-long', kind: 'text', messageId: 'm-9', text: 'All of it. '.repeat(13000), phase: 'final' } as never);
	valid['host.sub.snap.session.long'] = { dir: 'host', opens: 'pages', what: { kind: 'session', addr: 't7' }, header: { t: 'sub.snap', sub: 2, epoch: 's-1c9e', rev: 44 }, body: long };
	// A content kind no schema here knows: the shell passes it on as it is, and so does a body that is not JSON.
	valid['host.sub.snap.session.unknown'] = {
		dir: 'host',
		opens: 'pages',
		what: { kind: 'session', addr: 't7' },
		passthrough: true,
		header: { t: 'sub.snap', sub: 2, epoch: 's-1c9e', rev: 45 },
		body: { ...session, turns: [{ ...session.turns[1], entries: [{ key: 'v-1', kind: 'voice-memo', seconds: 12, transcript: 'Remember the docs.' }] }] },
	};
	valid['host.sub.event.opaque'] = { dir: 'host', opens: 'pages', passthrough: true, header: { t: 'sub.event', sub: 2 }, bodyText: 'not JSON at all {' };
	valid['host.sub.end'] = { dir: 'host', opens: 'pages', header: { t: 'sub.end', sub: 2, code: 'exited' }, body: { message: 'The agent exited.' } };

	// ---- alerts ----
	valid['host.sub.snap.alerts'] = {
		dir: 'host',
		opens: 'shell',
		what: { kind: 'alerts' },
		header: { t: 'sub.snap', sub: 1, epoch: 'h7-alerts', rev: 13 },
		body: {
			alerts: [
				{
					id: 'p:t7:toolu_5',
					kind: 'permission',
					at: '2026-12-16T10:05:00.000Z',
					addr: 't7',
					machine: 'box',
					agent: 'claude',
					name: 'parser fix',
					where: 'demo / work',
					lineId: 'line-t7',
					request: { id: 'toolu_5', kind: 'permission', summary: 'Bash: npm publish', decidable: true },
					actions: ['approve', 'deny'],
				},
				// Blocked while nobody had its session open: the host does not know the request, so no Allow and Deny.
				{ id: 'p:t2:5:1765879440000', kind: 'permission', at: '2026-12-16T10:04:00.000Z', addr: 't2', machine: 'box', agent: 'claude', name: 'tests', actions: [] },
				{ id: 'q:mac/t3:toolu_8', kind: 'question', at: '2026-12-16T10:04:00.000Z', addr: 'mac/t3', machine: 'mac', name: 'design', request: { id: 'toolu_8', kind: 'question', summary: 'Which option?', decidable: false } },
				{ id: 'd:t9:u-12', kind: 'done', at: '2026-12-16T10:03:00.000Z', addr: 't9', machine: 'box', agent: 'codex', name: 'docs', turnId: 'u-12', last: 'All tests pass.', parent: 't7' },
				{ id: 'e:t4:u-2', kind: 'error', at: '2026-12-16T10:02:00.000Z', addr: 't4', machine: 'box', name: 'build', message: 'API error' },
				{ id: 'm:mac', kind: 'machine-down', at: '2026-12-16T09:00:00.000Z', machine: 'mac', why: 'ssh: connection timed out' },
			],
			summary: { needs: 3, done: 1, working: 3, machines: [{ name: 'box', state: 'local' }, { name: 'mac', state: 'unreachable' }] },
		},
	};
	valid['host.sub.snap.alerts.empty'] = { dir: 'host', opens: 'shell', what: { kind: 'alerts' }, header: { t: 'sub.snap', sub: 1, epoch: 'h7-alerts', rev: 14 }, body: { alerts: [], summary: { needs: 0, done: 0, working: 0, machines: [{ name: 'box', state: 'local' }] } } };

	// ---- the pages' requests ----
	valid['client.req.session.prompt'] = { dir: 'client', opens: 'pages', header: { t: 'req', rid: 'p1-7' }, body: asReq(v1('client.session.prompt.json')) };
	valid['client.req.session.answer'] = { dir: 'client', opens: 'pages', header: { t: 'req', rid: 'p1-8' }, body: asReq(v1('client.session.answer.permit.json')) };
	valid['client.req.session.earlier'] = { dir: 'client', opens: 'pages', header: { t: 'req', rid: 'p1-9' }, body: asReq(v1('client.session.earlier.json')) };
	valid['client.req.term.start'] = { dir: 'client', opens: 'pages', header: { t: 'req', rid: 'p2-1' }, body: asReq(v1('client.term.start.json')) };
	valid['client.req.term.mark'] = { dir: 'client', opens: 'pages', header: { t: 'req', rid: 'p2-2' }, body: asReq(v1('client.term.mark.pinned.json')) };
	valid['client.req.term.pending'] = { dir: 'client', opens: 'pages', header: { t: 'req', rid: 'c1' }, body: asReq(v1('client.term.pending.json')) };
	valid['client.req.term.answer'] = { dir: 'client', opens: 'pages', header: { t: 'req', rid: 'c2' }, body: asReq(v1('client.term.answer.once.json')) };
	valid['host.rep.waiting'] = { dir: 'host', opens: 'pages', answers: 'term.pending', header: { t: 'rep', rid: 'c1' }, body: strip(v1('host.term.waiting.json'), 'reqId') };
	valid['host.rep.ok'] = { dir: 'host', opens: 'pages', header: { t: 'rep', rid: 'p1-7' }, body: {} };
	valid['host.rep.answered'] = { dir: 'host', opens: 'pages', answers: 'session.answer', header: { t: 'rep', rid: 'p1-8' }, body: strip(v1('host.session.answered.json'), 'reqId') };
	valid['host.rep.earlier'] = {
		dir: 'host', opens: 'pages', answers: 'session.earlier', header: { t: 'rep', rid: 'p1-10' },
		body: { sessionKey: session.sessionKey, turns: session.turns.slice(0, 1), earlier: 0 },
	};
	// By address, for a client that follows no session.
	valid['client.req.agent.send'] = { dir: 'client', opens: 'pages', header: { t: 'req', rid: 'm1' }, body: asReq(v1('client.agent.send.json')) };
	valid['client.req.agent.receipt'] = { dir: 'client', opens: 'pages', header: { t: 'req', rid: 'm2' }, body: asReq(v1('client.agent.receipt.json')) };
	valid['host.rep.receipt'] = {
		dir: 'host', opens: 'pages', answers: 'agent.send', header: { t: 'rep', rid: 'm1' },
		body: { promptId: 'm-8fd2', addr: 'mac/t7', state: 'handed-over', at: '2026-12-16T10:04:00.000Z', started: true },
	};
	valid['host.rep.receipt.repeat'] = {
		dir: 'host', opens: 'pages', answers: 'agent.receipt', header: { t: 'rep', rid: 'm2' },
		body: { promptId: 'm-8fd4', addr: 'mac/t7', state: 'not-sent', at: '2026-12-16T10:04:00.000Z', code: 'blocked', reason: 'The agent is waiting on an answer.', repeatOf: 'm-8fd2' },
	};
	valid['client.req.agent.read'] = { dir: 'client', opens: 'pages', header: { t: 'req', rid: 'm3' }, body: asReq(v1('client.agent.read.before.json')) };
	valid['client.req.agent.screen'] = { dir: 'client', opens: 'pages', header: { t: 'req', rid: 'm4' }, body: asReq(v1('client.agent.screen.json')) };
	const { rows: _rows, ...read } = session;
	valid['host.rep.agent.page'] = {
		dir: 'host', opens: 'pages', answers: 'agent.read', header: { t: 'rep', rid: 'm3' },
		body: { ...read, turns: read.turns.slice(1), earlier: 5, messages: [{ promptId: 'm-8fd2', addr: 't7', state: 'queued', at: '2026-12-16T10:04:00.000Z', text: 'Also handle empty input files.' }] },
	};
	valid['host.rep.agent.screen'] = {
		dir: 'host', opens: 'pages', answers: 'agent.screen', header: { t: 'rep', rid: 'm4' },
		body: { addr: 't7', text: 'Do you trust the files in this folder?\n> 1. Yes, proceed', at: '2026-12-16T10:04:00.000Z', partial: true },
	};
	valid['client.req.term.start.once'] = {
		dir: 'client', opens: 'pages', header: { t: 'req', rid: 'm5' },
		body: { t: 'term.start', cwd: '~/code/demo', agent: 'claude', prompt: '- Set up linting.', startId: 'm-91aa', origin: 'mcp', model: 'opus', effort: 'high' },
	};
	valid['host.rep.started'] = {
		dir: 'host', opens: 'pages', answers: 'term.start', header: { t: 'rep', rid: 'm5' },
		body: { addr: 't21', lineId: 'hc:t21', state: 'running', trust: 'untrusted', message: { promptId: 'm-91aa', addr: 't21', state: 'handed-over', at: '2026-12-16T10:04:00.000Z' } },
	};
	valid['host.rep.started.ended'] = {
		dir: 'host', opens: 'pages', answers: 'term.start', header: { t: 'rep', rid: 'm7' },
		body: { addr: 't21', lineId: 'hc:t21', again: true, state: 'ended', message: { promptId: 'm-91aa', addr: 't21', state: 'unknown', at: '2026-12-16T10:04:00.000Z', reason: 'Its agent ended before the conversation showed it.' } },
	};
	valid['host.rep.error.start-unknown'] = {
		dir: 'host', opens: 'pages', header: { t: 'rep', rid: 'm8', code: 'start-unknown' },
		body: { message: 'An earlier try was not answered, and hc does not list its terminal. It may have started; nothing more was done. The same startId finds it once hc lists it, and never starts another.' },
	};
	valid['host.rep.error.folders'] = {
		dir: 'host', opens: 'pages', header: { t: 'rep', rid: 'm6', code: 'ambiguous-folder' },
		body: { message: '2 folders are called api on box. Nothing was started; give the path of one.', folders: ['/home/user/code/api', '/home/user/work/api'] },
	};
	valid['host.rep.error'] = { dir: 'host', opens: 'pages', header: { t: 'rep', rid: 'p1-9', code: 'request-gone' }, body: { message: 'The request was answered elsewhere.' } };

	// ---- calls, lines, terminals, usage: v1's content (section 8) ----
	for (const n of ['lines', 'snapshot', 'event.attention', 'call.accepted', 'call.ended', 'term.attached', 'term.closed', 'usage', 'host.settings', 'host.theme', 'session.answered']) {
		const m = v1(`host.${n}.json`);
		valid[`host.${n}`] = { dir: 'host', opens: 'shell', header: { t: String(m.t) }, body: strip(m) };
	}
	for (const n of ['call.start', 'line.send', 'term.attach', 'term.decide', 'term.looking', 'ui.focus']) {
		const m = v1(`client.${n}.json`);
		valid[`client.${n}`] = { dir: 'client', opens: 'shell', header: { t: String(m.t) }, body: strip(m) };
	}
	valid['host.term.info'] = { dir: 'host', opens: 'shell', header: { t: 'term.info' }, body: { addr: 't7', live: true, name: 'parser fix', machine: 'box', where: 'demo / work', agent: 'claude', attention: 'working', cols: 120, rows: 40 } };
	valid['host.term.info.agent'] = {
		dir: 'host',
		opens: 'shell',
		header: { t: 'term.info' },
		body: {
			addr: 't7', live: true, name: 'parser fix', machine: 'box', where: 'demo / work', agent: 'claude-code', attention: 'blocked', cols: 120, rows: 40,
			isAgent: true, session: 'claude-code', lineId: 'hc:t7', cwd: '/home/user/demo', error: true,
		},
	};
	valid['client.term.watch'] = { dir: 'client', opens: 'shell', header: { t: 'term.watch' }, body: { addr: 't7', on: true } };

	// ---- invalid ----
	invalid['host.sub.snap.no-epoch'] = { dir: 'host', header: { t: 'sub.snap', sub: 2, rev: 3 }, why: 'sub.snap without epoch' };
	invalid['client.sub.zero'] = { dir: 'client', header: { t: 'sub', sub: 0 }, body: { kind: 'workspace' }, why: 'subscription number 0' };
	invalid['client.sub.unknown-what'] = { dir: 'client', header: { t: 'sub', sub: 4 }, body: { kind: 'everything' }, why: 'unknown kind of subscription' };
	invalid['client.hello.no-token'] = { dir: 'client', header: { t: 'hello' }, body: { device: { kind: 'phone', name: 'Pixel' }, app: { name: 'x', version: '1' }, caps: [] }, why: 'hello without token' };
	invalid['host.sub.end.no-code'] = { dir: 'host', header: { t: 'sub.end', sub: 2 }, body: {}, why: 'sub.end without code' };
	invalid['host.alerts.unknown-kind'] = {
		dir: 'host',
		what: { kind: 'alerts' },
		header: { t: 'sub.snap', sub: 1, epoch: 'e', rev: 1 },
		body: { alerts: [{ id: 'x', kind: 'birthday', at: '2026-12-16T00:00:00Z' }], summary: { needs: 0, done: 0, working: 0, machines: [] } },
		why: 'an alert kind the schema does not know',
	};
	invalid['host.alerts.question-no-request'] = {
		dir: 'host',
		what: { kind: 'alerts' },
		header: { t: 'sub.snap', sub: 1, epoch: 'e', rev: 1 },
		body: { alerts: [{ id: 'q:t1:x', kind: 'question', at: '2026-12-16T00:00:00Z', addr: 't1', machine: 'box', name: 'n' }], summary: { needs: 1, done: 0, working: 0, machines: [] } },
		why: 'a question alert without its question',
	};
	invalid['host.session.entry-no-key'] = {
		dir: 'host',
		what: { kind: 'session', addr: 't7' },
		header: { t: 'sub.snap', sub: 2, epoch: 'e', rev: 1 },
		body: { ...session, turns: [{ ...session.turns[1], entries: [{ kind: 'text', messageId: 'm', text: 'no key' }] }] },
		why: 'an entry without its key',
	};
	invalid['host.session.tool-no-input'] = {
		dir: 'host',
		what: { kind: 'session', addr: 't7' },
		header: { t: 'sub.snap', sub: 2, epoch: 'e', rev: 1 },
		body: { ...session, turns: [{ ...session.turns[1], entries: [{ key: 'c', kind: 'tool', id: 'c', name: 'Bash', result: null, status: 'done', notification: null, report: null }] }] },
		why: 'a tool call without its input',
	};
	invalid['client.req.unknown'] = { dir: 'client', header: { t: 'req', rid: 'p9' }, body: { t: 'session.dance' }, why: 'a request the host does not serve' };

	// ---- the bytes ----
	const messages = Object.entries(valid).map(([name, f]) => {
		const body = f.bodyText !== undefined ? enc.encode(f.bodyText) : f.body === undefined ? new Uint8Array(0) : enc.encode(JSON.stringify(f.body));
		return { name, parts: encodeControlParts(f.header, body).map(hex) };
	});
	const frames = [
		{ name: 'term.data', hex: hex(encodeTerm(7, 0, enc.encode('ls\r'))), streamId: 7, kind: 0, payloadHex: hex(enc.encode('ls\r')) },
		{ name: 'term.credit', hex: hex(encodeTerm(7, 1, new Uint8Array([0x00, 0x10, 0x00, 0x00]))), streamId: 7, kind: 1, payloadHex: '00100000' },
		{ name: 'term.resize', hex: hex(encodeTerm(0x01020304, 3, new Uint8Array([120, 0, 40, 0]))), streamId: 0x01020304, kind: 3, payloadHex: '78002800' },
		{ name: 'pipe.1', hex: hex(encodePipe(1, enc.encode('{"id":1}\n'))), pipe: 1, payloadHex: hex(enc.encode('{"id":1}\n')) },
	];
	const broken = [
		{ name: 'empty', hex: '', why: 'an empty message' },
		{ name: 'unknown-type', hex: '05000000', why: 'type 0x05' },
		{ name: 'header-too-long', hex: '0000ff00' + hex(enc.encode('{"t":"x"}')), why: 'the header length passes the message' },
		{ name: 'header-not-json', hex: '00000300' + hex(enc.encode('t:x')), why: 'a header that is not JSON' },
		{ name: 'header-no-name', hex: '00000200' + hex(enc.encode('{}')), why: 'a header without t' },
		{ name: 'pipe-empty', hex: '11', why: 'a pipe message without data' },
		{ name: 'term-short', hex: '0107000000', why: 'a terminal frame cut short' },
	];
	return { valid, invalid, binary: { messages, frames, invalid: broken } };
}
