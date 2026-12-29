// HerdrState: herdr as a client sees it (design 04, 1 and 7): hc's terminals kept live from one
// event subscription, herdr-app's spaces and tabs from its document, the machines, and the rules
// that read them (attention, seen, pinned, placement). Pure: callers feed it what hc said.
// Contracts: herdr-core schema/README.md (events, seq), herdr-app docs/labels.md (seen, pinned).

export const LABEL_SEEN = 'herdr.seen';
export const LABEL_PINNED = 'herdr.pinned';
/**
 * The hidden terminal where Claude Code dictates (the plugin's `LABEL_DICTATION`, design 12): no agent of the
 * user's, so the state does not hold it and no list, line or alert sees it.
 */
export const LABEL_DICTATION = 'gjetr.dictation';

/** A terminal the state leaves out: one that only serves another (dictation). */
export function isHelperTerminal(t: Pick<HerdrTerminal, 'labels'>): boolean {
	return t.labels[LABEL_DICTATION] !== undefined;
}
export const LABEL_SPACE = 'herdr.space';
export const LABEL_TAB = 'herdr.tab';
export const LABEL_WHERE = 'where';
export const HERDR_APP_DOC = 'herdr-app';

export type Attention = 'blocked' | 'done' | 'working' | 'idle';

export interface HerdrStatus {
	state: string;
	app?: string;
	kind?: string;
	msg?: string;
}

/** One subagent or background command an agent reports at work (hc's child records): Claude's agent id or task id. */
export interface HerdrJob {
	id: string;
	title: string;
}

/** The Terminal record fields this module reads. Unknown fields are dropped. */
export interface HerdrTerminal {
	/** `t7`, or `mac/t7` on a machine the core added. */
	address: string;
	name: string | null;
	argv: string[];
	/** Where it runs now: the foreground's folder, else where it started. */
	cwd: string;
	/** `live` or `finished`. */
	state: string;
	labels: Record<string, string>;
	status: HerdrStatus | null;
	/** What its agent has at work beside its own turn. While there is any, Claude's status stays `working`, also with its own turn over. */
	jobs: HerdrJob[];
	reported: boolean;
	turn: number;
	title: string;
	parent: string | null;
	statusMs: number | null;
	cols: number | null;
	rows: number | null;
	/** The terminal's own process (its shell). */
	pid: number | null;
	/** The foreground program's pid, when hc knows it: a session label's pid must match it (U2). */
	fgPid: number | null;
}

export interface HerdrTab {
	id: string;
	/** '' when the user gave none. */
	name: string;
	/** Every `content.terminal` in the tab's layout, depth-first. */
	terminals: string[];
}

export interface HerdrSpace {
	id: string;
	name: string;
	folder: string;
	tabs: HerdrTab[];
}

export interface HerdrMachine {
	name: string;
	/** hc: connecting, connected, needs_login or unreachable. */
	state: string;
	why?: string;
}

export interface HcEventLike {
	seq: number;
	type: string;
	terminal?: string;
	machine?: string;
	data: unknown;
}

export type HerdrInput =
	| { kind: 'snapshot'; seq: number; terminals: unknown[] }
	| { kind: 'missed'; seq: number; terminals: unknown[] }
	| { kind: 'event'; event: HcEventLike }
	/** The herdr-app document as `doc.get` returned it (`value`, null when unwritten). */
	| { kind: 'doc'; value: unknown }
	/** `terminal.list` machines. */
	| { kind: 'machines'; machines: unknown[] };

/** What one input changed. `reset`: everything may have (snapshot, missed). */
export interface HerdrChange {
	terms: string[];
	removed: string[];
	spaces: boolean;
	machines: boolean;
	reset: boolean;
}

