// SeenWriter: `term.looking` and `term.mark` → the shared labels (design 04, 4.3; herdr-app
// docs/labels.md). One SeenTracker per terminal, looking while at least one link looks; it hears
// every change of that terminal from HerdrState and writes `herdr.seen` with `terminal.label`.
import type { HcClient } from '@gjetr-live/hc';
import { LABEL_PINNED, LABEL_SEEN, SeenTracker, type HerdrState } from '@gjetr-live/herdr';

export class UnknownTerminal extends Error {
	constructor(addr: string) {
		super(`no terminal ${addr}`);
		this.name = 'UnknownTerminal';
	}
}

export interface SeenWriter {
	/** `who` is the link; a link that goes is forgotten with `forget`. */
	looking(who: object, addr: string, looking: boolean): void;
	forget(who: object): void;
	/** unread: herdr.seen = turn - 1 (nothing at turn 0). pinned: herdr.pinned = 1, or removed. */
	mark(addr: string, m: { unread?: boolean; pinned?: boolean }): Promise<void>;
	close(): void;
}

export function seenWriter(o: { state: HerdrState; hc: Pick<HcClient, 'request'>; log?: (level: 'info' | 'warn', msg: string) => void }): SeenWriter {
	const { state, hc } = o;
	const watched = new Map<string, { tracker: SeenTracker; who: Set<object> }>();
	const label = (addr: string, labels: Record<string, string>) => hc.request('terminal.label', { terminal: addr, labels });

	const unwatch = state.watch((c) => {
		const addrs = c.reset ? [...watched.keys()] : [...c.terms, ...c.removed];
		for (const a of addrs) watched.get(a)?.tracker.update(state.terminal(a) ?? null);
	});

	function looking(who: object, addr: string, on: boolean): void {
		let w = watched.get(addr);
		if (on) {
			if (!w) {
				const tracker = new SeenTracker((turn) =>
					label(addr, { [LABEL_SEEN]: String(turn) }).catch((e: unknown) => {
						o.log?.('warn', `herdr.seen on ${addr}: ${String(e)}`);
						throw e;
					}));
				w = { tracker, who: new Set() };
				watched.set(addr, w);
				tracker.update(state.terminal(addr) ?? null);
			}
			w.who.add(who);
			w.tracker.setLooking(true);
		} else if (w) {
			w.who.delete(who);
			if (w.who.size === 0) {
				w.tracker.setLooking(false);
				watched.delete(addr);
			}
		}
	}

	return {
		looking,
		forget(who) {
			for (const [addr, w] of [...watched]) if (w.who.has(who)) looking(who, addr, false);
		},
		async mark(addr, m) {
			const t = state.terminal(addr);
			if (!t) throw new UnknownTerminal(addr);
			const labels: Record<string, string> = {};
			if (m.unread && t.turn > 0) labels[LABEL_SEEN] = String(t.turn - 1);
			if (m.pinned !== undefined) labels[LABEL_PINNED] = m.pinned ? '1' : '';
			if (Object.keys(labels).length) await label(addr, labels);
		},
		close() {
			unwatch();
			watched.clear();
		},
	};
}
