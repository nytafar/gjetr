// processAccounts (design 10, 1.4): the account of the agent with a pid, for the workspace's `Term.account`.
// The only place that knows about pids.
import type { Clock } from '@gjetr-live/protocol';
import type { LoginRef, Usage } from '@gjetr-live/usage';
import type { Logins } from './logins.ts';

export interface ProcessAccounts {
	/** The account of the agent with this pid, or undefined while not known. Synchronous. */
	of(pid: number | null): string | undefined;
	/** Adds a function to call when any answer of `of` appears or changes (as `SessionFeature.bind`; the workspace and the session view each bind one). */
	bind(touch: () => void): void;
}

/** A pid's login is looked up again after this long, so a reused pid is noticed. */
const RECHECK_MS = 30_000;

export function processAccounts(usage: Pick<Usage, 'watch' | 'accountAt'>, logins: Pick<Logins, 'ofProcess'>, clock?: Clock): ProcessAccounts {
	const known = new Map<number, { ref: LoginRef | null; account: string | undefined; at: number; looking: boolean }>();
	const touches: Array<() => void> = [];
	let pending = false;

	const fire = () => {
		if (pending) return;
		pending = true;
		queueMicrotask(() => {
			pending = false;
			for (const t of touches) t();
		});
	};
	const accountOf = (ref: LoginRef | null) => (ref ? (usage.accountAt(ref) ?? undefined) : undefined);

	function look(pid: number): void {
		const e = known.get(pid) ?? { ref: null, account: undefined, at: 0, looking: false };
		known.set(pid, e);
		if (e.looking) return;
		e.looking = true;
		logins.ofProcess(pid).then(
			(ref) => {
				e.looking = false;
				e.ref = ref;
				e.at = clock?.now() ?? Date.now();
				const account = accountOf(ref);
				if (account !== e.account) {
					e.account = account;
					fire();
				}
			},
			() => {
				e.looking = false;
				e.at = clock?.now() ?? Date.now();
			},
		);
	}

	// A cswap switch or a new reading moves what a home maps to: re-ask the ledger for every pid known.
	usage.watch(() => {
		let changed = false;
		for (const e of known.values()) {
			const account = accountOf(e.ref);
			if (account !== e.account) {
				e.account = account;
				changed = true;
			}
		}
		if (changed) fire();
	});

	return {
		of(pid) {
			if (pid == null) return undefined;
			const e = known.get(pid);
			if (!e) {
				look(pid);
				return undefined;
			}
			if (!e.looking && (clock?.now() ?? Date.now()) - e.at > RECHECK_MS) look(pid);
			return e.account;
		},
		bind(t) {
			touches.push(t);
		},
	};
}
