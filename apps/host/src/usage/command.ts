// `gjetr-live usage`: builds the ledger with the real sources on this machine, waits for their first reads,
// prints the accounts and exits. Prints no token ever, and no email unless --emails.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { Clock } from '@gjetr-live/protocol';
import { accountId, createUsage, type UsageBody, type UsageSource, type UsageStore } from '@gjetr-live/usage';
import { systemClock } from '../clock.ts';
import { stateDir } from '../platform.ts';
import { claudeSource } from './claudeSource.ts';
import { codexSource, probeWith, realCodex, type CodexSourceDeps } from './codexSource.ts';
import { cswapSource } from './cswapSource.ts';
import { createLogins, type Login, type Logins } from './logins.ts';
import { platformProcessTable } from './processTable.ts';
import { textFile } from './textFile.ts';

export interface UsageCommandDeps {
	/** The sources and logins to use. Default: the real ones on this machine. */
	setup?: () => Promise<{ sources: UsageSource[]; logins: Logins; notes: string[] }>;
	store?: UsageStore;
	clock?: Clock;
	print?: (line: string) => void;
	/** Nothing has started or finished for this long after the first discover: the first reads are done. */
	quietMs?: number;
}

export async function runUsageCommand(args: string[], deps: UsageCommandDeps = {}): Promise<number> {
	const { values } = parseArgs({ args, options: { json: { type: 'boolean' }, emails: { type: 'boolean' }, timeout: { type: 'string' } } });
	const print = deps.print ?? ((l: string) => console.log(l));
	const clock = deps.clock ?? systemClock;
	const timeoutMs = values.timeout ? Number(values.timeout) * 1000 : 30_000;
	const { sources, logins, notes } = await (deps.setup ?? realSetup)();
	const track = tracker(clock, deps.quietMs ?? 1500);
	const usage = createUsage({ sources: sources.map(track.wrap), store: deps.store ?? textFile(join(stateDir(), 'usage.json')), clock, log: () => {} });
	let body: UsageBody | null = null;
	const stop = usage.watch((b) => (body = b));
	const timedOut = !(await track.settled(sources.length, timeoutMs));
	// The ledger sends a change within a second; give the last one time to land.
	await new Promise((ok) => clock.after(1200, () => ok(null)));
	stop();
	const homes = await logins.scan().catch(() => [] as Login[]);
	await usage.close();
	const mask = masker(!!values.emails);
	const b = (body ?? { at: new Date(clock.now()).toISOString(), accounts: [] }) as UsageBody;
	if (timedOut) notes.push(`some reads did not finish in ${Math.round(timeoutMs / 1000)} s`);
	if (values.json) print(JSON.stringify(redactJson(b, homes, notes, mask), null, 2));
	else for (const l of formatUsage(b, homes, notes, clock.now(), mask)) print(l);
	return 0;
}

/** The real sources on this machine. `own`: the host's own Codex app-server and its home, when a host runs one. */
export async function realSetup(own?: CodexSourceDeps['own']): Promise<{ sources: UsageSource[]; logins: Logins; notes: string[] }> {
	const notes: string[] = [];
	const procs = platformProcessTable();
	if (!procs) notes.push(`no process table on ${process.platform}: only the default homes are listed`);
	const logins = createLogins({ procs, clock: systemClock, env: process.env });
	const bin = await realCodex();
	if (!bin) notes.push('no codex binary on PATH: Codex runs on rollouts alone');
	return {
		sources: [
			cswapSource(),
			// Its direct read is on when there is no cswap on this machine (claudeSource's default).
			claudeSource({ logins, clock: systemClock, spoolDir: join(stateDir(), 'statusline') }),
			codexSource({ logins, clock: systemClock, ...(own ? { own } : {}), probe: bin ? probeWith(bin, systemClock) : null }),
		],
		logins,
		notes,
	};
}

/** Wraps sources to see when every source has discovered once and the reads that followed have finished. */
export function tracker(clock: Clock, quietMs: number) {
	let discovered = 0;
	let inFlight = 0;
	let lastEvent = 0;
	const seen = new Set<string>();
	const bump = () => (lastEvent = clock.now());
	return {
		wrap(s: UsageSource): UsageSource {
			return {
				id: s.id,
				...(s.owns ? { owns: s.owns } : {}),
				async discover() {
					try {
						return await s.discover();
					} finally {
						if (!seen.has(s.id)) {
							seen.add(s.id);
							discovered++;
						}
						bump();
					}
				},
				async read(offer, signal) {
					inFlight++;
					bump();
					try {
						return await s.read(offer, signal);
					} finally {
						inFlight--;
						bump();
					}
				},
			};
		},
		/** Resolves true when settled, false at the timeout. */
		settled(sources: number, timeoutMs: number): Promise<boolean> {
			const until = clock.now() + timeoutMs;
			return new Promise((ok) => {
				const check = () => {
					const now = clock.now();
					if (discovered >= sources && inFlight === 0 && now - lastEvent >= quietMs) return ok(true);
					if (now >= until) return ok(false);
					clock.after(100, check);
				};
				check();
			});
		},
	};
}

