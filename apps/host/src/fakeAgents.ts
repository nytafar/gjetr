// The fake host's agents (design 05 on `serve --fake`): the real session service reads fixtures through the
// host's own parsers, so the fake serves sessions the way the real host does, over protocol 3 too.
//
// - Claude: each agent terminal's session label names a transcript in fixtures/conversation/claude, read from
//   disk by the plugin's LocalTranscriptSource, as the real host reads its own machine.
// - Codex: t2 is the TUI of a managed binding (its server terminal, t11, is hidden). Its App Server is a
//   replay of a real Codex 0.174 recording (fixtures/conversation/codex/approvals-0.174): thread/resume is
//   answered with the recorded thread, then what Codex sent plays up to its first approval request, which
//   waits for an answer; after the answer the rest plays at a walking pace.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assetPath } from './assets.ts';
import type { Clock } from '@gjetr-live/protocol';
import type { MessageChannel } from '@gjetr-live/codex';

const FIXTURES = assetPath('fixtures/conversation');

/** The managed Codex binding on t2 (server t11), and the thread of the recording it replays. */
export const FAKE_CODEX = {
	binding: '6f1c2d3e-0000-4000-8000-00000000c0de',
	thread: '01a26b2c-6e33-72f1-8f52-4ec29f10f220',
	recording: join(FIXTURES, 'codex/approvals-0.174/messages.jsonl'),
	sock: '/run/fake/gjetr-codex-6f1c2d3e.sock',
} as const;

/** Claude's fixture transcript per fake terminal. */
export const FAKE_CLAUDE: Record<string, string> = {
	t1: 'session-settings',
	t4: 'prompt-images',
	t5: 'compaction',
	t6: 'steer-and-notification',
	t7: 'plan-feedback',
	t10: 'subagent-own',
};

export function claudeTranscript(name: string): string {
	return join(FIXTURES, 'claude', name, 'transcript.jsonl');
}