/** Programs that are agents even before they report (hc `agent` names and launchers). */
const AGENTS = new Set(['claude', 'claude-code', 'codex', 'gemini', 'opencode', 'pi', 'cursor-agent', 'amp', 'copilot', 'droid', 'qwen', 'kiro-cli', 'crush']);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, d = '') => (typeof v === 'string' ? v : d);
const numOrNull = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function labelsOf(v: unknown): Record<string, string> {
	const out: Record<string, string> = {};
	if (isRecord(v)) for (const [k, x] of Object.entries(v)) if (typeof x === 'string') out[k] = x;
	return out;
}

export function parseStatus(v: unknown): HerdrStatus | null {
	if (!isRecord(v) || typeof v.state !== 'string') return null;
	const out: HerdrStatus = { state: v.state };
	if (typeof v.app === 'string' && v.app) out.app = v.app;
	if (typeof v.kind === 'string' && v.kind) out.kind = v.kind;
	if (typeof v.msg === 'string' && v.msg) out.msg = v.msg;
	return out;
}

/** The child records still at work, in the order they were reported. */
export function parseJobs(v: unknown): HerdrJob[] {
	if (!isRecord(v)) return [];
	return Object.entries(v).flatMap(([id, r]) => (id && isRecord(r) && (r.state === 'working' || r.state === 'blocked') ? [{ id, title: str(r.title) }] : []));
}

export function parseTerminal(v: unknown): HerdrTerminal | null {
	if (!isRecord(v) || typeof v.address !== 'string' || !v.address) return null;
	const fg = isRecord(v.foreground) ? v.foreground : null;
	return {
		address: v.address,
		name: typeof v.name === 'string' && v.name ? v.name : null,
		argv: Array.isArray(v.argv) ? v.argv.filter((a): a is string => typeof a === 'string') : [],
		cwd: str(fg?.cwd) || str(v.cwd),
		state: str(v.state, 'live'),
		labels: labelsOf(v.labels),
		status: parseStatus(v.status),
		jobs: parseJobs(v.records),
		reported: v.reported === true,
		turn: numOrNull(v.turn) ?? 0,
		title: str(v.title),
		parent: typeof v.parent === 'string' && v.parent ? v.parent : null,
		statusMs: numOrNull(v.status_ms),
		cols: numOrNull(v.cols),
		rows: numOrNull(v.rows),
		pid: numOrNull(v.pid),
		fgPid: numOrNull(fg?.pid),
	};
}

/** Every `content.terminal` in a layout node, depth-first, node before children (herdr-app `Node::walk`). */
function terminalsIn(node: unknown, into: string[], depth = 0): string[] {
	if (!isRecord(node) || depth > 64) return into;
	const t = isRecord(node.content) ? node.content.terminal : undefined;
	if (typeof t === 'string' && t) into.push(t);
	if (Array.isArray(node.children)) for (const c of node.children) terminalsIn(c, into, depth + 1);
	return into;
}

/** herdr-app's document → spaces and tabs, in order. Anything malformed is skipped. */
export function parseSpaces(doc: unknown): HerdrSpace[] {
	const spaces = isRecord(doc) ? doc.spaces : null;
	if (!Array.isArray(spaces)) return [];
	const out: HerdrSpace[] = [];
	for (const raw of spaces) {
		if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id) continue;
		const tabs: HerdrTab[] = [];
		if (Array.isArray(raw.tabs)) {
			for (const t of raw.tabs) {
				if (isRecord(t) && typeof t.id === 'string') tabs.push({ id: t.id, name: str(t.name).trim(), terminals: terminalsIn(t.root, []) });
			}
		}
		out.push({ id: raw.id, name: str(raw.name), folder: str(raw.folder), tabs });
	}
	return out;
}

export function parseMachines(v: unknown[]): HerdrMachine[] {
	const out: HerdrMachine[] = [];
	for (const m of v) {
		if (!isRecord(m) || typeof m.name !== 'string') continue;
		out.push({ name: m.name, state: str(m.state, 'unreachable'), ...(typeof m.why === 'string' && m.why ? { why: m.why } : {}) });
	}
	return out;
}