// ---------- printing ----------

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+/g;

/** Hides emails (and cswap's session folder names, which are made from them) unless `show`. */
export function masker(show: boolean): (text: string) => string {
	if (show) return (t) => t;
	return (t) => t.replace(/(sessions[\\/]\d+-)[^\\/\s"]+/g, '$1…').replace(EMAIL, '<email>');
}

const tilde = (p: string) => {
	const h = homedir();
	return p === h || p.startsWith(h + '/') ? '~' + p.slice(h.length) : p;
};

function age(ms: number): string {
	const s = Math.max(0, Math.round(ms / 1000));
	if (s < 90) return `${s}s`;
	if (s < 90 * 60) return `${Math.round(s / 60)}m`;
	if (s < 36 * 3600) return `${Math.round(s / 3600)}h`;
	return `${Math.round(s / 86400)}d`;
}

function clockTime(iso: string, now: number): string {
	const t = Date.parse(iso);
	const d = new Date(t);
	const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
	return t - now < 20 * 3600_000 ? hm : `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${hm}`;
}

function table(rows: string[][]): string[] {
	const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length)));
	return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i]!))).join('  ').trimEnd());
}

export function formatUsage(body: UsageBody, homes: Login[], notes: string[], now: number, mask: (t: string) => string): string[] {
	const out: string[] = [];
	const rows: string[][] = [['PROVIDER', 'ACCOUNT', 'ID', 'PLAN', 'STATE', '5H', '7D', 'OTHER', 'RUN', 'AGE', 'NOTE']];
	for (const a of body.accounts) {
		const pct = (id: string) => {
			const w = a.windows.find((x) => x.id === id);
			return w ? `${w.usedPercent ?? '?'}%${w.resetsAt ? ` →${clockTime(w.resetsAt, now)}` : ''}` : '-';
		};
		const other = a.windows.filter((w) => w.id !== '5h' && w.id !== '7d').map((w) => `${w.label ?? w.id} ${w.usedPercent ?? '?'}%`).join(', ');
		const newest = Math.max(...a.windows.map((w) => Date.parse(w.asOf)));
		const note = [
			a.isDefault ? 'default' : '',
			a.usableAt ? `usable ${clockTime(a.usableAt, now)}` : a.blockedBy ? `blocked: ${a.blockedBy}` : '',
			a.failing ? `failing: ${a.failing.kind}${a.failing.retryAt ? ` until ${clockTime(a.failing.retryAt, now)}` : ''}` : '',
			a.credits?.balance != null ? `credits ${a.credits.balance}` : '',
		].filter(Boolean).join('; ');
		rows.push([a.provider, mask(a.label), a.id.slice(0, 8), a.plan ?? '-', a.state, pct('5h'), pct('7d'), other || '-', String(a.running), Number.isFinite(newest) ? age(now - newest) : '-', note]);
	}
	if (body.accounts.length === 0) out.push('no accounts found');
	else out.push(...table(rows));

	if (homes.length) {
		out.push('', 'LOGINS');
		const hrows: string[][] = [['PROVIDER', 'HOME', 'LOGIN', 'ACCOUNT', 'PIDS', 'DEFAULT']];
		for (const h of homes) hrows.push([h.provider, mask(tilde(h.home)), h.login, h.identity ? accountId(h.identity).slice(0, 8) : '-', String(h.pids.length), h.isDefault ? 'yes' : '']);
		out.push(...table(hrows));
	}
	const problems = [...(body.problems ?? []).map((p) => `${p.source}: ${p.message}`), ...notes];
	if (problems.length) out.push('', ...problems.map((p) => `note: ${mask(p)}`));
	return out;
}

export function redactJson(body: UsageBody, homes: Login[], notes: string[], mask: (t: string) => string): unknown {
	return {
		...body,
		accounts: body.accounts.map((a) => ({ ...a, label: mask(a.label) })),
		...(body.problems ? { problems: body.problems.map((p) => ({ ...p, message: mask(p.message) })) } : {}),
		logins: homes.map((h) => ({
			provider: h.provider,
			home: mask(h.home),
			login: h.login,
			account: h.identity ? accountId(h.identity) : null,
			...(h.label ? { label: mask(h.label) } : {}),
			...(h.plan ? { plan: h.plan } : {}),
			pids: h.pids.length,
			isDefault: h.isDefault,
		})),
		...(notes.length ? { notes: notes.map(mask) } : {}),
	};
}
