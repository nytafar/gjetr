// The fake host's session view (design 05, 8): replays fixtures/session/<case>/ for the terminal
// each case belongs to. `session.open` gets the case's snapshot, then its timed lines play at their
// pace; a request with scripted reactions (session.prompt, session.answer, session.setting, ...)
// plays those. rev and sessionKey are rewritten per open session, so replays chain whatever the
// client did. `long-500` serves older pages from the synthetic builder. Everything else answers
// the way the real host would in phase 2, without doing anything.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Clock, HostBody } from '@gjetr-live/protocol';
import type { FeatureLink, FeatureMessage } from '@gjetr-live/engine';
import type { HerdrTerminal } from '@gjetr-live/herdr';
import { LONG_TURNS, longTurn } from '@gjetr-live/conversation/testing';
import type { SessionFeature } from './herdr/front.ts';
import type { TermExtras } from './herdr/workspaceFeed.ts';
import type { CodexDecision } from '@gjetr-live/conversation';
import type { PendingRequest } from '@gjetr-live/conversation';
import { decidable, DECISION_TEXT, denyDecision, lastingDecision } from './session/view.ts';

/** As the real host: only a paired phone or watch answers while requireTap is on. */
const TAP_KINDS = new Set(['phone', 'watch']);

type Msg = Record<string, unknown> & { t: string };
type Line = { after: number; on?: string; msg: Msg };
interface Case {
	name: string;
	open: Msg;
	script: Line[];
}

export const SESSION_FIXTURES = join(import.meta.dirname, '../../../fixtures/session');

export function loadSessionCases(dir = SESSION_FIXTURES): Case[] {
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((n) => existsSync(join(dir, n, 'open.json')))
		.map((name) => ({
			name,
			open: JSON.parse(readFileSync(join(dir, name, 'open.json'), 'utf8')) as Msg,
			script: readFileSync(join(dir, name, 'script.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line),
		}));
}

/** The fake core's extra terminals for the cases (hc Terminal records). t2 and t4/t5 exist already. */
export function sessionTerminals(now: number): Array<Record<string, unknown>> {
	const base = { die_with_parent: false, keep: false, notify: false, rm: false, screen: 'exact', identity: '', pid: 1, foreground: null, reason: null, exit_code: null, signal: null, finished_ms: null, state: 'live', parent: null, created_ms: now - 600_000, cols: 80, rows: 30, title: '' };
	const t = (address: string, o: Record<string, unknown>) => ({ ...base, address, ...o });
	const claude = (state: string, extra: Record<string, unknown> = {}) => ({ state, app: 'claude-code', ...extra });
	const codex = (state: string, extra: Record<string, unknown> = {}) => ({ state, app: 'codex', ...extra });
	const cwd = '/home/user/code/demo';
	return [
		t('t6', { name: 'demo-claude', argv: ['claude'], cwd, reported: true, turn: 3, status_ms: now - 5_000, status: claude('working'), labels: { 'herdr.seen': '2' } }),
		t('t7', { name: 'demo-ask', argv: ['claude'], cwd, reported: true, turn: 1, status_ms: now - 20_000, status: claude('blocked', { kind: 'question', msg: 'Which validation library?' }), labels: {} }),
		t('t8', { name: 'gjetr-codex-6f1c2d3e', argv: ['sh', '-c', 'codex app-server'], cwd, reported: false, turn: 0, status_ms: null, status: null, labels: { 'gjetr.codex': '6f1c2d3e-0000-4000-8000-00000000f1r5', 'gjetr.codex.role': 'server' } }),
		t('t9', { name: 'demo-count', argv: ['codex'], cwd, reported: true, turn: 1, status_ms: now - 60_000, status: codex('idle'), labels: { 'herdr.seen': '1' } }),
		t('t12', { name: 'demo-plain-codex', argv: ['codex'], cwd, reported: true, turn: 0, status_ms: now - 30_000, status: codex('idle'), labels: {} }),
		t('t10', { name: 'demo-big', argv: ['claude'], cwd, reported: true, turn: 2, status_ms: now - 60_000, status: claude('idle'), labels: { 'herdr.seen': '2' } }),
	];
}

const subst = (v: unknown, vars: Record<string, string>): unknown => {
	if (typeof v === 'string') return v.replace(/\$(reqId|promptId|text)\b/g, (_, k: string) => vars[k] ?? '');
	if (Array.isArray(v)) return v.map((x) => subst(x, vars));
	if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, subst(x, vars)]));
	return v;
};

