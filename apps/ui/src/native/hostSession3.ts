// The page's copy of one session over protocol 3 (design 11, section 4.2): the subscription's messages as the
// host sent them, passed on by the app without being read. A `sub.snap` replaces the copy; a `sub.patch`
// applies only with the same epoch and the rev one past ours (the app's store already asks again on a gap,
// so a hole here means the page missed something and asks the app to send it all again); `sub.end` closes.
// Turns are the plugin's own (Turn3 is the plugin's Turn with keys, cuts, a number and `live`), so making
// them the plugin's again is taking those off; a cut becomes a line saying how much the phone does not show.
//
// The session's info, the waiting request and the queue's rows keep v1's shapes (`@gjetr/conversation`);
// `pluginInfo` reads the plugin's `SessionInfo` out of the info.
import type { PendingRequest, PromptRow, SessionInfo as HostInfo } from '@gjetr/conversation';
import type { Entry3, Job3, SessionPage3, SessionPatch3, SessionSnap3, Turn3 } from '@gjetr/protocol/v3';
import type { SessionInfo, Turn, TurnEntry } from '@plugin/native/conversation';
import { applyTurnPatch3 } from '../../../../packages/protocol/src/v3/turnPatch.ts';

/** A subscription's message as the app passes it on: the header's fields, and the body as the host sent it. */
export interface SubMessage {
	t: 'sub.snap' | 'sub.patch' | 'sub.end';
	epoch?: string;
	rev?: number;
	code?: string;
	body: unknown;
}

/** The page's copy of the session. */
export interface HostView3 {
	sessionKey: string;
	addr: string;
	agent: 'claude-code' | 'codex';
	/** The subscription's numbering: a new epoch is a new count of revs and turns. */
	epoch: string;
	rev: number;
	info: HostInfo;
	/** Oldest first. A changed turn is a new object; an unchanged one keeps its identity. */
	turns: Turn3[];
	earlier: number | 'unknown';
	pending: PendingRequest | null;
	rows: PromptRow[];
	problem: string | null;
	/** Its own turn is over, whatever the terminal's status says: only what it left running (`jobs`) works. */
	resting: boolean;
	jobs: Job3[];
}

/** What a message changed, in the session model's terms. */
export interface ViewChange {
	/** Another session (a rotation, the first snapshot): everything is drawn again. */
	reset: boolean;
	/** With reset: the same session with earlier turns in front. */
	earlier?: boolean;
	/** Turns created or changed, oldest first. */
	changed: string[];
	removed: string[];
}

/** `ended`: the subscription's end code, and the host's reason when it gave one. */
export type Applied3 = ViewChange | 'resync' | { ended: string; message?: string } | null;

export class HostSession3 {
	view: HostView3 | null = null;
	private resyncing = false;
	/** The turns `page` brought: the only ones a snapshot that starts after them keeps. */
	private readonly paged = new Set<string>();

	apply(m: SubMessage): Applied3 {
		switch (m.t) {
			case 'sub.snap':
				return this.snapshot(m.epoch ?? '', m.rev ?? 0, m.body as SessionSnap3);
			case 'sub.patch':
				return this.patch(m.epoch ?? '', m.rev ?? 0, m.body as SessionPatch3);
			case 'sub.end':
				const message = (m.body as { message?: unknown } | null)?.message;
				return { ended: m.code ?? 'host', ...(typeof message === 'string' && message ? { message } : {}) };
		}
	}

