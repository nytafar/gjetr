// processAccounts, the text-file store and `gjetr-live usage`.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseTerminal } from '@gjetr-live/herdr';
import { fakeClock } from '@gjetr-live/protocol';
import { accountId, type Identity, type LoginRef, type UsageBody } from '@gjetr-live/usage';
import { fakeSource, memoryStore } from '@gjetr-live/usage/testing';
import { describe, expect, it } from 'vitest';
import { masker, runUsageCommand, tracker } from '../../src/usage/command.ts';
import type { Login, Logins } from '../../src/usage/logins.ts';
import { agentAccounts } from '../../src/usage/hostUsage.ts';
import { processAccounts } from '../../src/usage/processAccounts.ts';
import { textFile } from '../../src/usage/textFile.ts';
import { tempDir } from './homes.ts';

const T0 = Date.parse('2026-12-15T12:00:00Z');
const tick = () => new Promise((ok) => setTimeout(ok, 0));

describe('processAccounts', () => {
	function fakeUsage() {
		const at = new Map<string, string>();
		const watchers: Array<() => void> = [];
		return {
			at,
			change: () => watchers.forEach((w) => w()),
			usage: {
				watch: (fn: (b: UsageBody) => void) => (watchers.push(() => fn({ at: '', accounts: [] })), () => {}),
				accountAt: (r: LoginRef) => at.get(`${r.provider}:${r.home}`) ?? null,
			},
		};
	}

	it('answers undefined first, then the account once the lookup lands, and touches on every change', async () => {
		const u = fakeUsage();
		u.at.set('claude:/h/.claude', 'acc-1');
		const asked: number[] = [];
		const logins: Pick<Logins, 'ofProcess'> = { ofProcess: async (pid) => (asked.push(pid), pid === 7 ? { provider: 'claude', home: '/h/.claude' } : null) };
		const clock = fakeClock(T0);
		const accounts = processAccounts(u.usage, logins, clock);
		let touched = 0;
		accounts.bind(() => touched++);
		expect(accounts.of(7)).toBeUndefined();
		expect(accounts.of(null)).toBeUndefined();
		await tick();
		expect(accounts.of(7)).toBe('acc-1');
		expect(touched).toBe(1);
		// A cswap switch: the default home is another account now.
		u.at.set('claude:/h/.claude', 'acc-2');
		u.change();
		await tick();
		expect(accounts.of(7)).toBe('acc-2');
		expect(touched).toBe(2);
		// A process that is no agent: no account, no touch.
		accounts.of(8);
		await tick();
		expect(accounts.of(8)).toBeUndefined();
		expect(touched).toBe(2);
		// Looked up again after a while (a pid may be reused), once.
		expect(asked).toEqual([7, 8]);
		clock.advance(31_000);
		accounts.of(7);
		accounts.of(7);
		await tick();
		expect(asked).toEqual([7, 8, 7]);
	});

	it('binds every caller: the workspace and the session view are both told', async () => {
		const u = fakeUsage();
		u.at.set('claude:/h/.claude', 'acc-1');
		const accounts = processAccounts(u.usage, { ofProcess: async () => ({ provider: 'claude', home: '/h/.claude' }) }, fakeClock(T0));
		const told: string[] = [];
		accounts.bind(() => told.push('workspace'));
		accounts.bind(() => told.push('session'));
		accounts.of(7);
		await tick();
		expect(told).toEqual(['workspace', 'session']);
	});
});

describe('agentAccounts (Term.account, SessionInfo.account)', () => {
	const terminal = (address: string, fg: number | null) =>
		parseTerminal({ address, argv: ['claude'], cwd: '/w', state: 'live', labels: {}, status: null, turn: 0, title: '', pid: 3, foreground: fg ? { pid: fg, cwd: '/w' } : null })!;

	it('maps the host’s own agents by their process, never another machine’s, and CoS by the host’s Codex home', async () => {
		const at = new Map([['claude:/h/.claude', 'acc-1'], ['codex:/h/.codex', 'acc-codex']]);
		const watchers: Array<() => void> = [];
		const usage = {
			watch: (fn: (b: UsageBody) => void) => (watchers.push(() => fn({ at: '', accounts: [] })), () => {}),
			accountAt: (r: LoginRef) => at.get(`${r.provider}:${r.home}`) ?? null,
		};
		const asked: number[] = [];
		const logins: Pick<Logins, 'ofProcess'> = { ofProcess: async (pid) => (asked.push(pid), { provider: 'claude', home: '/h/.claude' }) };
		const { term, session } = agentAccounts(usage, logins, '/h/.codex', fakeClock(T0));
		let touched = 0;
		term.bind(() => touched++);
		session.bind(() => touched++);
		expect(term.of(terminal('t1', 7))).toBeUndefined();
		expect(term.of(terminal('mac/t3', 9))).toBeUndefined();
		expect(term.of(terminal('t2', null))).toBeUndefined(); // no foreground: the terminal's own process
		await tick();
		expect(asked).toEqual([7, 3]);
		expect(term.of(terminal('t1', 7))).toBe('acc-1');
		expect(session.of(terminal('t1', 7), false)).toBe('acc-1');
		expect(session.of(undefined, true)).toBe('acc-codex');
		expect(session.of(undefined, false)).toBeUndefined();
		expect(touched).toBeGreaterThanOrEqual(2);
		// A re-login in the host's Codex home moves CoS: the session view is told on the ledger's change.
		const before = touched;
		at.set('codex:/h/.codex', 'acc-codex-2');
		watchers.forEach((w) => w());
		expect(touched).toBeGreaterThan(before);
		expect(session.of(undefined, true)).toBe('acc-codex-2');
		// The host's codex is a wrapper with a home of its own: CoS has no account rather than a guessed one.
		const unknownHome = agentAccounts(usage, logins, null, fakeClock(T0));
		expect(unknownHome.session.of(undefined, true)).toBeUndefined();
	});
});

