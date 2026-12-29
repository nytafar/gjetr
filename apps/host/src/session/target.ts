// Which session a terminal shows, read off its labels and the managed bindings: a Claude transcript, a managed
// Codex's thread (or none yet), or no session, with why.
import type { HerdrTerminal } from '@gjetr/herdr';
import { REMOTE_CODEX, type ManagedBinding } from './managed.ts';

const CLAUDE_LABEL = 'obsidian-herdr.session';

/** Why a session cannot be shown, written to or answered. */
export const WHY = {
	plainCodex: 'Codex was started outside Gjetr. Start it as Codex (managed) for the session view.',
	noHook: 'The session view needs the session hook. Install it from Settings.',
	starting: 'Claude is starting. If the terminal shows it ready, the session hook is missing: install it from Settings.',
	stalePid: 'The session label belongs to a Claude that has stopped. It is written again at its next start or /clear.',
	remoteCodex: REMOTE_CODEX,
	noServer: 'This Codex agent\'s App Server is not running.',
	tapRequired: 'Answer in the app or the notification',
	cosNoThread: 'The CoS has no Codex thread yet. It is made at the first request.',
	cosReadOnly: 'The CoS session is read-only. Write to the CoS on its line.',
	cosDown: 'The CoS\'s Codex is not running.',
};

/** Where a session is read and driven. The same session has the same `key`, whichever terminal shows it. */
export type Source =
	| { via: 'transcript'; key: string; addr: string; machine: string | null; path: string }
	| { via: 'thread'; key: string; addr: string; binding: ManagedBinding }
	| { via: 'draft'; key: string; addr: string; binding: ManagedBinding }
	/** CoS's own Codex thread on the host's App Server (05 §10): shown, never written to. */
	| { via: 'cos'; key: string; addr: string; threadId: string };

export type Target = Source | { via: 'none'; why?: string; agent?: 'claude-code' | 'codex' };

/** A managed Codex nothing was said to yet. */
export const draftOf = (b: ManagedBinding): Source => ({ via: 'draft', key: `codex:${b.bindingId}:new`, addr: b.server, binding: b });

/** The source for one terminal, from its labels and the bindings. */
export function resolveTarget(t: HerdrTerminal, bindings: Map<string, ManagedBinding>): Target {
	const bindingId = t.labels['gjetr.codex'];
	if (bindingId) {
		const b = bindings.get(bindingId);
		if (!b) return { via: 'none', why: WHY.noServer, agent: 'codex' };
		if (!b.local) return { via: 'none', why: WHY.remoteCodex, agent: 'codex' };
		if (b.thread) return { via: 'thread', key: `codex:${b.bindingId}:${b.thread}`, addr: b.tui ?? b.server, binding: b };
		return draftOf(b);
	}
	const app = t.status?.app ?? '';
	const label = t.labels[CLAUDE_LABEL];
	if (label) {
		let v: { v?: unknown; session?: unknown; pid?: unknown; transcript?: unknown } = {};
		try {
			v = JSON.parse(label) as typeof v;
		} catch {
			/* a broken label is no label */
		}
		if (v.v === 1 && typeof v.session === 'string' && typeof v.transcript === 'string' && v.session && v.transcript) {
			// U2: the label belongs to the Claude that runs now, or it is stale.
			if (typeof v.pid === 'number' && t.fgPid !== null && v.pid !== t.fgPid) return { via: 'none', why: WHY.stalePid, agent: 'claude-code' };
			const slash = t.address.indexOf('/');
			return { via: 'transcript', key: `claude:${v.session}`, addr: t.address, machine: slash > 0 ? t.address.slice(0, slash) : null, path: v.transcript };
		}
	}
	if (app === 'claude-code' || /(^|\/)claude$/.test(t.argv[0] ?? '')) return { via: 'none', why: t.status ? WHY.noHook : WHY.starting, agent: 'claude-code' };
	if (app === 'codex') return { via: 'none', why: WHY.plainCodex, agent: 'codex' };
	return { via: 'none' };
}

/** What a session's queue is kept under: the agent, whatever session it is in now. Null: no queue (CoS). */
export const queueAgent = (tg: Target): string | null =>
	tg.via === 'transcript' ? tg.addr : tg.via === 'thread' || tg.via === 'draft' ? `codex:${tg.binding.bindingId}` : null;
