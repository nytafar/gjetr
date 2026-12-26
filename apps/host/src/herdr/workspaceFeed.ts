// WorkspaceFeed: HerdrState → `workspace` and `workspace.patch` (design 04, 4.2). One rev for all
// links: a link joins with the whole workspace at the current rev and then gets every patch, each
// exactly one above the last. Patches carry the whole Term of each changed terminal and go out at
// most every 250 ms. A reset in hc (a new snapshot, `missed`) sends the whole workspace again.
import type { Clock, HostBody, Machine, Space, Term } from '@gjetr/protocol';
import { LABEL_ORIGIN } from '../session/managed.ts';
import { agentOf, isAgentTerminal, machineOf, seenTurn, type HerdrState, type HerdrTerminal } from '@gjetr/herdr';

export const PATCH_EVERY_MS = 250;
/** Above this, `workspace` goes without `title` and `where`. */
export const WORKSPACE_TRIM_BYTES = 200 * 1024;

type Send = (body: HostBody) => void;

export interface WorkspaceFeed {
	/** Sends `workspace` to the link now, then patches until the returned function is called. */
	join(send: Send): () => void;
	/** Something outside HerdrState changed a terminal (its session extras): patch soon. */
	touch(): void;
	/** `workspace.sync`: the whole workspace again, to this link. */
	resend(send: Send): void;
	close(): void;
}

export interface WorkspaceFeedOptions {
	state: HerdrState;
	clock: Clock;
	/** welcome.host.name: the machine of local terminals. */
	hostName: string;
	/** The line a terminal can be called on, if any (targets-hc). */
	lineIdOf: (t: HerdrTerminal) => string | null;
	/** The session view's fields of a terminal (design 05, 4.5), from SessionService. Default: a Claude terminal with a session label. */
	extras?: (t: HerdrTerminal) => TermExtras;
	/** Terminals not shown at all (a managed Codex App Server once its TUI runs). */
	hidden?: (t: HerdrTerminal) => boolean;
	patchEveryMs?: number;
	trimBytes?: number;
}

/** The session view is offered for Claude Code terminals Gjetr knows the transcript of (phase 2). */
const LABEL_SESSION = 'obsidian-herdr.session';

export type TermExtras = Partial<Pick<Term, 'session' | 'sessionWhy' | 'request' | 'account' | 'lastTurnEndedAt' | 'heldMessages'>>;

export const defaultExtras = (t: HerdrTerminal): TermExtras => (agentOf(t) === 'claude-code' && t.labels[LABEL_SESSION] ? { session: 'claude-code' } : {});

export function termOf(o: Pick<WorkspaceFeedOptions, 'state' | 'hostName' | 'lineIdOf' | 'extras'>, t: HerdrTerminal): Term {
	const { state } = o;
	const agent = agentOf(t);
	const seen = seenTurn(t);
	const place = state.placement(t.address);
	const lineId = o.lineIdOf(t);
	const where = t.labels.where;
	return {
		addr: t.address,
		machine: machineOf(t.address) ?? o.hostName,
		...(t.name ? { name: t.name } : {}),
		...(t.title ? { title: t.title } : {}),
		...(agent ? { agent } : {}),
		isAgent: isAgentTerminal(t),
		cwd: t.cwd,
		...(where ? { where } : {}),
		...(t.parent ? { parent: t.parent } : {}),
		...place,
		...(t.status ? { status: { state: t.status.state, ...(t.status.kind ? { kind: t.status.kind } : {}), ...(t.status.msg ? { msg: t.status.msg } : {}) } } : {}),
		attention: state.attention(t),
		turn: t.turn,
		...(seen !== null ? { seenTurn: seen } : {}),
		pinned: state.pinned(t),
		...(t.statusMs !== null ? { statusAt: new Date(t.statusMs).toISOString() } : {}),
		...(lineId ? { lineId } : {}),
		...(t.labels[LABEL_ORIGIN] ? { origin: t.labels[LABEL_ORIGIN].slice(0, 100) } : {}),
		...(o.extras ?? defaultExtras)(t),
		...(t.cols && t.rows ? { size: { cols: t.cols, rows: t.rows } } : {}),
	};
}