describe('textFile', () => {
	it('loads null before the first save, then what was saved, mode 0600, leaving no temp file', async () => {
		const dir = join(tempDir(), 'state');
		const store = textFile(join(dir, 'usage.json'));
		expect(await store.load()).toBeNull();
		await store.save('{"v":1}');
		await store.save('{"v":2}');
		expect(await store.load()).toBe('{"v":2}');
		expect(statSync(join(dir, 'usage.json')).mode & 0o777).toBe(0o600);
		expect(readdirSync(dir)).toEqual(['usage.json']);
		expect(readFileSync(join(dir, 'usage.json'), 'utf8')).toBe('{"v":2}');
	});
});

describe('gjetr-live usage', () => {
	const A: Identity = { provider: 'claude', user: 'acc-a', org: 'org-1' };
	const C: Identity = { provider: 'codex', user: 'acc-c', org: 'acct-c' };

	function setup() {
		const cswap = fakeSource('cswap', { offers: [{ key: 'list', pace: 'delegated' }] }, {
			list: [{ identity: A, provider: 'claude', label: 'someone@test.invalid', plan: 'Max', owned: true, isDefault: true, windows: [{ id: '5h', usedPercent: 40, windowMins: 300, asOf: Date.now() - 60_000 }] }],
		}, ['claude']);
		const codex = fakeSource('codex', { sightings: [{ identity: C, provider: 'codex', home: '/h/.codex', label: 'codex@test.invalid', running: 2 }], offers: [{ key: 'limits:/h/.codex', pace: 'spending', spends: C }] }, {
			'limits:/h/.codex': [{ identity: C, provider: 'codex', windows: [{ id: '5h', usedPercent: 12, asOf: Date.now() }, { id: '7d', usedPercent: 3, asOf: Date.now() }] }],
		}, []);
		const homes: Login[] = [
			{ provider: 'claude', home: '/h/.local/share/claude-swap/sessions/2-someone_test.invalid', identity: A, label: 'someone@test.invalid', login: 'ok', pids: [1], isDefault: false, changedAt: 0 },
			{ provider: 'codex', home: '/h/.codex', identity: C, label: 'codex@test.invalid', login: 'ok', pids: [2, 3], isDefault: true, changedAt: 0 },
		];
		const lines: string[] = [];
		return {
			cswap,
			codex,
			lines,
			deps: {
				setup: async () => ({ sources: [cswap.source, codex.source], logins: { scan: async () => homes, ofProcess: async () => null }, notes: [] }),
				store: memoryStore(),
				print: (l: string) => lines.push(l),
				quietMs: 200,
			},
		};
	}

	it('waits for the first reads and prints the accounts, without emails', async () => {
		const { cswap, codex, lines, deps } = setup();
		expect(await runUsageCommand([], deps)).toBe(0);
		expect(cswap.reads).toEqual(['list']);
		expect(codex.reads).toEqual(['limits:/h/.codex']);
		const text = lines.join('\n');
		expect(text).toMatch(/^PROVIDER\s+ACCOUNT/);
		expect(text).toContain(accountId(A).slice(0, 8));
		expect(text).toMatch(/codex\s+<email>\s+\w{8}\s+-\s+ok\s+12%\s+3%/);
		expect(text).toContain('sessions/2-…');
		expect(text).not.toMatch(/@test\.invalid|someone/);
	});

	it('prints JSON, and emails only when asked', async () => {
		const a = setup();
		await runUsageCommand(['--json'], a.deps);
		const doc = JSON.parse(a.lines.join('\n'));
		expect(doc.accounts.map((x: { label: string }) => x.label)).toEqual(['<email>', '<email>']);
		expect(doc.logins).toHaveLength(2);
		expect(a.lines.join('\n')).not.toContain('@test.invalid');
		const b = setup();
		await runUsageCommand(['--json', '--emails'], b.deps);
		expect(b.lines.join('\n')).toContain('codex@test.invalid');
	});

	it('gives up waiting at the timeout and says so', async () => {
		const { codex, lines, deps } = setup();
		codex.hold('limits:/h/.codex');
		expect(await runUsageCommand(['--timeout', '1'], deps)).toBe(0);
		expect(lines.join('\n')).toContain('did not finish in 1 s');
	});

	it('tracker: settled once every source discovered and nothing ran for the quiet time', async () => {
		const clock = fakeClock(T0);
		const t = tracker(clock, 1000);
		const s = t.wrap(fakeSource('x', { offers: [{ key: 'k', pace: 'local' }] }).source);
		let done: boolean | null = null;
		void t.settled(1, 10_000).then((v) => (done = v));
		clock.advance(500);
		await s.discover();
		clock.advance(600);
		await tick();
		expect(done).toBeNull();
		clock.advance(500);
		await tick();
		expect(done).toBe(true);
	});

	it('masker hides emails and cswap session folders', () => {
		expect(masker(false)('x a.b@example.com /s/sessions/2-a_b.no/x')).toBe('x <email> /s/sessions/2-…/x');
		expect(masker(true)('a.b@example.com')).toBe('a.b@example.com');
	});
});