	private snapshot(epoch: string, rev: number, m: SessionSnap3): ViewChange {
		const before = this.view;
		this.resyncing = false;
		this.view = {
			sessionKey: m.sessionKey,
			addr: m.addr,
			agent: m.agent,
			epoch,
			rev,
			info: m.info,
			turns: [...m.turns].sort((a, b) => a.n - b.n),
			earlier: m.earlier,
			pending: m.pending,
			rows: m.rows,
			problem: m.problem ?? null,
			resting: m.resting === true,
			jobs: m.jobs ?? [],
		};
		if (!before || before.sessionKey !== m.sessionKey) {
			this.paged.clear();
			return { reset: true, changed: [], removed: [] };
		}
		// The same session again (a resubscribe, a new link): only what differs is drawn again, so the reader
		// keeps their place.
		const old = new Map(before.turns.map((t) => [t.id, t] as const));
		const changed: string[] = [];
		this.view.turns = this.view.turns.map((t) => {
			const was = old.get(t.id);
			if (was && JSON.stringify(was) === JSON.stringify(t)) return was;
			changed.push(t.id);
			return t;
		});
		// Older turns the reader loaded ("Load earlier") are kept while the snapshot starts after them, within the
		// same epoch (the same numbering). Nothing else is: a transcript first opened on its tail gets a snapshot
		// again once it is read whole, renumbered, and the tail's first turn (cut, with an id of its own) is gone.
		const first = this.view.turns[0]?.n ?? Infinity;
		const older = epoch === before.epoch ? before.turns.filter((t) => this.paged.has(t.id) && t.n < first && !this.view!.turns.some((x) => x.id === t.id)) : [];
		if (older.length) this.view.turns = [...older, ...this.view.turns];
		const kept = new Set(this.view.turns.map((t) => t.id));
		for (const id of this.paged) if (!kept.has(id)) this.paged.delete(id);
		const now = new Set(this.view.turns.map((t) => t.id));
		return { reset: false, changed, removed: before.turns.filter((t) => !now.has(t.id)).map((t) => t.id) };
	}

	private patch(epoch: string, rev: number, m: SessionPatch3): Applied {
		const view = this.view;
		if (this.resyncing || !view) return null;
		if (epoch === view.epoch && rev <= view.rev) return null;
		if (epoch !== view.epoch || rev !== view.rev + 1) {
			this.resyncing = true;
			return 'resync';
		}
		let turns = view.turns;
		const changed: string[] = [];
		for (const p of m.turns ?? []) {
			const id = 'full' in p ? p.full.id : p.id;
			const at = turns.findIndex((t) => t.id === id);
			const next = applyTurnPatch3(at >= 0 ? turns[at] : undefined, p);
			if (!next) continue;
			turns = at >= 0 ? turns.map((t, i) => (i === at ? next : t)) : [...turns, next];
			changed.push(id);
		}
		turns = [...turns].sort((a, b) => a.n - b.n);
		const gone = new Set(m.removed ?? []);
		const removed = turns.filter((t) => gone.has(t.id)).map((t) => t.id);
		if (removed.length) turns = turns.filter((t) => !gone.has(t.id));
		this.view = {
			...view,
			rev,
			turns,
			info: m.info ?? view.info,
			pending: m.pending !== undefined ? m.pending : view.pending,
			rows: m.rows ?? view.rows,
			earlier: m.earlier ?? view.earlier,
			problem: m.problem !== undefined ? m.problem : view.problem,
			resting: m.resting ?? view.resting,
			jobs: m.jobs ?? view.jobs,
		};
		return { reset: false, changed: [...new Set(changed)].filter((id) => !gone.has(id)), removed };
	}

	/** Older turns (the answer to `session.earlier`), in front of those held. */
	page(m: SessionPage3): ViewChange | null {
		const view = this.view;
		if (!view || m.sessionKey !== view.sessionKey) return null;
		const held = new Set(view.turns.map((t) => t.id));
		for (const t of m.turns) if (!held.has(t.id)) this.paged.add(t.id);
		this.view = { ...view, turns: [...m.turns.filter((t) => !held.has(t.id)), ...view.turns].sort((a, b) => a.n - b.n), earlier: m.earlier };
		return { reset: true, earlier: true, changed: [], removed: [] };
	}
}

type Applied = ViewChange | 'resync' | null;

