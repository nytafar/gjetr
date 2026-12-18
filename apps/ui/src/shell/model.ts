// What the two panels draw, without the drawing: the lists' data (from the app's `world`, or the gallery's
// fixture) and how the agents panel arranges it. The rules are the gallery's (design round 2): four
// ready-made arrangements, most urgent first, pinned first within a group, a worker right under its parent
// when both are in the group, and "No space" last.
import type { RowState, UsageView, WorldEntry, WorldMachine, WorldMessage } from './bridge.ts';

export interface ListTab {
	id: string;
	name: string;
	/** Addresses in layout order, when known (the host's); the gallery's fixture has none. */
	terminals?: string[];
}

export interface ListSpace {
	id: string;
	/** Never empty: the space's name, else its folder's last part. */
	name: string;
	folder: string;
	/** The machines with a terminal in it; an empty space sits under the host's own machine. */
	machines: string[];
	tabs: ListTab[];
}

export interface ListEntry extends Omit<WorldEntry, 'at'> {
	/** Minutes since the state changed; null when unknown. */
	min: number | null;
	cos?: boolean;
}

export interface ListData {
	machines: WorldMachine[];
	spaces: ListSpace[];
	agents: ListEntry[];
	shells: ListEntry[];
	cos: ListEntry[];
	/** The row in the middle now. */
	current: string | null;
	/** The host's name and the link to it (the app's; the gallery has neither). */
	host?: string;
	link?: WorldMessage['link'];
	/** Usage (design 10), as the app's usage shelf draws it; absent when the app sent none. */
	usage?: UsageView;
}

const base = (folder: string) => folder.replace(/\/+$/, '').split('/').pop() ?? '';

/** The lists' data from the app's `world`. */
export function fromWorld(w: WorldMessage): ListData {
	const entry = (e: WorldEntry): ListEntry => {
		const { at, ...rest } = e;
		return { ...rest, where: rest.where ?? rest.cwd, min: at === undefined ? null : Math.max(0, Math.floor((w.now - at) / 60_000)) };
	};
	const terms = [...w.agents, ...w.shells];
	const home = w.machines.find((m) => m.state === 'local')?.name ?? w.machines[0]?.name ?? w.host ?? '';
	const spaces = w.spaces.map((s) => {
		const machines = [...new Set(terms.filter((x) => x.space === s.id).map((x) => x.machine))];
		return {
			id: s.id,
			name: s.name || base(s.folder) || s.id,
			folder: s.folder,
			machines: machines.length ? machines : [home],
			tabs: s.tabs.map((t) => ({ id: t.id, name: t.name, terminals: t.terminals })),
		};
	});
	// A host without the workspace sends lines only: their machines stand in, so the chips still work.
	const machines: WorldMachine[] = w.machines.length
		? w.machines
		: [...new Set([...w.agents, ...w.cos].map((x) => x.machine).filter(Boolean))].map((name) => ({ name, state: name === w.host ? 'local' : 'connected' }));
	const agents = w.agents.map(entry);
	return {
		machines,
		spaces,
		agents,
		shells: w.shells.map(entry),
		cos: w.cos.map((e) => withTerminal({ ...entry(e), cos: true }, agents)),
		current: w.current,
		host: w.host,
		link: w.link,
		usage: w.usage,
	};
}

/**
 * A Chief of Staff's spot with what its terminal shows: the host puts the fused CoS's TUI on the CoS line
 * (`lineId`), so a turn typed there or an approval it waits on shows on the one CoS row. The line's own state
 * stays when it is the more urgent.
 */
function withTerminal(c: ListEntry, agents: ListEntry[]): ListEntry {
	const t = agents.find((x) => x.lineId !== undefined && x.lineId === c.lineId);
	if (!t || RANK[t.state] >= RANK[c.state]) return c;
	const { kind: _kind, msg: _msg, ...rest } = c;
	return { ...rest, state: t.state, min: t.min, ...(t.kind !== undefined ? { kind: t.kind } : {}), ...(t.msg !== undefined ? { msg: t.msg } : {}) };
}

/**
 * The agents panel's rows: the agents but a terminal on a Chief of Staff's line, which that line's spot at the
 * head stands for. The workspace panel still lists it in its tab, and the app still opens it by address.
 */
export function agentRows(d: Pick<ListData, 'agents' | 'cos'>): ListEntry[] {
	const cosLines = new Set(d.cos.map((c) => c.lineId).filter((id): id is string => id !== undefined));
	return cosLines.size ? d.agents.filter((x) => x.lineId === undefined || !cosLines.has(x.lineId)) : d.agents;
}

/** The agents whose name, place, machine or space has every word of [text], the most urgent first (the panel's search). */
export function findAgents(d: ListData, text: string): ListEntry[] {
	const words = text.toLowerCase().split(/\s+/).filter(Boolean);
	const space = new Map(d.spaces.map((s) => [s.id, s.name]));
	const hay = (x: ListEntry) => [x.name, x.machine, x.where, x.cwd, x.agent, x.space && space.get(x.space)].filter(Boolean).join(' ').toLowerCase();
	const named = (x: ListEntry) => Number(!words.every((w) => x.name.toLowerCase().includes(w)));
	// The rows the panel lists: a TUI on a CoS line is that line's spot, not a row of its own (agentRows).
	return agentRows(d)
		.filter((x) => words.every((w) => hay(x).includes(w)))
		.sort(SORTERS.attention)
		.sort((x, y) => named(x) - named(y));
}

