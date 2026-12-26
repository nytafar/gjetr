// Which terminals have ended, and when each one's last turn did: what hc's state shows only for a while. A
// finished terminal leaves it, and so does hc's word that a turn is done, at the next turn; both are kept here
// from the moment they are seen.
import type { HerdrChange, HerdrState, HerdrTerminal } from '@gjetr/herdr';

export interface Ended {
	/** The terminal at this address is known to have ended. hc gives no address twice. */
	has(addr: string): boolean;
	/** hc said that it has, elsewhere than in its state. */
	add(addr: string): void;
	/** When the terminal's last turn ended (ISO), only where it is known: seen here, told by hc (`done`), or by its conversation (`said`). */
	lastTurn(t: HerdrTerminal, said: string | undefined): string | undefined;
	close(): void;
}

export function createEnded(herdr: HerdrState): Ended {
	/** Those hc's state no longer holds. */
	const gone = new Set<string>();
	/** Each terminal's state when last heard of, and when a turn was seen to end there, by hc's clock for it. */
	const wasIn = new Map<string, { state: string | undefined; ms: number | null }>();
	const turnEnds = new Map<string, number>();
	/** hc's own word for an end (`done`, since when) is kept too: the next turn takes it off the terminal. */
	const keepDone = (t: HerdrTerminal | undefined): void => {
		if (t?.status?.state === 'done' && t.statusMs !== null) turnEnds.set(t.address, t.statusMs);
	};
	for (const t of herdr.terminals()) {
		wasIn.set(t.address, { state: t.status?.state, ms: t.statusMs });
		keepDone(t);
	}

	/** Between two events nothing is missed; after a reset turns may have come and gone unseen. */
	function seeTurnEnds(c: HerdrChange): void {
		for (const a of c.removed) {
			wasIn.delete(a);
			turnEnds.delete(a);
		}
		for (const a of c.terms) {
			const t = herdr.terminal(a);
			const now = t?.status?.state;
			const before = wasIn.get(a);
			const was = before?.state;
			wasIn.set(a, { state: now, ms: t?.statusMs ?? null });
			if (c.reset && before?.ms !== t?.statusMs) turnEnds.delete(a);
			if (!c.reset && (was === 'working' || was === 'blocked') && (now === 'idle' || now === 'done') && t!.statusMs !== null) turnEnds.set(a, t!.statusMs);
			keepDone(t);
		}
	}

	const unwatch = herdr.watch((c) => {
		seeTurnEnds(c);
		// After a reset one that is gone may only be on a machine that does not answer.
		if (!c.reset) for (const a of c.removed) gone.add(a);
	});

	return {
		has(addr) {
			const t = herdr.terminal(addr);
			return t ? t.state !== 'live' : gone.has(addr);
		},
		add: (addr) => void gone.add(addr),
		lastTurn(t, said) {
			const known = [turnEnds.get(t.address), t.status?.state === 'done' ? t.statusMs : null, said ? Date.parse(said) : null].filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
			return known.length ? new Date(Math.max(...known)).toISOString() : undefined;
		},
		close: unwatch,
	};
}
