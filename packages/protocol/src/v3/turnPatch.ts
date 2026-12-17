// A session's turns as patches (design 11, section 4.2): a changed turn goes whole, or as its changed head
// fields, the entries set by key, the keys dropped and the new order. Pure; the host diffs, the pages apply.
import type { Entry3, Turn3, TurnPatch3 } from './session.ts';

type Head = Omit<Turn3, 'entries'>;

const json = (v: unknown): string => JSON.stringify(v) ?? 'undefined';

/** The patch from `prev` to `next`; null when they are the same. Whole when that is no bigger, or a head field went. */
export function diffTurn3(prev: Turn3 | undefined, next: Turn3): TurnPatch3 | null {
	if (!prev || prev.id !== next.id) return { full: next };
	const { entries: _p, ...ph } = prev;
	const { entries: _n, ...nh } = next;
	const head: Partial<Head> = {};
	for (const k of Object.keys(ph) as Array<keyof Head>) if (!(k in nh)) return { full: next };
	for (const k of Object.keys(nh) as Array<keyof Head>) {
		if (k === 'id') continue;
		if (json(ph[k]) !== json(nh[k])) (head as Record<string, unknown>)[k] = nh[k];
	}
	const before = new Map(prev.entries.map((e) => [e.key, json(e)] as const));
	const set: Entry3[] = [];
	for (const e of next.entries) if (before.get(e.key) !== json(e)) set.push(e);
	const keys = new Set(next.entries.map((e) => e.key));
	const drop = prev.entries.filter((e) => !keys.has(e.key)).map((e) => e.key);
	// The order applying gives without `order`: the old order of the keys kept, then the new ones as they come.
	const kept = prev.entries.map((e) => e.key).filter((k) => keys.has(k));
	const added = next.entries.map((e) => e.key).filter((k) => !before.has(k));
	const implied = [...kept, ...added];
	const order = next.entries.map((e) => e.key);
	const reordered = implied.some((k, i) => k !== order[i]);
	if (!Object.keys(head).length && !set.length && !drop.length && !reordered) return null;
	const patch: TurnPatch3 = {
		id: next.id,
		...(Object.keys(head).length ? { head } : {}),
		...(set.length ? { set } : {}),
		...(drop.length ? { drop } : {}),
		...(reordered ? { order } : {}),
	};
	return json(patch).length < json(next).length ? patch : { full: next };
}

/** `p` applied to `prev` (undefined: a turn new to the reader, which only a whole patch can bring). */
export function applyTurnPatch3(prev: Turn3 | undefined, p: TurnPatch3): Turn3 | null {
	if ('full' in p) return p.full;
	if (!prev || prev.id !== p.id) return null;
	const byKey = new Map(prev.entries.map((e) => [e.key, e] as const));
	for (const k of p.drop ?? []) byKey.delete(k);
	const added: string[] = [];
	for (const e of p.set ?? []) {
		if (!byKey.has(e.key)) added.push(e.key);
		byKey.set(e.key, e);
	}
	const order = p.order ?? [...prev.entries.map((e) => e.key).filter((k) => byKey.has(k) && !added.includes(k)), ...added];
	const entries = order.map((k) => byKey.get(k)).filter((e): e is Entry3 => e !== undefined);
	return { ...prev, ...(p.head ?? {}), id: prev.id, entries };
}
