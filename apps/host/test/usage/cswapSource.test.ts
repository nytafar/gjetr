import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ReadError, type Sighting } from '@gjetr-live/usage';
import { describe, expect, it } from 'vitest';
import { cswapDataDir, cswapSource, parseCswapList, slotIds } from '../../src/usage/cswapSource.ts';
import { put, tempDir } from './homes.ts';

const fixture = (name: string) => readFileSync(join(import.meta.dirname, '../../../../fixtures/usage/cswap', name), 'utf8');
const LIST = fixture('list.json');
const U = (n: number) => `00000000-0000-4000-8000-0000000000b${n}`;
const O = (n: number) => `00000000-0000-4000-8000-0000000000a${n}`;

/** A cswap data dir: the slot index for slots 1–5 (slot 3 personal, no org), and profiles for some slots. */
function dataDir(profiles: Record<number, string> = {}, index?: unknown): string {
	const dir = tempDir('gjetr-cswap-');
	put(join(dir, 'sequence.json'), JSON.stringify(index ?? {
		activeAccountNumber: 2,
		sequence: [1, 2, 3, 4, 5],
		accounts: {
			1: { email: 'first-login', uuid: U(1), organizationUuid: O(1) },
			2: { email: 'second-login', uuid: U(2), organizationUuid: O(2), alias: 'work' },
			3: { email: 'third-login', uuid: U(3), organizationUuid: '' },
			4: { email: 'fourth-login', uuid: U(4), organizationUuid: O(4) },
			5: { email: 'fifth-login', uuid: U(5), organizationUuid: O(5) },
		},
	}));
	for (const [n, user] of Object.entries(profiles)) put(join(dir, 'sessions', `${n}-slot_test`, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: user, organizationUuid: O(Number(n)) } }));
	return dir;
}

async function list(dir: string): Promise<Sighting[]> {
	return parseCswapList(LIST, await slotIds(dir));
}

