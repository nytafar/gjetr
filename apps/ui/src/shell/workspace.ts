// The shell pages' own copy of the host's workspace (protocol 3, design 11 section 4): the app hands each
// subscription message on unopened (`sub`), and the page keeps the snapshot and applies the patches in order.
// A patch that does not follow (another epoch, a rev that skips) asks the app to start over (`resync`).
//
// The lists are drawn from the app's `world` (link, host, the Chief of Staff, the host's lines, usage) with the
// workspace's machines, spaces, agents and shells put in: what Kotlin's ShellCodec built from its own copy
// before protocol 3, rule for rule (fixtures/bridge/shell/app.world.json is both).
import type { WorldEntry, WorldMessage } from './bridge.ts';

type Machine = { name: string; state: 'local' | 'connected' | 'unreachable'; why?: string };
type Tab = { id: string; name: string; terminals: string[] };
type Space = { id: string; name: string; folder: string; tabs: Tab[] };
export interface Term {
	addr: string;
	machine: string;
	name?: string;
	title?: string;
	agent?: string;
	isAgent: boolean;
	cwd: string;
	where?: string;
	parent?: string;
	spaceId?: string;
	tabId?: string;
	status?: { state: string; kind?: string; msg?: string };
	attention: 'blocked' | 'done' | 'working' | 'idle';
	pinned: boolean;
	statusAt?: string;
	lineId?: string;
	request?: { id: string; kind: string; summary: string; decidable: boolean };
	account?: string;
}

export interface WorkspaceView {
	machines: Machine[];
	spaces: Space[];
	terms: Term[];
}

/** A subscription message as the app hands it on: the header's fields, and the body as the host sent it. */
export interface SubHead {
	t: 'sub.snap' | 'sub.patch' | 'sub.end';
	epoch?: string;
	rev?: number;
	code?: string;
}

interface Patch {
	terms?: Term[];
	removed?: string[];
	spaces?: Space[];
	machines?: Machine[];
}

export class WorkspaceCopy {
	view: WorkspaceView | null = null;
	private epoch: string | undefined;
	private rev = -1;
	/** Patches are dropped from a gap until the next snapshot. */
	private waiting = false;

	/** Applies one message; the answer says whether the page must ask for the workspace again. */
	apply(m: SubHead, body: unknown): 'ok' | 'resync' {
		if (m.t === 'sub.end') {
			this.view = null;
			this.waiting = false;
			return 'ok';
		}
		if (m.t === 'sub.snap') {
			const b = body as Partial<WorkspaceView> | null;
			if (!b || !Array.isArray(b.terms) || !Array.isArray(b.machines) || !Array.isArray(b.spaces)) return 'resync';
			this.view = { machines: b.machines, spaces: b.spaces, terms: b.terms };
			this.epoch = m.epoch;
			this.rev = m.rev ?? 0;
			this.waiting = false;
			return 'ok';
		}
		if (this.waiting) return 'ok';
		if (!this.view || m.epoch !== this.epoch || m.rev !== this.rev + 1) {
			this.waiting = true;
			return 'resync';
		}
		this.view = patched(this.view, (body ?? {}) as Patch);
		this.rev = m.rev;
		return 'ok';
	}
}

export function patched(view: WorkspaceView, p: Patch): WorkspaceView {
	let terms = view.terms;
	if (p.terms?.length) {
		const by = new Map(p.terms.map((t) => [t.addr, t]));
		const known = new Set(terms.map((t) => t.addr));
		terms = [...terms.map((t) => by.get(t.addr) ?? t), ...p.terms.filter((t) => !known.has(t.addr))];
	}
	if (p.removed?.length) {
		const gone = new Set(p.removed);
		terms = terms.filter((t) => !gone.has(t.addr));
	}
	return { machines: p.machines ?? view.machines, spaces: p.spaces ?? view.spaces, terms };
}

const notBlank = (s: string | undefined): string | undefined => (s !== undefined && s.trim() !== '' ? s : undefined);

/** What to call a terminal: its name, else its title, else the folder's last part, else the address. */
export function displayName(t: Term): string {
	const folder = t.cwd.replace(/\/+$/, '');
	return notBlank(t.name) ?? notBlank(t.title) ?? notBlank(folder.slice(folder.lastIndexOf('/') + 1)) ?? t.addr;
}

/** One terminal as a row of the lists. */
export function termEntry(t: Term, offline: boolean): WorldEntry {
	const e: WorldEntry = {
		key: 'term:' + t.addr,
		addr: t.addr,
		machine: t.machine,
		name: displayName(t),
		state: t.status?.state === 'error' ? 'error' : t.attention,
		pinned: t.pinned,
		cwd: t.cwd,
	};
	if (t.lineId !== undefined) e.lineId = t.lineId;
	if (t.agent !== undefined) e.agent = t.agent;
	if (t.spaceId !== undefined) e.space = t.spaceId;
	if (t.tabId !== undefined) e.tab = t.tabId;
	const kind = notBlank(t.request?.kind ?? t.status?.kind);
	if (kind !== undefined) e.kind = kind;
	const msg = notBlank(t.request ? t.request.summary : t.status?.msg);
	if (msg !== undefined) e.msg = msg;
	const at = t.statusAt === undefined ? NaN : Date.parse(t.statusAt);
	if (!Number.isNaN(at)) e.at = at;
	if (t.parent !== undefined) e.parent = t.parent;
	if (offline) e.offline = true;
	const where = notBlank(t.where);
	if (where !== undefined) e.where = where;
	if (t.account !== undefined) e.account = t.account;
	return e;
}

/** The app's world with the workspace's lists in it; the app's own (lines for agents) while there is none. */
export function worldWith(base: WorldMessage, ws: WorkspaceView | null): WorldMessage {
	if (!ws) return base;
	const unreachable = new Set(ws.machines.filter((m) => m.state === 'unreachable').map((m) => m.name));
	return {
		...base,
		machines: ws.machines.map((m) => (m.why === undefined ? { name: m.name, state: m.state } : { name: m.name, state: m.state, why: m.why })),
		spaces: ws.spaces.map((s) => ({ id: s.id, name: s.name, folder: s.folder, tabs: s.tabs.map((t) => ({ id: t.id, name: t.name, terminals: [...t.terminals] })) })),
		agents: ws.terms.filter((t) => t.isAgent).map((t) => termEntry(t, unreachable.has(t.machine))),
		shells: ws.terms.filter((t) => !t.isAgent).map((t) => termEntry(t, unreachable.has(t.machine))),
	};
}
