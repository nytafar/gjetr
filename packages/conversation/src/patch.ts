// Turn patches (design 05, 4.6): the smallest step from one projected turn to the next, and the
// client's side of it. `full` when the turn is new, when more than half of it changed, or when a
// head field went away (a partial head cannot remove one).
import type { Item, Turn, TurnPatch } from './model.ts';

const HEAD_KEYS = ['n', 'prompt', 'live', 'outcome', 'startedAt', 'endedAt', 'workedMs', 'waitedMs', 'backgroundRunning'] as const;
type Head = Partial<Omit<Turn, 'id' | 'items'>>;

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** The patch from `before` to `after` (same id), or null when nothing changed. Without `before`: full. */
export function diffTurn(before: Turn | undefined, after: Turn): TurnPatch | null {
	if (!before) return { full: after };
	const head: Head = {};
	let headChanged = false;
	for (const k of HEAD_KEYS) {
		const a = before[k];
		const b = after[k];
		if (same(a, b)) continue;
		if (b === undefined) return { full: after };
		(head as Record<string, unknown>)[k] = b;
		headChanged = true;
	}
	const old = new Map(before.items.map((i) => [i.key, i] as const));
	const set: Item[] = [];
	for (const i of after.items) if (!same(old.get(i.key), i)) set.push(i);
	const keys = new Set(after.items.map((i) => i.key));
	const drop = before.items.filter((i) => !keys.has(i.key)).map((i) => i.key);
	const orderChanged = before.items.length !== after.items.length || before.items.some((i, n) => after.items[n]?.key !== i.key);
	if (!headChanged && set.length === 0 && drop.length === 0 && !orderChanged) return null;
	if (after.items.length > 0 && set.length + drop.length > after.items.length / 2 && after.items.length > 2) return { full: after };
	return {
		id: after.id,
		...(headChanged ? { head } : {}),
		...(set.length ? { set } : {}),
		...(drop.length ? { drop } : {}),
		...(orderChanged ? { order: after.items.map((i) => i.key) } : {}),
	};
}

/**
 * The client's step: applies a patch to the turn it holds (undefined: not held). Returns the new
 * turn, or null when the patch is for a turn the client does not hold (ignore it).
 */
export function applyTurnPatch(turn: Turn | undefined, patch: TurnPatch): Turn | null {
	if ('full' in patch) return patch.full;
	if (!turn) return null;
	const byKey = new Map(turn.items.map((i) => [i.key, i] as const));
	for (const k of patch.drop ?? []) byKey.delete(k);
	const added: string[] = [];
	for (const i of patch.set ?? []) {
		if (!byKey.has(i.key)) added.push(i.key);
		byKey.set(i.key, i);
	}
	const order = patch.order ?? [...turn.items.map((i) => i.key).filter((k) => byKey.has(k)), ...added];
	const items = order.map((k) => byKey.get(k)).filter((i): i is Item => i !== undefined);
	return { ...turn, ...(patch.head ?? {}), id: turn.id, items };
}