describe('cswapSource: mapping a row', () => {
	it('maps windows, plan, label, default, blocked and ownership', async () => {
		const rows = await list(dataDir({ 2: U(2) }));
		const [one, two, three, four, five] = rows;
		expect(two).toEqual({
			identity: { provider: 'claude', user: U(2), org: O(2) },
			provider: 'claude', local: 'slot 2', label: 'work', plan: 'Team', isDefault: true, login: 'ok', owned: true,
			windows: [
				{ id: '5h', usedPercent: 16, windowMins: 300, resetsAt: Date.parse('2026-12-15T21:59:59.993Z'), asOf: Date.parse('2026-12-15T20:39:52Z') },
				{ id: '7d', usedPercent: 19, windowMins: 10_080, resetsAt: Date.parse('2026-12-19T02:59:59.993Z'), asOf: Date.parse('2026-12-15T20:39:52Z') },
				{ id: 'model:fable', label: 'Fable', usedPercent: 21, resetsAt: Date.parse('2026-12-19T02:59:59.993Z'), asOf: Date.parse('2026-12-15T20:39:52Z') },
			],
			blocked: false,
		});
		// relogin, with its last good figures at their own age; no `blocked` from old figures.
		expect(one).toMatchObject({ identity: { user: U(1) }, login: 'relogin', label: 'first-login', isDefault: false, owned: true });
		expect(one!.windows!.map((w) => [w.id, w.usedPercent, w.asOf])).toEqual([
			['5h', 25, Date.parse('2026-12-10T21:30:46Z')], ['7d', 58, Date.parse('2026-12-10T21:30:46Z')], ['model:fable', 32, Date.parse('2026-12-10T21:30:46Z')],
		]);
		expect(one!.blocked).toBeUndefined();
		// at its limit: usableAt; spend as credits; a personal account has no org.
		expect(three).toMatchObject({ identity: { provider: 'claude', user: U(3) }, label: 'private', plan: 'Pro', blocked: { usableAt: Date.parse('2026-12-15T22:00:00Z'), by: 'limit' } });
		expect(three!.identity).not.toHaveProperty('org');
		expect(three!.credits).toEqual({ usedPercent: 25, balance: '12.5/50 USD', resetsAt: Date.parse('2027-01-01T00:00:00Z') });
		// cswap's own read failing: its error and retry time.
		expect(four).toMatchObject({ login: 'ok', failing: { kind: 'rate-limited', retryAt: Date.parse('2026-12-15T21:10:00Z') } });
		expect(four!.windows).toBeUndefined();
		// an API-key login is not cswap's to poll.
		expect(five).toMatchObject({ login: 'key', owned: false });
	});

	it('proves a row only when the slot index has it and agrees with its organisation', async () => {
		const dir = dataDir({}, { accounts: { 1: { uuid: U(1), organizationUuid: O(9) }, 2: { uuid: U(2), organizationUuid: O(2) } } });
		const rows = await list(dir);
		expect(rows[0]!.identity).toBeNull(); // the index names another organisation
		expect(rows[1]!.identity).toEqual({ provider: 'claude', user: U(2), org: O(2) });
		expect(rows[2]!.identity).toBeNull(); // not in the index
	});

	it('does not prove a row whose slot profile names another account', async () => {
		const rows = await list(dataDir({ 1: U(7), 2: U(2) }));
		expect(rows[0]!.identity).toBeNull();
		expect(rows[0]!.local).toBe('slot 1');
		expect(rows[1]!.identity).toEqual({ provider: 'claude', user: U(2), org: O(2) });
	});

	it('takes the organisation from the slot profile when cswap stored none in the index', async () => {
		const dir = dataDir();
		put(join(dir, 'sessions', '3-slot_test', '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: U(3), organizationUuid: O(3) } }));
		const rows = await list(dir);
		expect(rows[2]!.identity).toEqual({ provider: 'claude', user: U(3), org: O(3) });
	});

	it('proves no row when the index is missing or does not parse', async () => {
		const none = tempDir('gjetr-cswap-');
		expect((await list(none)).every((r) => r.identity === null)).toBe(true);
		const bad = tempDir('gjetr-cswap-');
		put(join(bad, 'sequence.json'), '{ not json');
		expect((await list(bad)).every((r) => r.identity === null)).toBe(true);
	});

	it('refuses another schema and turns an error envelope into a failed read', () => {
		expect(() => parseCswapList(fixture('schema2.json'), null)).toThrow(expect.objectContaining({ kind: 'unsupported' }));
		expect(() => parseCswapList(fixture('error.json'), null)).toThrow(expect.objectContaining({ kind: 'unavailable', message: expect.stringContaining('LockTimeout') }));
		expect(() => parseCswapList('Traceback', null)).toThrow(ReadError);
	});
});

describe('cswapSource: running cswap', () => {
	const signal = new AbortController().signal;

	it('offers one delegated read when cswap is there, and is absent when not', async () => {
		expect(await cswapSource({ present: async () => true, dataDir: dataDir() }).discover()).toEqual({ sightings: [], offers: [{ key: 'list', pace: 'delegated' }] });
		expect(await cswapSource({ present: async () => false }).discover()).toMatchObject({ absent: true });
		expect(cswapSource().owns).toEqual(['claude']);
	});

	it('runs exactly `cswap list --json`, outside any session profile, with CONTAINER=1 as root', async () => {
		const calls: Array<{ args: string[]; env: NodeJS.ProcessEnv }> = [];
		const run = async (args: string[], env: NodeJS.ProcessEnv) => (calls.push({ args, env }), LIST);
		const env = { PATH: '/bin', HOME: '/h', CLAUDE_CONFIG_DIR: '/h/profile' };
		await cswapSource({ run, env, uid: 1000, dataDir: dataDir() }).read({ key: 'list', pace: 'delegated' }, signal);
		await cswapSource({ run, env, uid: 0, dataDir: dataDir() }).read({ key: 'list', pace: 'delegated' }, signal);
		expect(calls.map((c) => c.args)).toEqual([['list', '--json'], ['list', '--json']]);
		expect(calls[0]!.env.CLAUDE_CONFIG_DIR).toBeUndefined();
		expect(calls[0]!.env.CONTAINER).toBeUndefined();
		expect(calls[1]!.env.CONTAINER).toBe('1');
	});

	it('reads the envelope cswap prints when it exits non-zero', async () => {
		const run = async () => {
			throw Object.assign(new Error('Command failed'), { code: 1, stdout: fixture('error.json') });
		};
		await expect(cswapSource({ run, dataDir: dataDir() }).read({ key: 'list', pace: 'delegated' }, signal)).rejects.toMatchObject({ kind: 'unavailable', message: expect.stringContaining('another cswap holds the lock') });
		const gone = async () => {
			throw Object.assign(new Error('spawn cswap ENOENT'), { code: 'ENOENT' });
		};
		await expect(cswapSource({ run: gone, dataDir: dataDir() }).read({ key: 'list', pace: 'delegated' }, signal)).rejects.toMatchObject({ kind: 'unavailable' });
	});

	it("names no path into cswap's stored logins or its usage cache", () => {
		const src = readFileSync(join(import.meta.dirname, '../../src/usage/cswapSource.ts'), 'utf8').replace(/^\s*(\/\/|\*).*$/gm, '');
		expect(src).not.toMatch(/['"`/](credentials|cache)['"`/]/);
	});

	it('finds the data dir where cswap keeps it', () => {
		expect(cswapDataDir({ HOME: '/h' }, 'linux')).toBe('/h/.local/share/claude-swap');
		expect(cswapDataDir({ HOME: '/h', XDG_DATA_HOME: '/d' }, 'linux')).toBe('/d/claude-swap');
		expect(cswapDataDir({ HOME: '/h', XDG_DATA_HOME: 'relative' }, 'linux')).toBe('/h/.local/share/claude-swap');
		expect(cswapDataDir({ HOME: '/h' }, 'darwin')).toBe('/h/.claude-swap-backup');
	});
});
