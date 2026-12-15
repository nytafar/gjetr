import { chmodSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeClock } from '@gjetr-live/protocol';
import { accountId, createUsage, ReadError, type Identity, type Sighting, type UsageAccount } from '@gjetr-live/usage';
import { fakeSource, memoryStore } from '@gjetr-live/usage/testing';
import type { FakeClock } from '@gjetr-live/protocol';
import { describe, expect, it } from 'vitest';
import { claudeSource, keychainStamp, OAUTH_BETA, parseSpool, retryAfterMs, USAGE_URL, usageSighting, type Keychain } from '../../src/usage/claudeSource.ts';
import type { Login } from '../../src/usage/logins.ts';
import { CLAUDE_A, CLAUDE_B, claudeLogin, put, SECRETS, tempDir } from './homes.ts';

const NOW = Date.parse('2026-12-15T21:00:00Z');
const HOUR = 3_600_000;
const fixture = (p: string) => readFileSync(join(import.meta.dirname, '../../../../fixtures/usage', p), 'utf8');
const A: Identity = { provider: 'claude', user: CLAUDE_A.user, org: CLAUDE_A.org };
const B: Identity = { provider: 'claude', user: CLAUDE_B.user, org: CLAUDE_B.org };
const signal = new AbortController().signal;

function login(home: string, identity: Identity | null, more: Partial<Login> = {}): Login {
	return { provider: 'claude', home, identity, login: identity ? 'ok' : 'none', pids: [], isDefault: false, changedAt: NOW - 24 * HOUR, ...more };
}

/** A Claude config dir with a stored token that is current (unlike homes.ts's, which has expired). */
function creds(home: string, who: typeof CLAUDE_A, more: Record<string, unknown> = {}): void {
	put(join(home, '.credentials.json'), JSON.stringify({
		claudeAiOauth: { accessToken: SECRETS[0], ['refresh' + 'Token']: SECRETS[1], expiresAt: NOW + 12 * HOUR, scopes: ['user:inference', 'user:profile'], subscriptionType: 'max', accountUuid: who.user, organizationUuid: who.org, ...more },
	}));
}

/** A fetch that answers from a list and records each request. Fails the test when called past its answers. */
function fetcher(...answers: Array<Response | Error>) {
	const calls: Array<{ url: string; headers: Record<string, string> }> = [];
	const fn = (async (url: string | URL, init?: RequestInit) => {
		calls.push({ url: String(url), headers: { ...(init?.headers as Record<string, string>) } });
		const a = answers.shift();
		if (!a) throw new Error('unexpected fetch');
		if (a instanceof Error) throw a;
		return a;
	}) as typeof fetch;
	return { fn, calls };
}