/** The `herdr.seen` turn, or null when the label is missing or not a number (missing is not 0). */
export function seenTurn(t: Pick<HerdrTerminal, 'labels'>): number | null {
	const v = t.labels[LABEL_SEEN];
	if (v === undefined || !/^\d+$/.test(v.trim())) return null;
	return Number(v.trim());
}

/**
 * How a terminal shows (labels.md): blocked or error → blocked; working → working; otherwise done
 * while turn > herdr.seen, else idle. Without the label, hc's own `done` stands. No status → idle.
 */
export function attentionOf(t: Pick<HerdrTerminal, 'status' | 'turn' | 'labels'>): Attention {
	const s = t.status?.state;
	if (s === undefined) return 'idle';
	if (s === 'blocked' || s === 'error') return 'blocked';
	if (s === 'working') return 'working';
	const seen = seenTurn(t);
	if (seen === null) return s === 'done' ? 'done' : 'idle';
	return t.turn > seen ? 'done' : 'idle';
}

export function pinnedOf(t: Pick<HerdrTerminal, 'labels'>): boolean {
	return !!t.labels[LABEL_PINNED];
}

/** hc's agent name: the reported app, else the program (hc `ls`: status.app ?? basename(argv[0])). */
export function agentOf(t: Pick<HerdrTerminal, 'status' | 'argv'>): string | undefined {
	if (t.status?.app) return t.status.app;
	const p = t.argv[0]?.split('/').at(-1);
	return p || undefined;
}

export function isAgentTerminal(t: Pick<HerdrTerminal, 'status' | 'argv' | 'reported'>): boolean {
	if (t.reported) return true;
	const a = agentOf(t);
	return a !== undefined && AGENTS.has(a);
}

/** `mac` for `mac/t7`; null for this machine's terminals. */
export function machineOf(address: string): string | null {
	const i = address.indexOf('/');
	return i > 0 ? address.slice(0, i) : null;
}

export class HerdrState {
	#terms = new Map<string, HerdrTerminal>();
	#seq = 0;
	#spaces: HerdrSpace[] = [];
	#placements = new Map<string, { spaceId: string; tabId: string }>();
	#machines: HerdrMachine[] = [];
	#watchers = new Set<(c: HerdrChange) => void>();