/** What the host left out of a text it cut, as the reader's last line. */
export function cutNote(omitted: number | undefined): string {
	if (!omitted) return '';
	return `\n\n*… ${omitted.toLocaleString('en')} more characters are not shown on the phone.*`;
}

/** A string at `path` in `o` with the cut's note after it (a path that does not reach a string is left). */
function noteCut(o: Record<string, unknown>, path: readonly (string | number)[], omitted: number): void {
	let at: unknown = o;
	for (const k of path.slice(0, -1)) {
		if (typeof at !== 'object' || at === null) return;
		at = (at as Record<string | number, unknown>)[k];
	}
	const last = path[path.length - 1];
	if (typeof at !== 'object' || at === null || last === undefined) return;
	const holder = at as Record<string | number, unknown>;
	if (typeof holder[last] === 'string') holder[last] = (holder[last] as string) + cutNote(omitted);
}

function pluginEntry(e: Entry3): TurnEntry {
	const { key: _k, cuts, ...rest } = e;
	if (!cuts?.length) return rest as TurnEntry;
	const out = structuredClone(rest) as Record<string, unknown>;
	for (const c of cuts) noteCut(out, c.path, c.omitted);
	return out as unknown as TurnEntry;
}

/** One protocol 3 turn as the plugin's. */
export function pluginTurn3(t: Turn3): Turn {
	const { n: _n, live: _l, promptImages, failedCalls, cuts, entries, ...head } = t;
	const turn = { ...head, entries: entries.map(pluginEntry) } as Record<string, unknown>;
	let dropped = 0;
	for (const c of cuts ?? []) {
		if (c.path.length === 1 && c.path[0] === 'entries') dropped += c.omitted;
		else noteCut(turn, c.path, c.omitted);
	}
	const front: TurnEntry[] = [];
	if (dropped) front.push({ kind: 'notice', text: `${dropped.toLocaleString('en')} earlier steps of this turn are not shown on the phone.`, at: t.ts ?? '' } as TurnEntry);
	if (promptImages) front.push({ kind: 'notice', text: promptImages === 1 ? 'The prompt came with an image.' : `The prompt came with ${promptImages} images.`, at: t.ts ?? '' } as TurnEntry);
	if (front.length) turn.entries = [...front, ...(turn.entries as TurnEntry[])];
	// At the end, where the reader looks once the turn is done; the host counts the calls the phone was not sent too.
	if (failedCalls) {
		const text = failedCalls === 1 ? '1 tool call in this turn failed.' : `${failedCalls.toLocaleString('en')} tool calls in this turn failed.`;
		turn.entries = [...(turn.entries as TurnEntry[]), { kind: 'notice', text, at: t.endTs ?? t.ts ?? '', tone: 'warn' } as TurnEntry];
	}
	return turn as unknown as Turn;
}

/** Converts each turn once per object. */
export class Turn3Cache {
	private readonly cache = new WeakMap<Turn3, Turn>();
	turn(t: Turn3): Turn {
		let turn = this.cache.get(t);
		if (!turn) {
			turn = pluginTurn3(t);
			this.cache.set(t, turn);
		}
		return turn;
	}
}

/** What the session runs with, in the plugin's fields. */
export function pluginInfo(info: HostInfo): SessionInfo {
	const out: SessionInfo = { cwd: info.cwd };
	if (info.model.current) out.model = { id: info.model.current.id, label: info.model.current.label };
	if (info.effort?.current) out.effort = info.effort.current.id;
	if (info.mode.current) out.permissionMode = info.mode.current.id;
	if (info.context) {
		out.contextUsed = info.context.used;
		if (info.context.window) out.contextWindow = { tokens: info.context.window, source: info.context.windowSource ?? 'agent' };
	}
	if (info.contextReport) out.contextReport = info.contextReport;
	if (info.agentVersion) out.agentVersion = info.agentVersion;
	if (info.branch) out.gitBranch = info.branch;
	return out;
}
