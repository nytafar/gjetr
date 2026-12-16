// Several Targets behind one: lines are listed from all of them, a delegation goes to the one that
// listed its line. A failing source does not hide the others' lines.
import type { LineInfo } from '@gjetr-live/protocol';
import { NotATerminal, type DelegationEvent, type Targets } from './ports.ts';

export function combineTargets(...sources: Targets[]): Targets {
	const owner = new Map<string, Targets>();
	async function list(): Promise<LineInfo[]> {
		const all = await Promise.all(sources.map((s) => s.list().then((ls) => ls.map((l) => [l, s] as const), () => [])));
		owner.clear();
		const out: LineInfo[] = [];
		for (const [l, s] of all.flat()) {
			if (owner.has(l.id)) continue;
			owner.set(l.id, s);
			out.push(l);
		}
		return out;
	}
	async function find(lineId: string): Promise<Targets | null> {
		if (!owner.has(lineId)) await list();
		return owner.get(lineId) ?? null;
	}
	return {
		list,
		delegate(lineId, req) {
			return (async function* (): AsyncGenerator<DelegationEvent> {
				const t = await find(lineId);
				if (!t) {
					yield { type: 'failed', message: `unknown line ${lineId}` };
					return;
				}
				yield* t.delegate(lineId, req);
			})();
		},
		watch(onChange) {
			const stops = sources.flatMap((s) => (s.watch ? [s.watch(onChange)] : []));
			return () => stops.forEach((stop) => stop());
		},
		async read(lineId, lines) {
			const t = await find(lineId);
			if (!t?.read) throw new NotATerminal(lineId);
			return t.read(lineId, lines);
		},
		async cancel(lineId, delegationId) {
			await (await find(lineId))?.cancel(lineId, delegationId);
		},
	};
}