/** The session label the plugin's hook writes: a made-up session id, the fixture's transcript. */
export function claudeLabel(addr: string): Record<string, string> {
	const name = FAKE_CLAUDE[addr];
	if (!name) return {};
	const n = Number(addr.replace(/\D/g, '')) || 0;
	const session = `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
	return { 'obsidian-herdr.session': JSON.stringify({ v: 1, session, transcript: claudeTranscript(name) }) };
}

/** t2's labels: the TUI of the managed binding. */
export const CODEX_TUI_LABELS = { 'gjetr.codex': FAKE_CODEX.binding, 'gjetr.codex.role': 'tui', 'gjetr.codex.thread': FAKE_CODEX.thread, 'gjetr.codex.gen': '1' };

/** The fake core's agent terminals beyond fake.ts's own (hc Terminal records); made up. */
export function agentTerminals(now: number): Array<Record<string, unknown>> {
	const base = { die_with_parent: false, keep: false, notify: false, rm: false, screen: 'exact', identity: '', pid: 1, foreground: null, reason: null, exit_code: null, signal: null, finished_ms: null, state: 'live', parent: null, created_ms: now - 600_000, cols: 80, rows: 30, title: '' };
	const t = (address: string, o: Record<string, unknown>) => ({ ...base, address, ...o });
	const claude = (state: string, extra: Record<string, unknown> = {}) => ({ state, app: 'claude-code', ...extra });
	const codex = (state: string) => ({ state, app: 'codex' });
	const cwd = '/home/user/code/demo';
	return [
		t('t6', { name: 'demo-claude', argv: ['claude'], cwd, reported: true, turn: 3, status_ms: now - 5_000, status: claude('working'), labels: { 'herdr.seen': '2', ...claudeLabel('t6') } }),
		t('t7', { name: 'demo-ask', argv: ['claude'], cwd, reported: true, turn: 1, status_ms: now - 20_000, status: claude('blocked', { kind: 'question', msg: 'Which validation library?' }), labels: { ...claudeLabel('t7') } }),
		t('t9', { name: 'demo-plain-codex', argv: ['codex'], cwd, reported: true, turn: 1, status_ms: now - 60_000, status: codex('idle'), labels: { 'herdr.seen': '1' } }),
		t('t10', { name: 'demo-subagent', argv: ['claude'], cwd, reported: true, turn: 2, status_ms: now - 60_000, status: claude('idle'), labels: { 'herdr.seen': '2', ...claudeLabel('t10') } }),
		t('t11', {
			name: 'gjetr-codex-6f1c2d3e', argv: ['sh', '-c', 'codex app-server'], cwd: '/rig/work', reported: false, turn: 0, status_ms: null, status: null,
			labels: { 'gjetr.codex': FAKE_CODEX.binding, 'gjetr.codex.role': 'server', 'gjetr.codex.sock': FAKE_CODEX.sock, 'gjetr.codex.bin': '/usr/bin/codex', 'gjetr.codex.gen': '1', 'gjetr.codex.thread': FAKE_CODEX.thread, 'gjetr.codex.scope': 'cwd:/rig/work', 'gjetr.codex.ver': '0.174.0' },
		}),
	];
}

interface Recorded {
	dir: string;
	msg: { id?: number | string; method?: string; params?: unknown; result?: unknown };
}

/** How long apart the recording's messages play after an answer, so a page sees the turn move. */
export const REPLAY_STEP_MS = 250;

/**
 * An App Server channel that answers the host's thread client from a recording: `initialize` and
 * `thread/resume` with what Codex answered there (the recorded `thread/start` stands in for the resume), the
 * rest with an empty result; then the recorded notifications and server requests play, each server request
 * waiting for its answer. A new channel plays it from the start, as Codex replays a waiting request.
 */
export function replayAppServer(file: string, clock: Clock): () => Promise<MessageChannel> {
	const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Recorded);
	const asked = new Map<unknown, string>();
	const answers = new Map<string, unknown>();
	let after = -1;
	lines.forEach((l, i) => {
		if (l.dir === 'out' && l.msg.method && l.msg.id !== undefined) asked.set(l.msg.id, l.msg.method);
		else if (l.dir === 'in' && !l.msg.method && l.msg.id !== undefined) {
			const method = asked.get(l.msg.id);
			if (method && !answers.has(method)) answers.set(method, l.msg.result);
			if (method === 'thread/start' && after < 0) after = i;
		}
	});
	// What Codex sends by itself after the thread is there: notifications and its own requests.
	const played = lines.slice(after + 1).filter((l) => l.dir === 'in' && l.msg.method).map((l) => l.msg);
	return async () => {
		let toClient: ((t: string) => void) | null = null;
		let ended: ((e: { reason: string }) => void) | null = null;
		let open = true;
		let at = 0;
		let waitingOn: number | string | null = null;
		const emit = (m: unknown) => void (open && toClient?.(JSON.stringify(m)));
		/** Plays until a server request waits; `paced`: one message per step. */
		const play = (paced: boolean) => {
			while (open && waitingOn === null && at < played.length) {
				const m = played[at++]!;
				if (m.id !== undefined) waitingOn = m.id;
				emit(m);
				if (paced && waitingOn === null) return void clock.after(REPLAY_STEP_MS, () => play(true));
			}
		};
		return {
			send(text) {
				if (!open) return false;
				const m = JSON.parse(text) as { id?: number | string; method?: string; params?: Record<string, unknown> };
				if (m.method === undefined) {
					// An answer to a server request: the recording goes on.
					if (m.id !== undefined && m.id === waitingOn) {
						waitingOn = null;
						clock.after(REPLAY_STEP_MS, () => play(true));
					}
					return;
				}
				if (m.id === undefined) return;
				let result: unknown = {};
				if (m.method === 'initialize') result = answers.get('initialize') ?? {};
				else if (m.method === 'thread/resume') {
					const r = (answers.get('thread/start') ?? {}) as { thread?: Record<string, unknown> };
					result = { ...r, thread: { ...r.thread, turns: [] }, initialTurnsPage: { data: [], nextCursor: null } };
				} else if (m.method === 'model/list') result = { data: [] };
				queueMicrotask(() => {
					emit({ id: m.id, result });
					// Codex replays a waiting request right after thread/resume answers.
					if (m.method === 'thread/resume') queueMicrotask(() => play(false));
				});
			},
			onMessage(h) {
				toClient = h;
			},
			onEnd(h) {
				ended = h;
			},
			close() {
				if (!open) return;
				open = false;
				ended?.({ reason: 'closed' });
			},
		};
	};
}
