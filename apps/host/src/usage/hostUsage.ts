// The host's usage (design 10, 2): the ledger with the real sources, built outside the hc branch, and the
// account of each agent for the workspace (`Term.account`) and the session view (`SessionInfo.account`).
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AppServer } from '@gjetr-live/codex';
import { machineOf, type HerdrTerminal } from '@gjetr-live/herdr';
import type { Clock } from '@gjetr-live/protocol';
import { createUsage, type Usage } from '@gjetr-live/usage';
import type { TermAccounts } from '../herdr/front.ts';
import type { SessionAccounts } from '../session/service.ts';
import { realCodex } from './codexSource.ts';
import { realSetup } from './command.ts';
import { onPath } from './cswapSource.ts';
import { homeOf, type Logins } from './logins.ts';
import { processAccounts } from './processAccounts.ts';
import { textFile } from './textFile.ts';

export interface HostUsage {
	usage: Usage;
	/** For herdrFeatures and createSessionService, when hc is there. */
	accounts(): { term: TermAccounts; session: SessionAccounts };
	close(): Promise<void>;
}

/**
 * The ledger on this machine: cswap, Claude, and Codex. The host's own app-server (`codexBin`, CoS's) counts as
 * the reader of the host's Codex home only when it is the real binary: a wrapper on PATH (Omarchy's account
 * shims) picks a home of its own, so its pushes would be given to the wrong login. Then the home is read like
 * any other, and CoS's thread has no account.
 */
export async function hostUsage(o: {
	state: string;
	clock: Clock;
	codexBin: string;
	server: () => AppServer | null;
	log: (level: 'info' | 'warn', msg: string) => void;
}): Promise<HostUsage> {
	const ownHome = homeOf('codex', process.env as Record<string, string>, homedir());
	const spawned = o.codexBin.includes('/') ? resolve(o.codexBin) : await onPath(o.codexBin, process.env);
	const real = await realCodex();
	const known = spawned !== null && spawned === real;
	if (!known) o.log('info', `usage: the host's codex (${spawned ?? o.codexBin}) is not the real binary, so its Codex home is not known`);
	const { sources, logins, notes } = await realSetup(known ? { home: ownHome, server: o.server } : undefined);
	for (const n of notes) o.log('info', `usage: ${n}`);
	const usage = createUsage({ sources, store: textFile(join(o.state, 'usage.json')), clock: o.clock, log: o.log });
	return { usage, accounts: () => agentAccounts(usage, logins, known ? ownHome : null, o.clock), close: () => usage.close() };
}

/**
 * The account of an agent terminal on the host's own machine, from its process's login (terminals on other hc
 * machines have none in v1), and of CoS's thread, which runs in the host's own Codex home (null: not known).
 */
export function agentAccounts(usage: Pick<Usage, 'watch' | 'accountAt'>, logins: Pick<Logins, 'ofProcess'>, ownCodexHome: string | null, clock?: Clock): { term: TermAccounts; session: SessionAccounts } {
	const pids = processAccounts(usage, logins, clock);
	const ofTerminal = (t: HerdrTerminal | undefined) => (t && machineOf(t.address) === null ? pids.of(t.fgPid ?? t.pid) : undefined);
	const ofCos = () => (ownCodexHome ? (usage.accountAt({ provider: 'codex', home: ownCodexHome }) ?? undefined) : undefined);
	return {
		term: { of: ofTerminal, bind: (touch) => pids.bind(touch) },
		session: {
			of: (t, cos) => (cos ? ofCos() : ofTerminal(t)),
			bind(touch) {
				pids.bind(touch);
				// CoS's account is the ledger's answer for a home, not a pid's: it may move with any change.
				usage.watch(() => touch());
			},
		},
	};
}