export function machinesOf(state: HerdrState, hostName: string): Machine[] {
	return [
		{ name: hostName, state: 'local' },
		...state.machines().map((m): Machine => {
			if (m.state === 'connected') return { name: m.name, state: 'connected' };
			const why = m.why ?? (m.state === 'needs_login' ? 'needs login' : m.state === 'connecting' ? 'connecting' : undefined);
			return { name: m.name, state: 'unreachable', ...(why ? { why } : {}) };
		}),
	];
}

const spacesOf = (state: HerdrState): Space[] => state.spaces().map((s) => ({ id: s.id, name: s.name, folder: s.folder, tabs: s.tabs.map((t) => ({ ...t })) }));

const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;

export function workspaceFeed(o: WorkspaceFeedOptions): WorkspaceFeed {
	const { state, clock } = o;
	const every = o.patchEveryMs ?? PATCH_EVERY_MS;
	const trim = o.trimBytes ?? WORKSPACE_TRIM_BYTES;
	const links = new Set<Send>();
	let rev = 0;
	/** What every joined link has, at `rev`. */
	let sentTerms = new Map<string, string>();
	let sentSpaces = '[]';
	let sentMachines = '';
	let timer: (() => void) | null = null;
	let lastFlush = -Infinity;

	const currentTerms = () => {
		const m = new Map<string, Term>();
		for (const t of state.terminals()) if (t.state === 'live' && !o.hidden?.(t)) m.set(t.address, termOf(o, t));
		return m;
	};

	function snapshotNow(): { terms: Term[]; spaces: Space[]; machines: Machine[] } {
		const terms = currentTerms();
		const spaces = spacesOf(state);
		const machines = machinesOf(state, o.hostName);
		sentTerms = new Map([...terms].map(([a, t]) => [a, JSON.stringify(t)]));
		sentSpaces = JSON.stringify(spaces);
		sentMachines = JSON.stringify(machines);
		return { terms: [...terms.values()], spaces, machines };
	}

	function whole(): HostBody {
		const { terms, spaces, machines } = { terms: [...currentTerms().values()], spaces: spacesOf(state), machines: machinesOf(state, o.hostName) };
		const body = { t: 'workspace' as const, rev, machines, spaces, terms };
		if (bytes(body) <= trim) return body;
		return { ...body, terms: terms.map(({ title: _title, where: _where, ...rest }) => rest) };
	}

	function broadcastWhole(): void {
		rev++;
		snapshotNow();
		const body = whole();
		for (const send of links) send(body);
	}

	function flush(): void {
		timer?.();
		timer = null;
		lastFlush = clock.now();
		const terms = currentTerms();
		const changed: Term[] = [];
		for (const [addr, t] of terms) {
			const json = JSON.stringify(t);
			if (sentTerms.get(addr) !== json) changed.push(t);
		}
		const removed = [...sentTerms.keys()].filter((a) => !terms.has(a));
		const spaces = spacesOf(state);
		const machines = machinesOf(state, o.hostName);
		const spacesJson = JSON.stringify(spaces);
		const machinesJson = JSON.stringify(machines);
		const spacesChanged = spacesJson !== sentSpaces;
		const machinesChanged = machinesJson !== sentMachines;
		if (!changed.length && !removed.length && !spacesChanged && !machinesChanged) return;
		rev++;
		sentTerms = new Map([...terms].map(([a, t]) => [a, JSON.stringify(t)]));
		sentSpaces = spacesJson;
		sentMachines = machinesJson;
		let body: HostBody = {
			t: 'workspace.patch', rev,
			...(changed.length ? { terms: changed } : {}),
			...(removed.length ? { removed } : {}),
			...(spacesChanged ? { spaces } : {}),
			...(machinesChanged ? { machines } : {}),
		};
		if (bytes(body) > trim) body = whole();
		for (const send of links) send(body);
	}

	function schedule(): void {
		if (timer) return;
		timer = clock.after(Math.max(0, lastFlush + every - clock.now()), () => {
			timer = null;
			flush();
		});
	}

	snapshotNow();
	const unwatch = state.watch((c) => {
		if (c.reset) {
			timer?.();
			timer = null;
			broadcastWhole();
		} else schedule();
	});

	return {
		join(send) {
			flush(); // the others get what is pending first, so the joiner starts at the same rev
			send(whole());
			links.add(send);
			return () => void links.delete(send);
		},
		touch() {
			schedule();
		},
		resend(send) {
			flush();
			send(whole());
		},
		close() {
			unwatch();
			timer?.();
			links.clear();
		},
	};
}
