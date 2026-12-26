import { rmSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { fakeClock } from '@gjetr/protocol';
import { describe, expect, it } from 'vitest';
import { agentOf, createLogins, type Login } from '../../src/usage/logins.ts';
import { fakeProcesses, parsePsEnv, procfs, psTable } from '../../src/usage/processTable.ts';
import { CLAUDE_A, CLAUDE_B, claudeLogin, CODEX_A, CODEX_B, codexLogin, put, SECRETS, tempDir } from './homes.ts';

const T0 = Date.parse('2026-12-15T12:00:00Z');

function setup() {
	const home = tempDir();
	claudeLogin(join(home, '.claude'), CLAUDE_A, { profileBeside: true });
	codexLogin(join(home, '.codex'), CODEX_A);
	const work = join(home, 'profiles', 'work');
	claudeLogin(work, CLAUDE_B);
	const codexWork = join(home, 'codex-work');
	codexLogin(codexWork, CODEX_B);
	const procs = fakeProcesses([
		{ pid: 10, name: 'claude', env: { HOME: home } },
		{ pid: 11, name: 'claude', env: { HOME: home, CLAUDE_CONFIG_DIR: work } },
		{ pid: 12, name: 'node', argv: ['node', '/usr/lib/node_modules/@openai/codex/bin/codex.js', 'exec'], env: { HOME: home, CODEX_HOME: codexWork } },
		{ pid: 13, name: 'bash', env: { HOME: home } },
		{ pid: 14, name: 'codex', env: null }, // another user's: not ours to read
	]);
	const clock = fakeClock(T0);
	const logins = createLogins({ procs, clock, env: { HOME: home } });
	return { home, work, codexWork, procs, clock, logins };
}

/** Holds every scan from now on: it sees the processes of the moment it starts, and answers when its function here is called. */
function held(procs: ReturnType<typeof fakeProcesses>): Array<() => void> {
	const answer: Array<() => void> = [];
	const list = procs.list;
	procs.list = async () => {
		const seen = await list();
		await new Promise<void>((ok) => answer.push(ok));
		return seen;
	};
	return answer;
}
const turn = () => new Promise((ok) => setImmediate(ok));

const by = (ls: Login[], home: string) => ls.find((l) => l.home === home);

describe('Logins', () => {
	it('lists the default homes and every running agent home, with who is logged in there', async () => {
		const { home, work, codexWork, logins } = setup();
		const ls = await logins.scan();
		expect(ls.map((l) => [l.provider, l.home, l.pids, l.isDefault]).sort()).toEqual([
			['claude', join(home, '.claude'), [10], true],
			['claude', work, [11], false],
			['codex', codexWork, [12], false],
			['codex', join(home, '.codex'), [], true],
		].sort());
		expect(by(ls, join(home, '.claude'))).toMatchObject({ identity: { provider: 'claude', user: CLAUDE_A.user, org: CLAUDE_A.org }, label: CLAUDE_A.email, plan: 'max', login: 'ok' });
		expect(by(ls, work)).toMatchObject({ identity: { provider: 'claude', user: CLAUDE_B.user, org: CLAUDE_B.org }, label: CLAUDE_B.email });
		expect(by(ls, join(home, '.codex'))).toMatchObject({ identity: { provider: 'codex', user: CODEX_A.user, org: CODEX_A.account }, label: CODEX_A.email, plan: 'plus', login: 'ok', refreshedAt: Date.parse('2026-12-14T10:00:00Z') });
	});

	it('never returns a token', async () => {
		const { logins } = setup();
		const text = JSON.stringify(await logins.scan());
		for (const s of SECRETS) expect(text).not.toContain(s);
	});

	it('takes a Keychain login (no credential file) from the profile', async () => {
		const home = tempDir();
		claudeLogin(join(home, '.claude'), CLAUDE_A, { profileBeside: true, keychain: true });
		const ls = await createLogins({ procs: null, clock: fakeClock(T0), env: { HOME: home } }).scan();
		expect(by(ls, join(home, '.claude'))).toMatchObject({ identity: { user: CLAUDE_A.user, org: CLAUDE_A.org }, login: 'ok' });
	});

	it('takes the identity from the credential file where it and the profile disagree', async () => {
		const home = tempDir();
		claudeLogin(join(home, '.claude'), CLAUDE_A, { profileBeside: true });
		put(join(home, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: CLAUDE_B.user, organizationUuid: CLAUDE_B.org, emailAddress: CLAUDE_B.email } }));
		const ls = await createLogins({ procs: null, clock: fakeClock(T0), env: { HOME: home } }).scan();
		expect(by(ls, join(home, '.claude'))!.identity).toEqual({ provider: 'claude', user: CLAUDE_A.user, org: CLAUDE_A.org });
	});

	it('shows an API-key Codex home as a key login without identity', async () => {
		const home = tempDir();
		codexLogin(join(home, '.codex'), CODEX_A, { apiKey: true });
		const ls = await createLogins({ procs: null, clock: fakeClock(T0), env: { HOME: home } }).scan();
		expect(by(ls, join(home, '.codex'))).toMatchObject({ identity: null, login: 'key' });
		expect(JSON.stringify(ls)).not.toContain('SECRET');
	});

	it('caches a scan for 15 s and shares one in flight', async () => {
		const { procs, clock, logins } = setup();
		await Promise.all([logins.scan(), logins.scan()]);
		expect(procs.lists).toBe(1);
		clock.advance(10_000);
		await logins.scan();
		expect(procs.lists).toBe(1);
		clock.advance(6_000);
		await logins.scan();
		expect(procs.lists).toBe(2);
	});

	it('remembers a home after its process ends while its identity file is there', async () => {
		const { work, procs, clock, logins } = setup();
		await logins.scan();
		procs.procs = procs.procs.filter((p) => p.pid !== 11);
		clock.advance(20_000);
		expect(by(await logins.scan(), work)).toMatchObject({ pids: [], identity: { user: CLAUDE_B.user } });
		rmSync(work, { recursive: true });
		clock.advance(20_000);
		expect(by(await logins.scan(), work)).toBeUndefined();
	});

	it('moves changedAt when another account logs in at a home, and only then', async () => {
		const { home, clock, logins } = setup();
		const codexHome = join(home, '.codex');
		const mtime = statSync(join(codexHome, 'auth.json')).mtimeMs;
		expect(by(await logins.scan(), codexHome)!.changedAt).toBe(mtime);
		clock.advance(20_000);
		codexLogin(codexHome, CODEX_A, { lastRefresh: '2026-12-15T11:00:00Z' }); // a renewal: same account
		expect(by(await logins.scan(), codexHome)!.changedAt).toBe(mtime);
		clock.advance(20_000);
		codexLogin(codexHome, CODEX_B);
		expect(by(await logins.scan(), codexHome)!.changedAt).toBe(T0 + 40_000);
	});

	it('resolves a process to its login from its own environment, once per process', async () => {
		const { home, work, codexWork, procs, clock, logins } = setup();
		expect(await logins.ofProcess(10)).toEqual({ provider: 'claude', home: join(home, '.claude') });
		expect(await logins.ofProcess(11)).toEqual({ provider: 'claude', home: work });
		expect(await logins.ofProcess(12)).toEqual({ provider: 'codex', home: codexWork });
		expect(await logins.ofProcess(13)).toBeNull();
		expect(await logins.ofProcess(14)).toBeNull();
		expect(await logins.ofProcess(99)).toBeNull();
		// pid 11 reused by another process: resolved again once the process list is read again.
		clock.advance(16_000);
		procs.procs = procs.procs.map((p) => (p.pid === 11 ? { ...p, startedAt: 2, env: { HOME: home } } : p));
		expect(await logins.ofProcess(11)).toEqual({ provider: 'claude', home: join(home, '.claude') });
	});

	it('looks again for a process the cached list does not have, and a scan always reads the list fresh', async () => {
		const { work, procs, logins } = setup();
		await logins.ofProcess(10);
		expect(procs.lists).toBe(1);
		procs.procs = [...procs.procs, { pid: 20, name: 'claude', env: { CLAUDE_CONFIG_DIR: work } }];
		expect(await logins.ofProcess(20)).toEqual({ provider: 'claude', home: work });
		expect(procs.lists).toBe(2);
		await logins.scan();
		expect(procs.lists).toBe(3);
	});

	it('takes a failed process list as an empty one, and looks once more', async () => {
		const { home, work, procs, logins } = setup();
		const list = procs.list;
		let fails = 0;
		procs.list = () => (fails-- > 0 ? Promise.reject(new Error('ps timed out')) : list());
		fails = 2;
		expect(await logins.ofProcess(11)).toBeNull();
		fails = 1;
		expect((await logins.scan()).map((l) => l.home).sort()).toEqual([join(home, '.claude'), join(home, '.codex')]);
		fails = 1;
		expect(await logins.ofProcess(11)).toBeNull();
		expect(await logins.ofProcess(11)).toEqual({ provider: 'claude', home: work });
	});

	it('shares one scan between every process asked about in one tick', async () => {
		const { home, work, procs, clock, logins } = setup();
		const pids = Array.from({ length: 60 }, (_, i) => 100 + i);
		procs.procs = pids.map((pid) => ({ pid, name: 'claude', env: { HOME: home, CLAUDE_CONFIG_DIR: work } }));
		const ref = { provider: 'claude', home: work };
		expect(await Promise.all(pids.map((p) => logins.ofProcess(p)))).toEqual(pids.map(() => ref));
		expect(procs.lists).toBe(1);
		clock.advance(16_000);
		await Promise.all(pids.map((p) => logins.ofProcess(p)));
		expect(procs.lists).toBe(2);
		// Those the list does not have share the one scan more that they get.
		clock.advance(16_000);
		expect(await Promise.all([...pids, 901, 902, 903].map((p) => logins.ofProcess(p)))).toEqual([...pids.map(() => ref), null, null, null]);
		expect(procs.lists).toBe(4);
	});

	it('scans again for a process that started after the shared scan did', async () => {
		const { work, procs, logins } = setup();
		const answer = held(procs);
		const early = logins.ofProcess(11);
		await turn();
		procs.procs = [...procs.procs, { pid: 20, name: 'claude', env: { CLAUDE_CONFIG_DIR: work } }];
		const late = logins.ofProcess(20);
		await turn();
		expect(procs.lists).toBe(1);
		answer[0]!();
		expect(await early).toEqual({ provider: 'claude', home: work });
		await turn();
		expect(procs.lists).toBe(2);
		answer[1]!();
		expect(await late).toEqual({ provider: 'claude', home: work });
	});

	it('does not look for a missing process in a scan that was running before it was asked about', async () => {
		const { work, procs, logins } = setup();
		await logins.ofProcess(10); // a list to answer from
		const answer = held(procs);
		const scan = logins.scan();
		await turn();
		procs.procs = [...procs.procs, { pid: 20, name: 'claude', env: { CLAUDE_CONFIG_DIR: work } }];
		const late = logins.ofProcess(20);
		await turn();
		expect(procs.lists).toBe(3);
		for (const a of answer) a();
		expect(await late).toEqual({ provider: 'claude', home: work });
		expect(by(await scan, work)!.pids).toEqual([11]);
	});

	it('without a process table lists the default homes only', async () => {
		const { home } = setup();
		const ls = await createLogins({ procs: null, clock: fakeClock(T0), env: { HOME: home } }).scan();
		expect(ls.map((l) => l.home).sort()).toEqual([join(home, '.claude'), join(home, '.codex')]);
	});

	it('knows agents by name and by the script node runs', () => {
		expect(agentOf({ name: 'claude', argv0: '/usr/lib/claude-code/claude', argv: [] })).toBe('claude');
		expect(agentOf({ name: 'node', argv0: 'node', argv: ['node', '/x/node_modules/@anthropic-ai/claude-code/cli.js'] })).toBe('claude');
		expect(agentOf({ name: 'node', argv0: 'node', argv: ['node', '--no-warnings', '/x/bin/codex.js'] })).toBe('codex');
		expect(agentOf({ name: 'node', argv0: 'node', argv: ['node', 'server.js'] })).toBeNull();
		expect(agentOf({ name: 'bash', argv0: '/bin/bash', argv: ['/bin/bash', 'claude'] })).toBeNull();
	});
});