	/** Applies one input and tells watchers what changed (nothing: no call). */
	apply(input: HerdrInput): HerdrChange {
		const c = this.#apply(input);
		if (c.reset || c.spaces || c.machines || c.terms.length || c.removed.length) for (const w of [...this.#watchers]) w(c);
		return c;
	}

	watch(fn: (c: HerdrChange) => void): () => void {
		this.#watchers.add(fn);
		return () => void this.#watchers.delete(fn);
	}

	terminals(): HerdrTerminal[] {
		return [...this.#terms.values()];
	}

	terminal(address: string): HerdrTerminal | undefined {
		return this.#terms.get(address);
	}

	spaces(): HerdrSpace[] {
		return this.#spaces;
	}

	machines(): HerdrMachine[] {
		return this.#machines;
	}

	/**
	 * Where herdr-app shows a terminal: its tab in the layout; else the space its `herdr.space`
	 * label names (and the `herdr.tab` it names there), when the document has that space.
	 */
	placement(address: string): { spaceId?: string; tabId?: string } {
		const p = this.#placements.get(address);
		if (p) return p;
		const t = this.#terms.get(address);
		const spaceId = t?.labels[LABEL_SPACE];
		const space = spaceId ? this.#spaces.find((s) => s.id === spaceId) : undefined;
		if (!space) return {};
		const tabId = t?.labels[LABEL_TAB];
		return tabId && space.tabs.some((x) => x.id === tabId) ? { spaceId: space.id, tabId } : { spaceId: space.id };
	}

	attention(t: HerdrTerminal): Attention {
		return attentionOf(t);
	}

	pinned(t: HerdrTerminal): boolean {
		return pinnedOf(t);
	}

	#reset(seq: number, terminals: unknown[]): HerdrChange {
		const before = new Set(this.#terms.keys());
		this.#terms.clear();
		for (const raw of terminals) {
			const t = parseTerminal(raw);
			if (t && !isHelperTerminal(t)) this.#terms.set(t.address, t);
		}
		this.#seq = seq;
		return { terms: [...this.#terms.keys()], removed: [...before].filter((a) => !this.#terms.has(a)), spaces: false, machines: false, reset: true };
	}

	#apply(input: HerdrInput): HerdrChange {
		const none: HerdrChange = { terms: [], removed: [], spaces: false, machines: false, reset: false };
		switch (input.kind) {
			case 'snapshot':
			case 'missed':
				return this.#reset(input.seq, input.terminals);
			case 'doc': {
				this.#spaces = parseSpaces(input.value);
				this.#placements.clear();
				for (const s of this.#spaces) {
					for (const tab of s.tabs) for (const a of tab.terminals) if (!this.#placements.has(a)) this.#placements.set(a, { spaceId: s.id, tabId: tab.id });
				}
				return { ...none, spaces: true };
			}
			case 'machines':
				this.#machines = parseMachines(input.machines);
				return { ...none, machines: true };
			case 'event':
				return this.#event(input.event) ?? none;
		}
	}

	#event(ev: HcEventLike): HerdrChange | null {
		// Already in the snapshot (README: drop events whose seq is not above it).
		if (ev.seq > 0 && ev.seq <= this.#seq) return null;
		if (ev.seq > this.#seq) this.#seq = ev.seq;
		const addr = ev.terminal;
		if (!addr) return null;
		const d = isRecord(ev.data) ? ev.data : {};
		const changed = (t: HerdrTerminal): HerdrChange | null => {
			if (isHelperTerminal(t)) return this.#terms.delete(addr) ? { terms: [], removed: [addr], spaces: false, machines: false, reset: false } : null;
			this.#terms.set(addr, t);
			return { terms: [addr], removed: [], spaces: false, machines: false, reset: false };
		};
		if (ev.type === 'created' || ev.type === 'restarted') {
			const t = parseTerminal(ev.data);
			return t ? changed(t) : null;
		}
		if (ev.type === 'removed') return this.#terms.delete(addr) ? { terms: [], removed: [addr], spaces: false, machines: false, reset: false } : null;
		const cur = this.#terms.get(addr);
		if (!cur) {
			// A labels event with `record`: it newly matches the filter.
			const t = ev.type === 'labels' ? parseTerminal(d.record) : null;
			return t ? changed(t) : null;
		}
		switch (ev.type) {
			case 'status':
				return changed({
					...cur,
					...('status' in d ? { status: parseStatus(d.status) } : {}),
					...('records' in d ? { jobs: parseJobs(d.records) } : {}),
					...('reported' in d ? { reported: d.reported === true } : {}),
					statusMs: numOrNull(d.status_ms) ?? cur.statusMs,
				});
			case 'turn':
				return typeof d.turn === 'number' ? changed({ ...cur, turn: d.turn }) : null;
			case 'title':
				return changed({ ...cur, title: str(d.title) });
			case 'labels':
				return changed({ ...cur, labels: labelsOf(d.labels) });
			case 'size':
				return changed({ ...cur, cols: numOrNull(d.cols), rows: numOrNull(d.rows) });
			case 'finished':
				return changed({ ...cur, state: 'finished', status: null, jobs: [] });
			case 'foreground': {
				const cwd = isRecord(ev.data) ? str(ev.data.cwd) : '';
				const fgPid = isRecord(ev.data) && 'pid' in ev.data ? numOrNull(ev.data.pid) : cur.fgPid;
				if ((!cwd || cwd === cur.cwd) && fgPid === cur.fgPid) return null;
				return changed({ ...cur, ...(cwd ? { cwd } : {}), fgPid });
			}
			default:
				// lost, keep and newer types: nothing shown changes.
				return null;
		}
	}
}
