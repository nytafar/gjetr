// Several Targets behind one: lines are listed from all of them, a delegation goes to the one that
// listed its line. A failing source does not hide the others' lines.
import type { LineInfo } from '@gjetr-live/protocol';
import { NotATerminal, type DelegationEvent, type Features, type FeatureSession, type Targets } from './ports.ts';

/**
 * Several Features behind the engine's one port (design 10, 1.5), like combineTargets. Missing parts (null:
 * no hc on this host) are skipped. `offered` is the union; a link opens every part that offers a feature the
 * link turned on, and its messages and binary frames go to each part it opened (a part ignores what is not
 * its own). A part that throws in `open` is logged and left out; the others still open.
 */
export function combineFeatures(parts: ReadonlyArray<Features | null | undefined>, log?: (level: 'warn', msg: string) => void): Features {
	const present = parts.filter((p): p is Features => p != null);
	return {
		offered: () => [...new Set(present.flatMap((p) => p.offered()))],
		open(link) {
			const opened: FeatureSession[] = [];
			for (const p of present) {
				if (!p.offered().some((f) => link.features.has(f))) continue;
				try {
					opened.push(p.open(link));
				} catch (e) {
					log?.('warn', `a feature part failed to open for ${link.device.name}: ${e instanceof Error ? e.message : String(e)}`);
				}
			}
			return {
				message: (m) => opened.forEach((s) => s.message(m)),
				binary: (d) => opened.forEach((s) => s.binary(d)),
				close: () => opened.forEach((s) => s.close()),
				// Protocol 3's session subscriptions: to the parts that follow sessions (one, the herdr client).
				sub: (sub, addr, epoch, rev) => {
					const s = opened.find((x) => x.sub);
					if (s) s.sub!(sub, addr, epoch, rev);
					else link.v3?.end(sub, 'unsupported');
				},
				unsub: (sub) => opened.forEach((s) => s.unsub?.(sub)),
			};
		},
	};
}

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