/** Moves the fake clock in steps, letting real file reads finish between them. */
async function advance(clock: FakeClock, ms: number, step: number): Promise<void> {
	for (let left = ms; left >= 0; left -= step) {
		await new Promise((ok) => setTimeout(ok, 3));
		clock.advance(Math.min(step, Math.max(left, 0)));
	}
	await new Promise((ok) => setTimeout(ok, 3));
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const never = (() => {
	throw new Error('fetch must not be called');
}) as unknown as typeof fetch;

function spoolFile(dir: string, name: string, configDir: string, writtenAt: number, statusline: string): void {
	put(join(dir, name), `${configDir}\n${Math.floor(writtenAt / 1000)}\n${statusline}`);
}

describe('claudeSource: discover', () => {
	it('shows every Claude login with where it runs, and with cswap present nothing that would overwrite its rows', async () => {
		const logins = [login('/h/.claude', A, { isDefault: true, pids: [1, 2], label: 'a@test.invalid', plan: 'max' }), login('/h/none', null), login('/h/.codex', null, { provider: 'codex', login: 'key' })];
		const d = await claudeSource({ logins: { scan: async () => logins }, clock: fakeClock(NOW), spoolDir: tempDir(), direct: async () => false, fetch: never }).discover();
		expect(d.sightings).toEqual([{ identity: A, provider: 'claude', local: '/h/.claude', home: '/h/.claude', isDefault: true, running: 2 }]);
		expect(d.offers).toEqual([]);
	});

	it('without cswap: labels and plans the logins, and offers one direct read per account, busy home first', async () => {
		const root = tempDir();
		const quiet = join(root, 'quiet');
		const busy = join(root, 'busy');
		const other = join(root, 'other');
		creds(quiet, CLAUDE_A);
		creds(busy, CLAUDE_A);
		creds(other, CLAUDE_B);
		const logins = [login(quiet, A, { label: 'a@test.invalid', plan: 'max' }), login(busy, A, { pids: [7] }), login(other, B)];
		const d = await claudeSource({ logins: { scan: async () => logins }, clock: fakeClock(NOW), spoolDir: tempDir(), direct: async () => true, fetch: never, platform: 'linux' }).discover();
		expect(d.sightings[0]).toEqual({ identity: A, provider: 'claude', local: quiet, home: quiet, isDefault: false, running: 0, label: 'a@test.invalid', plan: 'max', login: 'ok' });
		expect(d.offers).toEqual([
			{ key: `direct:${busy}`, pace: 'spending', spends: A, marker: `expires:${NOW + 12 * HOUR}` },
			{ key: `direct:${other}`, pace: 'spending', spends: B, marker: `expires:${NOW + 12 * HOUR}` },
		]);
	});

	it('by default the direct read is off while a cswap is on PATH, and on without one', async () => {
		const home = join(tempDir(), 'h');
		creds(home, CLAUDE_A);
		const bin = tempDir();
		put(join(bin, 'cswap'), '#!/bin/sh\nexit 1\n');
		chmodSync(join(bin, 'cswap'), 0o755);
		const logins = [login(home, A, { label: 'a@test.invalid' })];
		const make = (PATH: string) => claudeSource({ logins: { scan: async () => logins }, clock: fakeClock(NOW), spoolDir: tempDir(), env: { PATH }, fetch: never, platform: 'linux' });
		const withCswap = await make(`${tempDir()}:${bin}`).discover();
		expect(withCswap.offers).toEqual([]);
		expect(withCswap.sightings[0]!.label).toBeUndefined();
		const without = await make(tempDir()).discover();
		expect(without.offers).toEqual([{ key: `direct:${home}`, pace: 'spending', spends: A, marker: `expires:${NOW + 12 * HOUR}` }]);
		expect(without.sightings[0]!.label).toBe('a@test.invalid');
	});

	it('offers no direct read for an expired token, one without the profile scope, an API login, or credentials of another account', async () => {
		const root = tempDir();
		const cases: Array<[string, Record<string, unknown>, Identity]> = [
			['expired', { expiresAt: NOW - 1 }, A],
			['scope', { scopes: ['user:inference'] }, A],
			['api', { subscriptionType: undefined }, A],
			['moved', {}, B], // the login was seen as B; the credential file, which the token is in, now says A
		];
		const logins = cases.map(([name, more, id]) => {
			creds(join(root, name), CLAUDE_A, more);
			return login(join(root, name), id);
		});
		const d = await claudeSource({ logins: { scan: async () => logins }, clock: fakeClock(NOW), spoolDir: tempDir(), direct: async () => true, fetch: never, platform: 'linux' }).discover();
		expect(d.offers).toEqual([]);
	});

	it('offers the statusline read only while the spool has files', async () => {
		const spool = tempDir();
		const src = claudeSource({ logins: { scan: async () => [] }, clock: fakeClock(NOW), spoolDir: spool, direct: async () => false, fetch: never });
		expect((await src.discover()).offers).toEqual([]);
		put(join(spool, '.123.99'), 'a temp file');
		expect((await src.discover()).offers).toEqual([]);
		spoolFile(spool, '123', '/h/.claude', NOW, '{}');
		expect((await src.discover()).offers).toEqual([{ key: 'statusline', pace: 'local' }]);
	});

	it('macOS: offers the default home when its token is in the Keychain, and asks the Keychain only at read time', async () => {
		const root = tempDir();
		const home = join(root, '.claude');
		claudeLogin(home, CLAUDE_A, { keychain: true, profileBeside: true });
		const other = join(root, 'profile');
		claudeLogin(other, CLAUDE_B, { keychain: true });
		let asked = 0;
		const keychain: Keychain = {
			read: async () => {
				asked++;
				return JSON.stringify({ claudeAiOauth: { accessToken: SECRETS[0], expiresAt: NOW + HOUR, scopes: ['user:profile'], subscriptionType: 'max' } });
			},
			stamp: async () => '20261215200000Z',
		};
		const logins = [login(home, A, { isDefault: true }), login(other, B)];
		const f = fetcher(json(JSON.parse(fixture('claude/usage.json'))));
		const src = claudeSource({ logins: { scan: async () => logins }, clock: fakeClock(NOW), spoolDir: tempDir(), direct: async () => true, fetch: f.fn, platform: 'darwin', keychain });
		const d = await src.discover();
		expect(d.offers).toEqual([{ key: `direct:${home}`, pace: 'spending', spends: A, marker: 'keychain:20261215200000Z' }]);
		expect(asked).toBe(0);
		const [s] = await src.read(d.offers[0]!, signal);
		expect(asked).toBe(1);
		expect(f.calls[0]!.headers.Authorization).toBe(`Bearer ${SECRETS[0]}`);
		expect(s!.identity).toEqual(A);
		// Linux never asks a Keychain.
		expect((await claudeSource({ logins: { scan: async () => logins }, clock: fakeClock(NOW), spoolDir: tempDir(), direct: async () => true, fetch: never, platform: 'linux', keychain }).discover()).offers).toEqual([]);
	});

	it('macOS: a Keychain item of another account than the profile names is not read', async () => {
		const home = join(tempDir(), '.claude');
		claudeLogin(home, CLAUDE_A, { keychain: true, profileBeside: true });
		const keychain: Keychain = { read: async () => JSON.stringify({ claudeAiOauth: { accessToken: SECRETS[0], expiresAt: NOW + HOUR, accountUuid: CLAUDE_B.user, organizationUuid: CLAUDE_B.org } }), stamp: async () => null };
		const src = claudeSource({ logins: { scan: async () => [login(home, A, { isDefault: true })] }, clock: fakeClock(NOW), spoolDir: tempDir(), direct: async () => true, fetch: never, platform: 'darwin', keychain });
		const d = await src.discover();
		await expect(src.read(d.offers[0]!, signal)).rejects.toMatchObject({ kind: 'unavailable', message: expect.stringMatching(/another account/) });
	});
});

describe('claudeSource: the direct read', () => {
	async function offered(answers: Array<Response | Error>) {
		const home = join(tempDir(), 'h');
		creds(home, CLAUDE_A);
		const f = fetcher(...answers);
		const clock = fakeClock(NOW);
		const src = claudeSource({ logins: { scan: async () => [login(home, A)] }, clock, spoolDir: tempDir(), direct: async () => true, fetch: f.fn, platform: 'linux' });
		const d = await src.discover();
		return { src, offer: d.offers[0]!, f, home };
	}

	it('sends one GET with the stored token and the beta header, and maps the answer as cswap does', async () => {
		const { src, offer, f, home } = await offered([json(JSON.parse(fixture('claude/usage.json')))]);
		const out = await src.read(offer, signal);
		expect(f.calls).toEqual([{ url: USAGE_URL, headers: { Authorization: `Bearer ${SECRETS[0]}`, 'anthropic-beta': OAUTH_BETA, Accept: 'application/json', 'User-Agent': 'gjetr-live' } }]);
		expect(out).toEqual([{
			identity: A, provider: 'claude', local: home, home,
			windows: [
				{ id: '5h', usedPercent: 37, asOf: NOW, windowMins: 300, resetsAt: Date.parse('2026-12-15T23:00:00Z') },
				{ id: '7d', usedPercent: 61.5, asOf: NOW, windowMins: 10_080, resetsAt: Date.parse('2026-12-19T08:00:00Z') },
				{ id: 'model:fable', label: 'Fable', usedPercent: 12, asOf: NOW, resetsAt: Date.parse('2026-12-19T08:00:00Z') },
			],
			credits: { usedPercent: 25, balance: '12.5/50 USD' },
		}]);
	});

	it('401 is login, 429 is rate-limited with Retry-After, anything else unavailable; never a second request, never the token in a message', async () => {
		const cases: Array<[Response | Error, Partial<ReadError>]> = [
			[json({ error: 'x' }, 401), { kind: 'login' }],
			[json({}, 429, { 'retry-after': '120' }), { kind: 'rate-limited', retryAfterMs: 120_000 }],
			[json({}, 500), { kind: 'unavailable' }],
			[new Response('<html>', { status: 200 }), { kind: 'unavailable' }],
			[new TypeError('fetch failed'), { kind: 'unavailable' }],
		];
		for (const [answer, want] of cases) {
			const { src, offer, f } = await offered([answer]);
			const e = await src.read(offer, signal).then(() => null, (x: unknown) => x as ReadError);
			expect(e).toBeInstanceOf(ReadError);
			expect(e).toMatchObject(want);
			expect(f.calls).toHaveLength(1);
			for (const s of SECRETS) expect(e!.message).not.toContain(s);
		}
	});

	it('does not send when the login in the home changed since discover, or the token expired since', async () => {
		const { src, offer, f, home } = await offered([]);
		creds(home, CLAUDE_B);
		await expect(src.read(offer, signal)).rejects.toMatchObject({ kind: 'unavailable', message: expect.stringMatching(/another account/) });
		creds(home, CLAUDE_A, { expiresAt: NOW - 1 });
		await expect(src.read(offer, signal)).rejects.toMatchObject({ kind: 'unavailable', message: expect.stringMatching(/expired/) });
		expect(f.calls).toEqual([]);
	});

	it('retryAfterMs reads seconds and HTTP dates', () => {
		expect(retryAfterMs('30', NOW)).toBe(30_000);
		expect(retryAfterMs(new Date(NOW + 90_000).toUTCString(), NOW)).toBe(90_000);
		expect(retryAfterMs(null, NOW)).toBeUndefined();
		expect(retryAfterMs('soon', NOW)).toBeUndefined();
	});

	it('usageSighting: a null utilization is a window without a figure; a missing window is none; no extra usage is no credits', () => {
		const s = usageSighting({ home: '/h' }, A, { five_hour: null, seven_day: { utilization: null, resets_at: null }, extra_usage: { is_enabled: false } }, NOW);
		expect(s.windows).toEqual([{ id: '7d', usedPercent: null, asOf: NOW, windowMins: 10_080 }]);
		expect(s.credits).toBeUndefined();
	});
});

describe('claudeSource: the statusline spool', () => {
	const MAX = fixture('statusline/max.json');
	const FIVE_RESET = 1797382800_000;

	function setup(logins: Login[]) {
		const spool = tempDir();
		const clock = fakeClock(NOW);
		const src = claudeSource({ logins: { scan: async () => logins }, clock, spoolDir: spool, direct: async () => false, fetch: never });
		return { spool, clock, src, read: async () => { await src.discover(); return src.read({ key: 'statusline', pace: 'local' }, signal); } };
	}

	it('maps rate_limits to 5h and 7d for the login in that dir, as of when the file was written', async () => {
		const t = setup([login('/h/.claude', A)]);
		spoolFile(t.spool, '1', '/h/.claude/', NOW - 60_000, MAX);
		expect(await t.read()).toEqual([{
			identity: A, provider: 'claude', local: '/h/.claude', home: '/h/.claude',
			windows: [
				{ id: '5h', usedPercent: 23.5, windowMins: 300, resetsAt: FIVE_RESET, asOf: NOW - 60_000 },
				{ id: '7d', usedPercent: 41.2, windowMins: 10_080, resetsAt: 1797667200_000, asOf: NOW - 60_000 },
			],
		}]);
	});

	it('takes a reading only when its numbers change, with the time of the change as asOf', async () => {
		const t = setup([login('/h/.claude', A)]);
		spoolFile(t.spool, '1', '/h/.claude', NOW - 60_000, MAX);
		expect(await t.read()).toHaveLength(1);
		// The session re-prints what it last saw: nothing new.
		spoolFile(t.spool, '1', '/h/.claude', NOW, MAX);
		expect(await t.read()).toEqual([]);
		spoolFile(t.spool, '1', '/h/.claude', NOW + 10_000, MAX.replace('23.5', '24'));
		const [s] = await t.read();
		expect(s!.windows!.map((w) => [w.id, w.usedPercent, w.asOf])).toEqual([['5h', 24, NOW + 10_000], ['7d', 41.2, NOW + 10_000]]);
	});

	it('drops a reading written before the login in its dir last changed, one from a dir with no proven login, and one without limits', async () => {
		const t = setup([login('/h/switched', A, { changedAt: NOW - 1000 }), login('/h/none', null), login('/h/fresh', B)]);
		spoolFile(t.spool, '1', '/h/switched', NOW - 60_000, MAX);
		spoolFile(t.spool, '2', '/h/none', NOW, MAX);
		spoolFile(t.spool, '3', '/h/unknown', NOW, MAX);
		spoolFile(t.spool, '4', '/h/fresh', NOW, fixture('statusline/no-limits.json'));
		spoolFile(t.spool, '5', '/h/fresh', NOW, 'not json');
		expect(await t.read()).toEqual([]);
	});

	it('leaves out a window that has reset, and deletes a file whose windows have all reset or that is over 8 days old', async () => {
		const t = setup([login('/h/.claude', A), login('/h/old', B)]);
		spoolFile(t.spool, '1', '/h/.claude', NOW - 6 * HOUR, MAX);
		spoolFile(t.spool, '2', '/h/old', NOW - 9 * 24 * HOUR, fixture('statusline/no-limits.json'));
		t.clock.advance(FIVE_RESET - NOW + 1);
		const [s] = await t.read();
		expect(s!.windows!.map((w) => w.id)).toEqual(['7d']);
		expect(existsSync(join(t.spool, '2'))).toBe(false);
		t.clock.advance(4 * 24 * HOUR);
		expect(await t.read()).toEqual([]);
		expect(existsSync(join(t.spool, '1'))).toBe(false);
	});

	it('parseSpool wants a dir, an epoch and JSON', () => {
		expect(parseSpool('relative\n1\n{}')).toBeNull();
		expect(parseSpool('/h\nnope\n{}')).toBeNull();
		expect(parseSpool('/h\n1')).toBeNull();
		expect(parseSpool('/h\n1\n{}')).toEqual({ dir: '/h', writtenAt: 1000, key: '[]', windows: [] });
	});
});

describe('claudeSource in the ledger', () => {
	it('never reads an account directly while cswap owns it, and reads one cswap does not have', async () => {
		const root = tempDir();
		const owned = join(root, 'owned');
		const free = join(root, 'free');
		creds(owned, CLAUDE_A);
		creds(free, CLAUDE_B, { accessToken: 'SECRET-ACCESS-B' });
		const clock = fakeClock(NOW);
		const f = fetcher(...Array.from({ length: 50 }, () => json(JSON.parse(fixture('claude/usage.json')))));
		const cswap = fakeSource('cswap', { offers: [{ key: 'list', pace: 'delegated' }] }, { list: [{ identity: A, provider: 'claude', owned: true, local: 'slot 1' }] as Sighting[] }, ['claude']);
		const src = claudeSource({ logins: { scan: async () => [login(owned, A, { pids: [1] }), login(free, B, { pids: [2] })] }, clock, spoolDir: tempDir(), direct: async () => true, fetch: f.fn, platform: 'linux' });
		const usage = createUsage({ sources: [cswap.source, src], store: memoryStore(), clock, policy: { jitter: 0 } });
		let accounts: UsageAccount[] = [];
		usage.watch((b) => (accounts = b.accounts));
		await advance(clock, HOUR, 15_000);
		await usage.close();
		expect(f.calls.length).toBeGreaterThan(0);
		expect(f.calls.length).toBeLessThanOrEqual(20); // a busy account: at most one read per 3 min
		expect(f.calls.every((c) => c.headers.Authorization === 'Bearer SECRET-ACCESS-B')).toBe(true);
		const of = (id: Identity) => accounts.find((a) => a.id === accountId(id));
		expect([of(A)?.running, of(A)?.windows.length]).toEqual([1, 0]);
		expect([of(B)?.running, of(B)?.windows.length]).toEqual([1, 3]);
	});

	it('after a 401 it reads again only once the stored login is renewed, and then once', async () => {
		const home = join(tempDir(), 'h');
		creds(home, CLAUDE_A);
		const clock = fakeClock(NOW);
		const f = fetcher(json({}, 401), ...Array.from({ length: 20 }, () => json(JSON.parse(fixture('claude/usage.json')))));
		const src = claudeSource({ logins: { scan: async () => [login(home, A)] }, clock, spoolDir: tempDir(), direct: async () => true, fetch: f.fn, platform: 'linux' });
		const usage = createUsage({ sources: [src], store: memoryStore(), clock, policy: { jitter: 0 } });
		usage.watch(() => {});
		await advance(clock, 40 * 60_000, 10_000);
		expect(f.calls).toHaveLength(1);
		// Claude Code renews the token: same account, a new expiry.
		creds(home, CLAUDE_A, { expiresAt: NOW + 20 * HOUR, accessToken: 'SECRET-ACCESS-RENEWED' });
		await advance(clock, 10 * 60_000, 10_000);
		await usage.close();
		expect(f.calls.map((c) => c.headers.Authorization)).toEqual([`Bearer ${SECRETS[0]}`, 'Bearer SECRET-ACCESS-RENEWED']);
	});

	it('keychainStamp reads the modification date from the attributes', () => {
		expect(keychainStamp('    "mdat"<timedate>=0x32303236  "20261215213000Z\\000"\n')).toBe('20261215213000Z');
		expect(keychainStamp('nothing')).toBeNull();
	});

	it('a 429 is kept: the next read waits past Retry-After', async () => {
		const home = join(tempDir(), 'h');
		creds(home, CLAUDE_A);
		const clock = fakeClock(NOW);
		const f = fetcher(json({}, 429, { 'retry-after': '600' }), ...Array.from({ length: 20 }, () => json(JSON.parse(fixture('claude/usage.json')))));
		const src = claudeSource({ logins: { scan: async () => [login(home, A, { pids: [1] })] }, clock, spoolDir: tempDir(), direct: async () => true, fetch: f.fn, platform: 'linux' });
		const usage = createUsage({ sources: [src], store: memoryStore(), clock, policy: { jitter: 0 } });
		usage.watch(() => {});
		await advance(clock, 20 * 60_000, 10_000);
		await usage.close();
		expect(f.calls).toHaveLength(1);
	});
});

describe('claudeSource: nothing secret leaves it', () => {
	it('no sighting or offer carries a token', async () => {
		const home = join(tempDir(), 'h');
		creds(home, CLAUDE_A);
		const spool = tempDir();
		spoolFile(spool, '1', home, NOW, readFileSync(join(import.meta.dirname, '../../../../fixtures/usage/statusline/max.json'), 'utf8'));
		const src = claudeSource({ logins: { scan: async () => [login(home, A)] }, clock: fakeClock(NOW), spoolDir: spool, direct: async () => true, fetch: fetcher(json(JSON.parse(fixture('claude/usage.json')))).fn, platform: 'linux' });
		const d = await src.discover();
		const reads = await Promise.all(d.offers.map((o) => src.read(o, signal)));
		const text = JSON.stringify([d, reads]);
		for (const s of SECRETS) expect(text).not.toContain(s);
	});
});