export function fakeSessions(o: { clock: Clock; cases?: Case[] }): SessionFeature & { readonly requireTap: boolean; readonly parkAfterSec: number } {
	const cases = o.cases ?? loadSessionCases();
	const byAddr = new Map(cases.map((c) => [String(c.open.addr), c]));
	const links = new Set<FeatureLink>();
	let requireTap = false;
	/** parkAfterSec (design 06); the fake host's engine reads it. */
	let parkAfterSec = 15;
	let touch = () => {};
	const settings = (): HostBody => ({ t: 'host.settings', requireTap, parkAfterSec });

	const extras = (t: HerdrTerminal): TermExtras => {
		const c = byAddr.get(t.address);
		if (c) {
			const p = c.open.pending as { id: string; kind: 'codex-command' | 'question'; command?: string; decisions?: string[]; questions?: Array<{ question: string }> } | null;
			const request = p ? { request: { id: p.id, kind: p.kind, summary: p.command ?? p.questions?.[0]?.question ?? p.kind, decidable: p.kind === 'codex-command' && decidable((p.decisions ?? []) as CodexDecision[]) } } : {};
			return { session: c.open.agent as 'claude-code' | 'codex', ...request };
		}
		const agent = t.status?.app ?? t.argv[0];
		if (agent === 'codex') return { sessionWhy: 'Codex was started outside Gjetr. Start it as Codex (managed) for the session view.' };
		if (agent === 'claude' || agent === 'claude-code') return { sessionWhy: 'The session view needs the session hook. Install it from Gjetr for Obsidian or from Settings.' };
		return {};
	};

	return {
		get requireTap() {
			return requireTap;
		},
		get parkAfterSec() {
			return parkAfterSec;
		},
		extras,
		hidden: () => false,
		bind(t) {
			touch = t;
		},
		join(link) {
			links.add(link);
			const send = (b: HostBody) => link.send(b);
			if (link.features.has('session')) send(settings());
			/** Open sessions on this link: the case, its current key and rev, and the timers playing. */
			const open = new Map<string, { c: Case; key: string; rev: number; cancels: Array<() => void> }>();
			const err = (reqId: string, code: string, message: string) => send({ t: 'error', reqId, code, message, fatal: false });

			function play(s: { c: Case; key: string; rev: number; cancels: Array<() => void> }, lines: Line[], vars: Record<string, string>): void {
				let at = 0;
				for (const l of lines) {
					at += l.after;
					s.cancels.push(o.clock.after(at, () => {
						const m = subst(l.msg, vars) as Msg;
						if (m.t === 'session.snapshot') {
							open.delete(s.key);
							s.key = String(m.sessionKey);
							s.rev = Number(m.rev);
							open.set(s.key, s);
						} else if (m.t === 'session.patch') {
							m.sessionKey = s.key;
							m.rev = ++s.rev;
						}
						const { v: _v, ...body } = m;
						send(body as HostBody);
					}));
				}
			}

			function sessionOf(m: { reqId?: string; sessionKey: string }): { c: Case; key: string; rev: number; cancels: Array<() => void> } | null {
				const s = open.get(m.sessionKey);
				if (!s && m.reqId) err(m.reqId, 'stale', `no open session ${m.sessionKey}`);
				return s ?? null;
			}

			function react(m: FeatureMessage & { reqId: string; sessionKey: string }, vars: Record<string, string>, otherwise: () => void): void {
				const s = sessionOf(m);
				if (!s) return;
				const lines = s.c.script.filter((l) => l.on === m.t);
				if (lines.length) play(s, lines, { reqId: m.reqId, ...vars });
				else otherwise();
			}

			return {
				message(m) {
					switch (m.t) {
						case 'session.open': {
							const c = byAddr.get(m.addr);
							if (!c) return err(m.reqId, m.addr.startsWith('t') ? 'no-session' : 'unknown-terminal', 'No session view for this terminal.');
							const key = String(c.open.sessionKey);
							for (const x of open.values()) if (x.c === c) for (const cancel of x.cancels) cancel();
							if (open.size >= 4 && !open.has(key)) return err(m.reqId, 'too-many-sessions', 'At most 4 open sessions per link.');
							const turns = (c.open.turns as unknown[]).slice(-(m.turns ?? 20));
							const s = { c, key, rev: Number(c.open.rev), cancels: [] as Array<() => void> };
							open.set(key, s);
							const { v: _v, ...snap } = c.open;
							const earlier = typeof c.open.earlier === 'number' ? c.open.earlier + ((c.open.turns as unknown[]).length - turns.length) : c.open.earlier;
							send({ ...(snap as HostBody & { t: 'session.snapshot' }), reqId: m.reqId, turns: turns as never, earlier: earlier as number });
							play(s, c.script.filter((l) => !l.on), {});
							return;
						}
						case 'session.close': {
							const s = open.get(m.sessionKey);
							if (s) for (const cancel of s.cancels) cancel();
							open.delete(m.sessionKey);
							return;
						}
						case 'session.earlier': {
							const s = sessionOf(m);
							if (!s) return;
							if (s.c.name !== 'long-500') return send({ t: 'session.page', reqId: m.reqId, sessionKey: m.sessionKey, turns: [], earlier: 0 });
							const before = Number(/u-long-(\d+)/.exec(m.before)?.[1] ?? LONG_TURNS + 1);
							const from = Math.max(1, before - m.turns);
							const turns = Array.from({ length: before - from }, (_, i) => longTurn(from + i));
							return send({ t: 'session.page', reqId: m.reqId, sessionKey: m.sessionKey, turns, earlier: from - 1 });
						}
						case 'session.prompt': {
							// Acked as the real host does; the case's own patches (rows, turns) follow.
							const s = sessionOf(m);
							if (!s) return;
							send({ t: 'ack', reqId: m.reqId });
							play(s, s.c.script.filter((l) => l.on === m.t && l.msg.t !== 'ack'), { reqId: m.reqId, promptId: m.promptId, text: m.text });
							return;
						}
						case 'session.answer':
							if (requireTap && !TAP_KINDS.has(link.device.kind)) return err(m.reqId, 'tap-required', 'Answer in the app or the notification');
							return react(m, {}, () => err(m.reqId, 'unsupported', 'Answering this request from here comes later.'));
						case 'session.queue':
						case 'session.interrupt':
							return react(m, {}, () => send({ t: 'ack', reqId: m.reqId }));
						case 'session.setting':
							return react(m, {}, () => err(m.reqId, 'unsupported', 'Not changeable from here yet'));
						case 'session.complete':
						case 'session.item':
							return err(m.reqId, 'unsupported', 'Not supported yet');
						case 'session.readMarkdown':
							return err(m.reqId, 'unsupported', 'The simulated host has no agent files.');
						case 'term.decide': {
							if (requireTap && !TAP_KINDS.has(link.device.kind)) return err(m.reqId, 'tap-required', 'Answer in the app or the notification');
							const c = byAddr.get(m.addr);
							const p = c?.open.pending as { id?: string } | null | undefined;
							if (!p || p.id !== m.requestId) return err(m.reqId, 'request-gone', 'Already answered');
							return send({ t: 'session.answered', reqId: m.reqId, ok: true, outcome: 'sent', sent: m.decision === 'approve' ? 'Allow (accept)' : 'Decline (decline)' });
						}
						case 'term.pending': {
							const waiting = cases
								.filter((c) => c.open.pending && (!m.addr || String(c.open.addr) === m.addr))
								.map((c) => ({ addr: String(c.open.addr), request: c.open.pending as PendingRequest }));
							return send({ t: 'term.waiting', reqId: m.reqId, waiting });
						}
						case 'term.answer': {
							if (requireTap) return err(m.reqId, 'tap-required', 'Answer in the app or the notification');
							const p = byAddr.get(m.addr)?.open.pending as { id?: string; decisions?: CodexDecision[] } | null | undefined;
							if (!p || p.id !== m.requestId) return send({ t: 'session.answered', reqId: m.reqId, ok: false, outcome: 'gone', error: 'Already answered' });
							const decisions = p.decisions ?? [];
							const decision = m.answer === 'deny' ? (denyDecision(decisions) ?? 'decline') : m.once ? 'accept' : lastingDecision(decisions);
							return send({ t: 'session.answered', reqId: m.reqId, ok: true, outcome: 'sent', sent: DECISION_TEXT[decision] });
						}
						case 'host.setting':
							if (!TAP_KINDS.has(link.device.kind)) return err(m.reqId, 'tap-required', 'This setting is changed from the app.');
							if (m.requireTap === undefined && m.parkAfterSec === undefined) return err(m.reqId, 'bad-setting', 'No setting given.');
							requireTap = m.requireTap ?? requireTap;
							parkAfterSec = m.parkAfterSec ?? parkAfterSec;
							for (const l of links) if (l.features.has('session')) l.send(settings());
							return send({ t: 'ack', reqId: m.reqId });
						case 'term.start':
						{
							// Managed Codex opens on its server (t8); plain Codex is a terminal without a session view (t12).
							const addr = m.agent === 'codex' ? 't8' : m.agent === 'codex-plain' ? 't12' : 't6';
							return send({ t: 'term.started', reqId: m.reqId, addr, lineId: `hc:${addr}` });
						}
						case 'term.stop':
							return send({ t: 'ack', reqId: m.reqId });
						case 'claude.hook':
							return send({
								t: 'claude.hook.state', reqId: m.reqId, machine: m.machine ?? 'fake-host', state: 'installed',
								settingsPath: '/home/user/.claude/settings.json', scriptPath: '/home/user/.claude/hooks/obsidian-herdr-session.sh',
							});
						case 'ui.focus':
							return;
					}
				},
				close() {
					links.delete(link);
					for (const s of open.values()) for (const cancel of s.cancels) cancel();
					open.clear();
				},
			};
		},
		close() {
			links.clear();
			touch = () => {};
			void touch;
		},
	};
}
