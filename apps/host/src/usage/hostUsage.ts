// The host's usage (design 10, 2): the ledger with the real sources, built outside the hc branch, and the
// account of each agent for the workspace (`Term.account`) and the session view (`SessionInfo.account`).
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AppServer } from '@gjetr-live/codex';
import { machineOf, type HerdrTerminal } from '@gjetr-live/herdr';
import type { Clock } from '@gjetr-live/protocol';
import { createUsage, type Usage } from '@gjetr-live/usage';
import type { TermAccounts } from '../herdr/front.ts';
import type { SessionAccounts } from '../session/service.ts';
import { realSetup } from './command.ts';
import { homeOf, type Logins } from './logins.ts';
import { processAccounts } from './processAccounts.ts';
import { textFile } from './textFile.ts';

export interface HostUsage {
	usage: Usage;
	/** For herdrFeatures and createSessionService, when hc is there. */
	accounts(): { term: TermAccounts; session: SessionAccounts };
	close(): Promise<void>;
}

/** The ledger on this machine: cswap, Claude, and Codex (the host's own app-server for its own home). */
export async function hostUsage(o: { state: string; clock: Clock; server: () => AppServer | null; log: (level: 'info' | 'warn', msg: string) => void }): Promise<HostUsage> {
	const ownHome = homeOf('codex', process.env as Record<string, string>, homedir());
	const { sources, logins, notes } = await realSetup({ home: ownHome, server: o.server });
	for (const n of notes) o.log('info', `usage: ${n}`);
	const usage = createUsage({ sources, store: textFile(join(o.state, 'usage.json')), clock: o.clock, log: o.log });
	return { usage, accounts: () => agentAccounts(usage, logins, ownHome, o.clock), close: () => usage.close() };
}

/**
 * The account of an agent terminal on the host's own machine, from its process's login (terminals on other hc
 * machines have none in v1), and of CoS's thread, which runs in the host's own Codex home.
 */
export function agentAccounts(usage: Pick<Usage, 'watch' | 'accountAt'>, logins: Pick<Logins, 'ofProcess'>, ownCodexHome: string, clock?: Clock): { term: TermAccounts; session: SessionAccounts } {
	const pids = processAccounts(usage, logins, clock);
	const ofTerminal = (t: HerdrTerminal | undefined) => (t && machineOf(t.address) === null ? pids.of(t.fgPid ?? t.pid) : undefined);
	return {
		term: { of: ofTerminal, bind: (touch) => pids.bind(touch) },
		session: {
			of: (t, cos) => (cos ? (usage.accountAt({ provider: 'codex', home: ownCodexHome }) ?? undefined) : ofTerminal(t)),
			bind(touch) {
				pids.bind(touch);
				// CoS's account is the ledger's answer for a home, not a pid's: it may move with any change.
				usage.watch(() => touch());
			},
		},
	};
}
