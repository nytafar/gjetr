// Turn-by-turn diff of two lists of v1 turns, as rule signatures: a signature names the field and, for
// enums and booleans, the two values; never the content of a string. `example` keeps values for fixtures.
import type { Item, ToolCall, Turn } from '@repo/packages/conversation/src/model.ts';

export interface Difference {
	sig: string;
	turn: number;
	a?: unknown;
	b?: unknown;
}

const ENUM_FIELDS = new Set(['status', 'op', 'outcome', 'tone', 'dismissed', 'phase', 'trigger', 'state', 'kind', 'live', 'running', 'spoken']);

/** How two strings differ, without saying what they say. */
export function strClass(a: string, b: string): string {
	if (a === b) return 'same';
	const n = (s: string) => s.replace(/\s+/g, ' ').trim();
	if (n(a) === n(b)) return 'whitespace';
	if (b.startsWith(a) || n(b).startsWith(n(a))) return 'plugin longer';
	if (a.startsWith(b) || n(a).startsWith(n(b))) return 'gjetr-live longer';
	if (b.includes(a)) return 'plugin contains gjetr-live';
	if (a.includes(b)) return 'gjetr-live contains plugin';
	return 'differs';
}

function valueClass(field: string, a: unknown, b: unknown): string {
	if (a === undefined) return `absent→present${ENUM_FIELDS.has(field) ? ` (${String(b)})` : ''}`;
	if (b === undefined) return `present→absent${ENUM_FIELDS.has(field) ? ` (${String(a)})` : ''}`;
	if (a === null || b === null) return `${a === null ? 'null' : typeof a}→${b === null ? 'null' : typeof b}`;
	if (ENUM_FIELDS.has(field) || typeof a === 'boolean' || typeof a === 'number' && field === 'images') return `${String(a)}→${String(b)}`;
	if (typeof a === 'string' && typeof b === 'string') return strClass(a, b);
	if (typeof a === 'number' && typeof b === 'number') return 'number differs';
	return 'differs';
}

function cmpFields(out: Difference[], turn: number, prefix: string, a: Record<string, unknown>, b: Record<string, unknown>, skip: readonly string[] = []): void {
	const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
	for (const k of keys) {
		if (skip.includes(k)) continue;
		const x = a[k];
		const y = b[k];
		if (JSON.stringify(x) === JSON.stringify(y)) continue;
		if (x && y && typeof x === 'object' && typeof y === 'object' && !Array.isArray(x) && !Array.isArray(y)) {
			cmpFields(out, turn, `${prefix}.${k}`, x as Record<string, unknown>, y as Record<string, unknown>);
			continue;
		}
		if (Array.isArray(x) && Array.isArray(y)) {
			out.push({ sig: `${prefix}.${k}: ${x.length === y.length ? 'same length, differs' : `length ${x.length < y.length ? 'plugin more' : 'gjetr-live more'}`}`, turn, a: x, b: y });
			continue;
		}
		out.push({ sig: `${prefix}.${k}: ${valueClass(k, x, y)}`, turn, a: x, b: y });
	}
}

/** Longest common subsequence of two id lists, as index pairs. */
function lcs(a: readonly string[], b: readonly string[]): Array<[number, number]> {
	const n = a.length;
	const m = b.length;
	if (n * m > 4e7) {
		// Too big for the table: pair equal ids greedily in order.
		const pos = new Map(b.map((id, j) => [id, j] as const));
		const out: Array<[number, number]> = [];
		let last = -1;
		a.forEach((id, i) => {
			const j = pos.get(id);
			if (j !== undefined && j > last) {
				out.push([i, j]);
				last = j;
			}
		});
		return out;
	}
	const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
	for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
	const out: Array<[number, number]> = [];
	let i = 0;
	let j = 0;
	while (i < n && j < m) {
		if (a[i] === b[j]) {
			out.push([i, j]);
			i++;
			j++;
		} else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
		else j++;
	}
	return out;
}

function itemShape(i: Item): string {
	if (i.t === 'notice') return `notice/${i.tone}`;
	if (i.t === 'compaction') return `compaction/${i.md === null ? 'no summary' : 'summary'}`;
	if (i.t === 'thinking') return `thinking/${i.md === null ? 'empty' : 'text'}`;
	return i.t;
}

function callsOf(t: Turn): Map<string, { call: ToolCall; group: string }> {
	const m = new Map<string, { call: ToolCall; group: string }>();
	for (const i of t.items) if (i.t === 'tools') for (const c of i.calls) m.set(c.id, { call: c, group: i.key });
	return m;
}

