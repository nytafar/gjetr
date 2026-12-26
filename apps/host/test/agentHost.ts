// A session service over a fake hc with one Claude terminal, for the requests by address (agent.*): what was
// typed, a transcript that can grow, and a state dir a second host can be started on.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeClock, type HostMessage } from '@gjetr/protocol';
import { HerdrState } from '@gjetr/herdr';
import type { AgentReceipt } from '@gjetr/protocol/v3';
import type { ManagedCodex } from '../src/session/managed.ts';
import { createSessionService, type SessionDeps } from '../src/session/service.ts';
import { pageLink } from './pageLink.ts';

export const micro = async (n = 60) => {
	for (let i = 0; i < n; i++) await Promise.resolve();
};
const label = JSON.stringify({ v: 1, session: 'cs1', pid: 42, transcript: '/w/.claude/cs1.jsonl' });
export const claude = (state: string, o: Record<string, unknown> = {}) => ({ address: 't3', argv: ['claude'], cwd: '/w', state: 'live', labels: { 'obsidian-herdr.session': label }, status: { app: 'claude-code', state }, turn: 0, title: '', pid: 1, foreground: { pid: 42, cwd: '/w' }, ...o });
let n = 0;
const at = (): string => new Date(Date.parse('2026-12-12T10:00:00Z') + ++n * 1000).toISOString();
/** A transcript line, which follows the one made before it, as Claude's records do. */
let last: string | null = null;
const line = (id: string, o: Record<string, unknown>): string => {
	const text = JSON.stringify({ ...o, uuid: id, parentUuid: last, timestamp: at(), sessionId: 'cs1' });
	last = id;
	return text;
};
/** The next line is the first of a new transcript: a test's turn ids and times do not hang on the tests before it. */
export const newTranscript = (): void => {
	n = 0;
	last = null;
};
export const said = (text: string) => line(`u${++n}`, { type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: text } });
export const replied = (text: string) => line(`a${++n}`, { type: 'assistant', message: { id: `m${n}`, role: 'assistant', content: [{ type: 'text', text }] } });
/** Claude's record of a turn that ended by itself. */
export const ended = () => line(`d${++n}`, { type: 'system', subtype: 'turn_duration', durationMs: 1000, isMeta: false });

export type Handler = (method: string, params: Record<string, unknown>) => unknown;

export function agentHost(o: { state?: string; dir?: string; file?: string[]; terms?: unknown[]; hc?: Handler; readWaits?: () => Promise<void>; deps?: Partial<SessionDeps> } = {}) {
	const dir = o.dir ?? mkdtempSync(join(tmpdir(), 'gjetr-agent-'));
	const clock = fakeClock(Date.parse('2026-12-12T12:00:00Z'));
	const herdr = new HerdrState();
	herdr.apply({ kind: 'snapshot', seq: 1, terminals: o.terms ?? [claude(o.state ?? 'idle')] });
	const file = o.file ?? [said('hello'), replied('hi'), ended()];
	const calls: Array<Record<string, unknown> & { method: string }> = [];
	const logs: string[] = [];
	const request = async <T>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
		if (method === 'file.read' && String(params.path).endsWith('.jsonl')) {
			await o.readWaits?.();
			const offset = Number(params.offset ?? 1);
			if (offset > file.length && offset > 1) throw Object.assign(new Error(`offset ${offset}: the file has ${file.length} lines`), { kind: 'invalid_params' });
			const lines = file.slice(offset - 1);
			return { text: lines.map((l) => `${l}\n`).join(''), first: offset, last: offset + lines.length - 1, lines: file.length } as T;
		}
		calls.push({ method, ...params });
		return ((await o.hc?.(method, params)) ?? {}) as T;
	};
	const svc = createSessionService({
		herdr, request, clock, hostId: 'h', queueDir: dir,
		connectCodex: async () => {
			throw new Error('no codex here');
		},
		managed: {} as ManagedCodex,
		settings: { get: () => ({ requireTap: false, parkAfterSec: 15 }), set: () => {} },
		log: (_l, m) => void logs.push(m),
		...o.deps,
	});
	const step = async (ms = 200) => {
		await micro();
		clock.advance(ms);
		await micro();
	};
	/** Runs until nothing waits on the first seconds' timers (a cold session's read and its moment more, the look at a start). */
	const settle = async () => {
		for (let i = 0; i < 10; i++) await step();
	};
	const status = async (state: string) => {
		herdr.apply({ kind: 'event', event: { type: 'status', terminal: 't3', data: { status: { app: 'claude-code', state } } } as never });
		await settle();
	};
	/** The transcript grew. */
	const grow = async (...lines: string[]) => {
		file.push(...lines);
		herdr.apply({ kind: 'event', event: { type: 'title', terminal: 't3', data: { title: `t${file.length}` } } as never });
		for (let i = 0; i < 10; i++) await step(500);
	};
	const link = (name = 'mcp', kind: 'cli' | 'phone' = 'cli') => {
		const page = pageLink(svc, step, kind, name);
		let rid = 0;
		/** Sends a request and returns how to read its answer. */
		const post = (m: Record<string, unknown>) => {
			const reqId = `${name}-${++rid}`;
			page.deliver({ ...m, reqId } as never);
			return () => (page.out.find((r) => r.t === 'rep' && r.rid === reqId)?.body ?? page.inbox.find((r) => 'reqId' in r && r.reqId === reqId)) as unknown;
		};
		const ask = async <T = AgentReceipt>(m: Record<string, unknown>): Promise<T> => {
			const answer = post(m);
			await settle();
			return answer() as T;
		};
		const send = (promptId: string, text: string, more: Record<string, unknown> = {}) => ask({ t: 'agent.send', addr: 't3', promptId, text, when: 'queue', ...more });
		const receipt = (promptId: string) => ask({ t: 'agent.receipt', promptId });
		const error = (r: unknown) => (r as Extract<HostMessage, { t: 'error' }> | undefined)?.code;
		return { ...page, post, ask, send, receipt, error, inbox: page.inbox, rawSend: page.send };
	};
	const typed = () => calls.filter((c) => c.method === 'terminal.send').map((c) => c.text);
	return { dir, clock, herdr, svc, calls, logs, file, step, settle, status, grow, link, typed };
}
