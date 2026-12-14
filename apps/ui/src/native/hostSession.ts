// The page's copy of one session as the host sends it (design 05, 4.6), from the frames the app passes on.
// The same rules as `:core` `SessionReducer`: a snapshot replaces it, a patch applies only when its rev is
// exactly one past ours (otherwise the page asks the app for the session again), a page adds older turns.
// The phone holds a window of turns: a patch for a turn it does not hold is ignored, except a whole turn
// newer than any held one, which is a new turn. Turn patches are applied with the host's own
// `applyTurnPatch`, so the two ends cannot disagree on what a patch means.
import type { PendingRequest, PromptRow, SessionInfo, Turn } from '@gjetr-live/conversation';
import { applyTurnPatch } from '../../../../packages/conversation/src/patch.ts';
import type { SessionPage, SessionPatch, SessionSnapshot } from './bridge';

export interface HostView {
	sessionKey: string;
	addr: string;
	agent: 'claude-code' | 'codex';
	rev: number;
	info: SessionInfo;
	/** Oldest first. A changed turn is a new object; an unchanged one keeps its identity. */
	turns: Turn[];
	earlier: number | 'unknown';
	pending: PendingRequest | null;
	rows: PromptRow[];
	problem: string | null;
}

/** What a frame changed, in the session model's terms. */
export interface ViewChange {
	/** Another session (a rotation, the first snapshot): everything is drawn again. */
	reset: boolean;
	/** With reset: the same session with earlier turns in front. */
	earlier?: boolean;
	/** Turns created or changed, oldest first. */
	changed: string[];
	removed: string[];
}

export type Applied = ViewChange | 'resync' | null;

export class HostSession {
	view: HostView | null = null;
	/** A patch did not follow: patches are dropped until the next snapshot. */
	private resyncing = false;

	apply(msg: SessionSnapshot | SessionPatch | SessionPage): Applied {
		switch (msg.t) {
			case 'session.snapshot':
				return this.snapshot(msg);
			case 'session.patch':
				return this.patch(msg);
			case 'session.page':
				return this.page(msg);
		}
	}

	private snapshot(m: SessionSnapshot): ViewChange {
		const before = this.view;
		this.resyncing = false;
		this.view = {
			sessionKey: m.sessionKey,
			addr: m.addr,
			agent: m.agent,
			rev: m.rev,
			info: m.info,
			turns: [...m.turns].sort((a, b) => a.n - b.n),
			earlier: m.earlier,
			pending: m.pending,
			rows: m.rows,
			problem: m.problem ?? null,
		};
		if (!before || before.sessionKey !== m.sessionKey) return { reset: true, changed: [], removed: [] };
		// The same session again (a resync, a reconnect): only what differs is drawn again, so the reader
		// keeps their place. Turns that did not change keep the object the page already drew.
		const old = new Map(before.turns.map((t) => [t.id, t] as const));
		const changed: string[] = [];
		this.view.turns = this.view.turns.map((t) => {
			const was = old.get(t.id);
			if (was && JSON.stringify(was) === JSON.stringify(t)) return was;
			changed.push(t.id);
			return t;
		});
		const now = new Set(this.view.turns.map((t) => t.id));
		return { reset: false, changed, removed: before.turns.filter((t) => !now.has(t.id)).map((t) => t.id) };
	}

	private patch(m: SessionPatch): Applied {
		const view = this.view;
		if (this.resyncing || !view) return null;
		// Already in what the page holds: the app sent the session as it stood, and the patch after it.
		if (m.sessionKey === view.sessionKey && m.rev <= view.rev) return null;
		if (m.sessionKey !== view.sessionKey || m.rev !== view.rev + 1) {
			this.resyncing = true;
			return 'resync';
		}
		let turns = view.turns;
		const changed: string[] = [];
		for (const p of m.turns ?? []) {
			if ('full' in p) {
				const at = turns.findIndex((t) => t.id === p.full.id);
				const newest = turns.reduce((n, t) => Math.max(n, t.n), 0);
				if (at >= 0) turns = turns.map((t, i) => (i === at ? p.full : t));
				else if (turns.length === 0 || p.full.n > newest) turns = [...turns, p.full];
				else continue; // an older turn the phone does not hold
				changed.push(p.full.id);
			} else {
				const at = turns.findIndex((t) => t.id === p.id);
				if (at < 0) continue;
				const next = applyTurnPatch(turns[at], p);
				if (!next) continue;
				turns = turns.map((t, i) => (i === at ? next : t));
				changed.push(p.id);
			}
		}
		turns = [...turns].sort((a, b) => a.n - b.n);
		const gone = new Set(m.removed ?? []);
		const removed = turns.filter((t) => gone.has(t.id)).map((t) => t.id);
		if (removed.length) turns = turns.filter((t) => !gone.has(t.id));
		this.view = {
			...view,
			rev: m.rev,
			turns,
			info: m.info ?? view.info,
			pending: m.pending !== undefined ? m.pending : view.pending,
			rows: m.rows ?? view.rows,
			earlier: m.earlier ?? view.earlier,
			problem: m.problem !== undefined ? m.problem : view.problem,
		};
		return { reset: false, changed: [...new Set(changed)].filter((id) => !gone.has(id)), removed };
	}

	private page(m: SessionPage): Applied {
		const view = this.view;
		if (!view || m.sessionKey !== view.sessionKey) return null;
		const held = new Set(view.turns.map((t) => t.id));
		this.view = { ...view, turns: [...m.turns.filter((t) => !held.has(t.id)), ...view.turns].sort((a, b) => a.n - b.n), earlier: m.earlier };
		return { reset: true, earlier: true, changed: [], removed: [] };
	}
}