function diffTurn(out: Difference[], n: number, a: Turn, b: Turn): void {
	// Head fields.
	if ((a.prompt === null) !== (b.prompt === null)) out.push({ sig: `turn.prompt: ${a.prompt === null ? 'null→set' : 'set→null'}`, turn: n, a: a.prompt, b: b.prompt });
	else if (a.prompt && b.prompt) cmpFields(out, n, 'turn.prompt', a.prompt, b.prompt);
	cmpFields(out, n, 'turn', a as unknown as Record<string, unknown>, b as unknown as Record<string, unknown>, ['id', 'n', 'prompt', 'items']);
	// Items other than tool groups: by key, then by type and order.
	const ai = a.items.filter((i) => i.t !== 'tools');
	const bi = b.items.filter((i) => i.t !== 'tools');
	const bByKey = new Map(bi.map((i) => [i.key, i] as const));
	const pairs: Array<[Item, Item]> = [];
	const restA: Item[] = [];
	const used = new Set<Item>();
	for (const x of ai) {
		const y = bByKey.get(x.key);
		if (y && y.t === x.t) {
			pairs.push([x, y]);
			used.add(y);
		} else restA.push(x);
	}
	const restB = bi.filter((y) => !used.has(y));
	const body = (i: Item) => JSON.stringify({ ...i, key: undefined });
	const rec = (i: Item) => i as unknown as Record<string, unknown>;
	const main = (i: Item) => JSON.stringify(rec(i).text ?? rec(i).md ?? rec(i).command ?? rec(i).path ?? null);
	// Three passes: same content, same main text, then same type in order.
	let left = restA;
	for (const same of [(x: Item, y: Item) => body(x) === body(y), (x: Item, y: Item) => main(x) === main(y), () => true]) {
		const next: Item[] = [];
		for (const x of left) {
			const k = restB.findIndex((y) => y.t === x.t && same(x, y));
			if (k < 0) {
				next.push(x);
				continue;
			}
			const y = restB.splice(k, 1)[0]!;
			pairs.push([x, y]);
			out.push({ sig: `item.${x.t}: key differs (matched by ${same.length ? 'content' : 'order'})`, turn: n });
		}
		left = next;
	}
	for (const x of left) out.push({ sig: `item only in gjetr-live: ${itemShape(x)}`, turn: n, a: x });
	for (const y of restB) out.push({ sig: `item only in plugin: ${itemShape(y)}`, turn: n, b: y });
	for (const [x, y] of pairs) cmpFields(out, n, `item.${x.t}`, x as unknown as Record<string, unknown>, y as unknown as Record<string, unknown>, ['key', 't']);
	// Calls, wherever they are grouped.
	const ac = callsOf(a);
	const bc = callsOf(b);
	for (const [id, x] of ac) {
		const y = bc.get(id);
		if (!y) {
			out.push({ sig: `call only in gjetr-live (gjetr-live item: ${x.call.kind})`, turn: n, a: x.call });
			continue;
		}
		cmpFields(out, n, `call[${x.call.kind}]`, x.call as unknown as Record<string, unknown>, y.call as unknown as Record<string, unknown>, ['id']);
	}
	for (const [id, y] of bc) if (!ac.has(id)) out.push({ sig: `call only in plugin (as ${y.call.kind}, name ${/^mcp__/.test(y.call.name) ? 'mcp__*' : y.call.name})`, turn: n, b: y.call });
	// Groups: membership, then the group's own fields.
	const ag = a.items.filter((i): i is Extract<Item, { t: 'tools' }> => i.t === 'tools');
	const bg = new Map(b.items.filter((i): i is Extract<Item, { t: 'tools' }> => i.t === 'tools').map((g) => [g.key, g] as const));
	for (const g of ag) {
		const h = bg.get(g.key);
		const ids = g.calls.map((c) => c.id).join(',');
		if (!h || h.calls.map((c) => c.id).join(',') !== ids) {
			if ([...g.calls].some((c) => bc.has(c.id))) out.push({ sig: 'tools: grouping differs', turn: n });
			continue;
		}
		cmpFields(out, n, 'tools', g as unknown as Record<string, unknown>, h as unknown as Record<string, unknown>, ['key', 't', 'calls']);
	}
	// Order of what both have.
	const keyOf = (i: Item) => (i.t === 'tools' ? i.calls.map((c) => c.id) : [`${i.t}:${i.key}`]);
	const both = (t: Turn, other: Set<string>) => t.items.flatMap(keyOf).filter((k) => other.has(k));
	const aKeys = new Set(a.items.flatMap(keyOf));
	const bKeys = new Set(b.items.flatMap(keyOf));
	const ao = both(a, bKeys);
	const bo = both(b, aKeys);
	if (ao.join('|') !== bo.join('|')) out.push({ sig: 'items: order differs', turn: n });
}

export interface TurnAlign {
	diffs: Difference[];
	matched: number;
}

/** Aligns turns by id (then by position inside a gap) and diffs each pair. */
export function diffTurns(a: readonly Turn[], b: readonly Turn[]): TurnAlign {
	const out: Difference[] = [];
	const pairs = lcs(a.map((t) => t.id), b.map((t) => t.id));
	let i = 0;
	let j = 0;
	const gap = (ie: number, je: number) => {
		while (i < ie && j < je) {
			out.push({ sig: `turn.id differs (prompt ${a[i]!.prompt ? 'set' : 'null'}/${b[j]!.prompt ? 'set' : 'null'})`, turn: i + 1, a: a[i]!.id, b: b[j]!.id });
			diffTurn(out, i + 1, a[i]!, b[j]!);
			i++;
			j++;
		}
		for (; i < ie; i++) out.push({ sig: `turn only in gjetr-live (prompt ${a[i]!.prompt ? 'set' : 'null'})`, turn: i + 1, a: a[i]!.id });
		for (; j < je; j++) out.push({ sig: `turn only in plugin (prompt ${b[j]!.prompt ? 'set' : 'null'})`, turn: j + 1, b: b[j]!.id });
	};
	for (const [x, y] of pairs) {
		gap(x, y);
		diffTurn(out, x + 1, a[x]!, b[y]!);
		i = x + 1;
		j = y + 1;
	}
	gap(a.length, b.length);
	return { diffs: out, matched: pairs.length };
}