describe('ProcessTable adapters', () => {
	it('procfs reads pid, start, name, argv and environment', async () => {
		const root = tempDir('gjetr-proc-');
		put(join(root, 'stat'), 'cpu 1 2 3\nbtime 1765000000\n');
		const fields = Array.from({ length: 50 }, (_, i) => String(i));
		fields[18] = '12345'; // starttime: field 22, the 20th after the comm (state is the 1st)
		put(join(root, '42', 'stat'), `42 (claude (x)) S ${fields.slice(0).join(' ')}`);
		put(join(root, '42', 'cmdline'), '/usr/lib/claude-code/claude\0--resume\0abc\0');
		put(join(root, '42', 'environ'), 'HOME=/h\0CLAUDE_CONFIG_DIR=/h/p\0EMPTY=\0');
		put(join(root, 'self', 'stat'), 'x');
		const t = procfs(root);
		expect(await t.list()).toEqual([{ pid: 42, startedAt: 1765000000_000 + 123450, name: 'claude (x)', argv0: '/usr/lib/claude-code/claude', argv: ['/usr/lib/claude-code/claude', '--resume', 'abc'] }]);
		expect(await t.env(42)).toEqual({ HOME: '/h', CLAUDE_CONFIG_DIR: '/h/p', EMPTY: '' });
		expect(await t.env(43)).toBeNull();
	});

	it('procfs reads this machine', async () => {
		if (process.platform !== 'linux') return;
		const t = procfs();
		const me = (await t.list()).find((p) => p.pid === process.pid);
		// The runtime the tests run in: node, or bun (`bun --bun x vitest`).
		expect(me?.argv0).toMatch(/node|bun/);
		expect((await t.env(process.pid))?.HOME).toBe(process.env.HOME);
	});

	it('ps (macOS) lists processes and reads an environment from ps eww', async () => {
		const runs: string[][] = [];
		const out: Record<string, string> = {
			'-A': '  PID STARTED\n  501 Mon Dec 15 21:40:42 2026 /Applications/Claude Code/claude --resume x\n 7777 Tue Dec  2 08:01:00 2026 node /opt/codex/bin/codex.js\n',
			eww: '/usr/local/bin/claude --resume x HOME=/Users/u CLAUDE_CONFIG_DIR=/Users/u/My Profiles/work TERM=xterm\n',
			ww: '/usr/local/bin/claude --resume x\n',
		};
		const t = psTable(async (args) => {
			runs.push(args);
			return out[args[0]!]!;
		});
		const list = await t.list();
		expect(list.map((p) => [p.pid, p.name, p.startedAt > 0])).toEqual([[501, 'Claude', true], [7777, 'node', true]]);
		expect(list[1]!.argv).toEqual(['node', '/opt/codex/bin/codex.js']);
		expect(await t.env(501)).toEqual({ HOME: '/Users/u', CLAUDE_CONFIG_DIR: '/Users/u/My Profiles/work', TERM: 'xterm' });
		expect(runs.at(-2)).toEqual(['eww', '-o', 'args=', '-p', '501']);
	});

	it('ps lists this machine in the C locale', async () => {
		if (process.platform !== 'linux' && process.platform !== 'darwin') return;
		const me = (await psTable().list()).find((p) => p.pid === process.pid);
		expect(me?.startedAt).toBeGreaterThan(Date.parse('2020-01-01'));
		expect(Math.abs(me!.startedAt - (Date.now() - process.uptime() * 1000))).toBeLessThan(5_000);
	});

	it('parsePsEnv keeps values with spaces and reads nothing from an empty answer', () => {
		expect(parsePsEnv('cmd a b X=1 2 Y=3', 'cmd a b')).toEqual({ X: '1 2', Y: '3' });
		expect(parsePsEnv('', '')).toBeNull();
	});
});