/** The key [by] places from [current] in [keys]: stops at the ends, or goes round; null when there is nowhere to go. */
export function stepFrom(keys: string[], current: string | null, by: 1 | -1, round = false): string | null {
	const at = current === null ? -1 : keys.indexOf(current);
	const to = at < 0 ? (by > 0 ? 0 : keys.length - 1) : round ? (at + by + keys.length) % keys.length : at + by;
	const key = keys[to];
	return key === undefined || key === current ? null : key;
}

const RANK: Record<RowState, number> = { blocked: 0, error: 1, done: 2, working: 3, idle: 4 };
export const rank = (x: ListEntry): number => (x.offline ? 5 : RANK[x.state]);
const cmp = (a: number, b: number) => (a === b ? 0 : a < b ? -1 : 1);
const age = (x: ListEntry) => x.min ?? Number.POSITIVE_INFINITY;
export const SORTERS = {
	attention: (x: ListEntry, y: ListEntry) => cmp(rank(x), rank(y)) || cmp(age(x), age(y)),
	recent: (x: ListEntry, y: ListEntry) => cmp(age(x), age(y)),
};
export type Sort = keyof typeof SORTERS;
export type Grouping = 'state' | 'space' | 'machine' | 'none';

/** The arrangements. The panel remembers the last one picked. */
export const PRESETS: Record<string, { label: string; group: Grouping; sort: Sort }> = {
	needs: { label: 'Needs me', group: 'state', sort: 'attention' },
	space: { label: 'Space', group: 'space', sort: 'attention' },
	machine: { label: 'Machine', group: 'machine', sort: 'attention' },
	recent: { label: 'Recent', group: 'none', sort: 'recent' },
};

/** The arrangement that applies: by machine only under All machines with more than one; else Needs me. */
export function presetFor(wanted: string, multi: boolean): string {
	return PRESETS[wanted] && !(wanted === 'machine' && !multi) ? wanted : 'needs';
}

export const STATE_GROUPS: [string, string, string][] = [
	['wait', 'Needs you', 'blocked'],
	['done', 'Done', 'done'],
	['work', 'Working', 'working'],
	['idle', 'Idle', ''],
	['off', 'Unreachable', ''],
];
export const stateKey = (x: ListEntry): string =>
	x.offline ? 'off' : x.state === 'blocked' || x.state === 'error' ? 'wait' : x.state === 'done' ? 'done' : x.state === 'working' ? 'work' : 'idle';
export const NO_SPACE = 'No space';

export const machineNote = (m: WorldMachine | undefined): string =>
	!m ? '' : m.state === 'local' ? 'this machine' : m.state === 'unreachable' ? `unreachable · ${m.why ?? ''}` : 'connected';

export interface Group {
	key: string;
	/** null: the one group of an ungrouped list, which has no head. */
	title: string | null;
	sub?: string;
	state?: string;
	items: ListEntry[];
}

/** Groups of agents under one grouping, most urgent group first, "No space" last. */
export function groupsOf(list: ListEntry[], group: Grouping, data: ListData): Group[] {
	if (group === 'none') return [{ key: 'all', title: null, items: list }];
	if (group === 'state') {
		return STATE_GROUPS.map(([key, title, state]) => ({ key, title, state, items: list.filter((x) => stateKey(x) === key) })).filter((g) => g.items.length);
	}
	const keyOf = group === 'space' ? (x: ListEntry) => x.space ?? NO_SPACE : (x: ListEntry) => x.machine;
	const map = new Map<string, ListEntry[]>();
	for (const x of list) {
		const key = keyOf(x);
		if (!map.has(key)) map.set(key, []);
		map.get(key)!.push(x);
	}
	const groups = [...map].map(([key, items]) => {
		const space = data.spaces.find((s) => s.id === key);
		const machine = data.machines.find((m) => m.name === key);
		const sub = group === 'space' ? (space ? space.folder : '') : machineNote(machine);
		const title = group === 'space' && space ? space.name : key;
		return { key, title, sub, items, urgency: Math.min(...items.map(rank)), last: key === NO_SPACE };
	});
	return groups
		.sort((x, y) => Number(x.last) - Number(y.last) || x.urgency - y.urgency || x.title.localeCompare(y.title, 'en'))
		.map(({ key, title, sub, items }) => ({ key, title, sub, items }));
}

export interface PlacedRow {
	entry: ListEntry;
	/** Drawn under its parent. */
	child: boolean;
	/** The parent is elsewhere in the list: name it. */
	parentName?: string;
}

/** A group's rows: sorted, pinned first, and a worker right under its parent when both are here. */
export function orderRows(items: ListEntry[], sort: Sort, all: ListEntry[]): PlacedRow[] {
	const sorted = [...items].sort(SORTERS[sort]).sort((x, y) => Number(Boolean(y.pinned)) - Number(Boolean(x.pinned)));
	const parentOf = (x: ListEntry) => (x.parent ? all.find((p) => p.addr === x.parent) : undefined);
	const here = new Set(sorted);
	const out: PlacedRow[] = [];
	const placed = new Set<ListEntry>();
	const place = (x: ListEntry, child: boolean) => {
		if (placed.has(x)) return;
		placed.add(x);
		const parent = parentOf(x);
		out.push({ entry: x, child, parentName: parent && !child ? parent.name : undefined });
		for (const c of sorted) if (parentOf(c) === x) place(c, true);
	};
	for (const x of sorted) {
		const parent = parentOf(x);
		if (!(parent && here.has(parent))) place(x, false);
	}
	return out;
}
