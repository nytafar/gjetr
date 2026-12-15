import { appendFileSync, chmodSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { connectAppServer, type AppServer } from '@gjetr-live/codex';
import { fakeAppServer, type FakeAppServer } from '@gjetr-live/codex/testing';
import { fakeClock } from '@gjetr-live/protocol';
import { createUsage, type Identity, type ReadOffer, type Sighting } from '@gjetr-live/usage';
import { advance, memoryStore } from '@gjetr-live/usage/testing';
import { describe, expect, it } from 'vitest';
import { codexSource, probeHomes, realCodex, type Probe } from '../../src/usage/codexSource.ts';
import type { Login } from '../../src/usage/logins.ts';
import { put, tempDir } from './homes.ts';

const NOW = Date.parse('2026-12-15T21:00:00Z');
const DAY = 86_400_000;
const rollout = (name: string) => readFileSync(join(import.meta.dirname, '../../../../fixtures/usage/rollout', name), 'utf8');
const A: Identity = { provider: 'codex', user: 'user-a', org: 'acct-a' };
const B: Identity = { provider: 'codex', user: 'user-b', org: 'acct-b' };
const signal = new AbortController().signal;

function login(home: string, identity: Identity | null, more: Partial<Login> = {}): Login {
	return { provider: 'codex', home, identity, login: identity ? 'ok' : 'key', pids: [], isDefault: false, changedAt: NOW - 10 * DAY, refreshedAt: NOW - DAY, ...more };
}

/** A rollout folder for the clock's day (UTC). */
function sessions(home: string): string {
	return join(home, 'sessions', '2026', '12', '15');
}

/** A probe answered by fakeCodex, one fake per probe; records the homes probed and whether each was closed. */
function probes(answer: Record<string, unknown> | ((home: string) => Record<string, unknown>)) {
	const clock = fakeClock(NOW);
	const started: Array<{ home: string; fake: FakeAppServer; closed: boolean }> = [];
	const probe: Probe = async (home) => {
		const fake = fakeAppServer({ rateLimits: typeof answer === 'function' ? answer(home) : answer });
		const rec = { home, fake, closed: false };
		started.push(rec);
		const server = await connectAppServer(() => fake.open(), { client: { name: 't', version: '0' }, clock });
		server.onEnd(() => (rec.closed = true));
		return server;
	};
	return { probe, started };
}

const READ = {
	accountId: 'acct-a',
	ordinaryUsageAllowed: true,
	rateLimits: {
		limitId: 'codex', limitName: null,
		primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1797379048 },
		secondary: { usedPercent: 7, windowDurationMins: 10080, resetsAt: 1797965848 },
		credits: { hasCredits: true, unlimited: false, balance: '12.50' },
		spendControlReached: false, planType: 'plus', rateLimitReachedType: null,
	},
	rateLimitsByLimitId: {
		codex: { limitId: 'codex', primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1797379048 } },
		'codex-spark': { limitId: 'codex-spark', limitName: 'Spark', primary: { usedPercent: 3, windowDurationMins: 300, resetsAt: 1797379048 } },
	},
};

describe('codexSource: discover', () => {
	it('shows every Codex login and offers rollouts and one limits read per ChatGPT login', async () => {
		const logins = [login('/h/.codex', A, { isDefault: true, pids: [1, 2], label: 'a@test.invalid', plan: 'plus' }), login('/h/key', null), login('/h/claude', null, { provider: 'claude' })];
		const { probe } = probes(READ);
		const d = await codexSource({ logins: { scan: async () => logins }, clock: fakeClock(NOW), probe }).discover();
		expect(d.sightings).toEqual([
			{ identity: A, provider: 'codex', local: '/h/.codex', home: '/h/.codex', label: 'a@test.invalid', plan: 'plus', login: 'ok', isDefault: true, running: 2 },
			{ identity: null, provider: 'codex', local: '/h/key', home: '/h/key', login: 'key', isDefault: false, running: 0 },
		]);
		expect(d.offers).toEqual([{ key: 'rollouts', pace: 'local' }, { key: 'limits:/h/.codex', pace: 'spending', spends: A }]);
	});

	it('makes no limits offer without probes, except for the home with a server of its own', async () => {
		const logins = [login('/h/.codex', A), login('/h/other', B)];
		const server = { ended: false, on: () => () => {} } as unknown as AppServer;
		const d = await codexSource({ logins: { scan: async () => logins }, clock: fakeClock(NOW), probe: null, own: { home: '/h/.codex', server: () => server } }).discover();
		expect(d.offers.map((o) => o.key)).toEqual(['rollouts', 'limits:/h/.codex']);
	});

	it('probes one home per login, and never one whose token Codex would renew while a sibling shares it', () => {
		const busy = login('/h/busy', A, { pids: [5], refreshedAt: NOW - 2 * DAY });
		const idle = login('/h/idle', A, { refreshedAt: NOW - DAY });
		expect(probeHomes([idle, busy], NOW, undefined, true).map((l) => l.home)).toEqual(['/h/busy']);
		expect(probeHomes([login('/h/x', A, { refreshedAt: NOW - 3 * DAY }), login('/h/y', A, { refreshedAt: NOW - DAY })], NOW, undefined, true).map((l) => l.home)).toEqual(['/h/y']);
		// Both stale: a probe would renew the token and log the sibling out.
		expect(probeHomes([login('/h/x', A, { refreshedAt: NOW - 9 * DAY }), login('/h/y', A, { refreshedAt: NOW - 8 * DAY })], NOW, undefined, true)).toEqual([]);
		// Alone in its home it may: there is nobody to log out.
		expect(probeHomes([login('/h/x', A, { refreshedAt: NOW - 9 * DAY })], NOW, undefined, true).map((l) => l.home)).toEqual(['/h/x']);
		// The host's own server is no probe.
		expect(probeHomes([login('/h/x', A, { refreshedAt: NOW - 9 * DAY }), login('/h/own', A, { refreshedAt: NOW - 9 * DAY, pids: [1] })], NOW, '/h/own', true).map((l) => l.home)).toEqual(['/h/own']);
	});
});

describe('the real codex binary', () => {
	it("is the first on PATH past Omarchy's account shims", async () => {
		const root = tempDir();
		for (const d of ['state/omarchy/agent-accounts/bin', 'share/omarchy/agent-accounts/bin', 'bin']) {
			put(join(root, d, 'codex'), '#!/bin/sh\n');
			chmodSync(join(root, d, 'codex'), 0o755);
		}
		const PATH = ['state/omarchy/agent-accounts/bin', 'share/omarchy/agent-accounts/bin', 'empty', 'bin'].map((d) => join(root, d)).join(':');
		expect(await realCodex({ PATH })).toBe(join(root, 'bin', 'codex'));
		expect(await realCodex({ PATH: join(root, 'state/omarchy/agent-accounts/bin') })).toBeNull();
	});
});

describe('codexSource: limits', () => {
	it('probes the home with its own CODEX_HOME, maps the answer and closes the probe', async () => {
		const { probe, started } = probes(READ);
		const src = codexSource({ logins: { scan: async () => [login('/h/.codex', A)] }, clock: fakeClock(NOW), probe });
		const { offers } = await src.discover();
		const [s] = await src.read(offers[1]!, signal);
		expect(started.map((p) => [p.home, p.closed])).toEqual([['/h/.codex', true]]);
		expect(started[0]!.fake.core.calls('account/rateLimits/read')).toHaveLength(1);
		expect(s).toEqual({
			identity: A, provider: 'codex', home: '/h/.codex', plan: 'plus',
			windows: [
				{ id: '5h', usedPercent: 42, windowMins: 300, resetsAt: 1797379048_000, asOf: NOW },
				{ id: '7d', usedPercent: 7, windowMins: 10_080, resetsAt: 1797965848_000, asOf: NOW },
				{ id: 'limit:codex-spark/5h', label: 'Spark', usedPercent: 3, windowMins: 300, resetsAt: 1797379048_000, asOf: NOW },
			],
			credits: { unlimited: false, balance: '12.50' },
			blocked: false,
		});
	});

	it('maps a reached limit to blocked until the full window resets, and spent credits without an end', async () => {
		const reached = { ...READ, ordinaryUsageAllowed: false, rateLimits: { ...READ.rateLimits, primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1797379048 }, rateLimitReachedType: 'rate_limit_reached' } };
		const credits = { ...READ, ordinaryUsageAllowed: false, rateLimits: { ...READ.rateLimits, rateLimitReachedType: 'credits_depleted' } };
		for (const [answer, blocked] of [[reached, { by: 'limit', usableAt: 1797379048_000 }], [credits, { by: 'credits' }]] as const) {
			const { probe } = probes(answer);
			const src = codexSource({ logins: { scan: async () => [login('/h/.codex', A)] }, clock: fakeClock(NOW), probe });
			const { offers } = await src.discover();
			expect((await src.read(offers[1]!, signal))[0]!.blocked).toEqual(blocked);
		}
	});

	it('asks the host app-server for its own home and starts no probe there', async () => {
		const own = fakeAppServer({ rateLimits: READ });
		const server = await connectAppServer(() => own.open(), { client: { name: 't', version: '0' }, clock: fakeClock(NOW) });
		const { probe, started } = probes(READ);
		const src = codexSource({ logins: { scan: async () => [login('/h/.codex', A)] }, clock: fakeClock(NOW), probe, own: { home: '/h/.codex', server: () => server } });
		const { offers } = await src.discover();
		const [s] = await src.read(offers[1]!, signal);
		expect(s!.windows![0]).toMatchObject({ id: '5h', usedPercent: 42 });
		expect(started).toEqual([]);
		expect(server.ended).toBe(false);
	});

	it('refuses an answer for another account than the one offered', async () => {
		const { probe, started } = probes({ ...READ, accountId: 'acct-other' });
		const src = codexSource({ logins: { scan: async () => [login('/h/.codex', A)] }, clock: fakeClock(NOW), probe });
		const { offers } = await src.discover();
		await expect(src.read(offers[1]!, signal)).rejects.toMatchObject({ kind: 'unavailable' });
		expect(started[0]!.closed).toBe(true);
	});

	it('turns errors into read errors and closes the probe', async () => {
		for (const [error, kind] of [[{ code: -32000, message: 'usage endpoint returned 429 Too Many Requests' }, 'rate-limited'], [{ code: -32000, message: 'unauthorized: sign in again' }, 'login'], [{ code: -32603, message: 'boom' }, 'unavailable']] as const) {
			const { probe, started } = probes({ error });
			const src = codexSource({ logins: { scan: async () => [login('/h/.codex', A)] }, clock: fakeClock(NOW), probe });
			const { offers } = await src.discover();
			await expect(src.read(offers[1]!, signal)).rejects.toMatchObject({ kind });
			expect(started[0]!.closed).toBe(true);
		}
		const failing: Probe = async () => {
			throw Object.assign(new Error('spawn codex ENOENT'), { code: 'ENOENT' });
		};
		const src = codexSource({ logins: { scan: async () => [login('/h/.codex', A)] }, clock: fakeClock(NOW), probe: failing });
		const { offers } = await src.discover();
		await expect(src.read(offers[1]!, signal)).rejects.toMatchObject({ kind: 'unavailable' });
	});
});

describe('codexSource: rollouts', () => {
	async function rolloutRead(home: string, l: Login, clock = fakeClock(NOW)) {
		const src = codexSource({ logins: { scan: async () => [l] }, clock, probe: null });
		await src.discover();
		const offer: ReadOffer = { key: 'rollouts', pace: 'local' };
		return { src, read: () => src.read(offer, signal) };
	}

	it('takes the newest token_count line, with the line time as asOf', async () => {
		const home = tempDir();
		put(join(sessions(home), 'rollout-2026-12-15T20-04-56-x.jsonl'), rollout('rollout.jsonl'));
		const { read } = await rolloutRead(home, login(home, A));
		expect(await read()).toEqual([{
			identity: A, provider: 'codex', home, plan: 'team',
			windows: [
				{ id: '5h', usedPercent: 17, windowMins: 300, resetsAt: 1797379048_000, asOf: Date.parse('2026-12-15T20:40:10.060Z') },
				{ id: '7d', usedPercent: 3, windowMins: 10_080, resetsAt: 1797965848_000, asOf: Date.parse('2026-12-15T20:40:10.060Z') },
			],
			credits: { unlimited: false },
			blocked: false,
		}]);
		// Nothing new: nothing said.
		expect(await read()).toEqual([]);
		// A new line is read from where the last read stopped.
		appendFileSync(join(sessions(home), 'rollout-2026-12-15T20-04-56-x.jsonl'), rollout('reached.jsonl'));
		const [s] = await read();
		expect(s!.windows![0]).toMatchObject({ usedPercent: 100, asOf: Date.parse('2026-12-15T21:00:00Z') });
		expect(s!.blocked).toEqual({ by: 'limit', usableAt: 1797379048_000 });
	});

	it('gives a line to the login only when it is newer than the last login change in that home', async () => {
		const home = tempDir();
		put(join(sessions(home), 'rollout-2026-12-15T20-04-56-x.jsonl'), rollout('rollout.jsonl'));
		const { read } = await rolloutRead(home, login(home, A, { changedAt: Date.parse('2026-12-15T20:50:00Z') }));
		expect(await read()).toEqual([]);
	});

	it('reads only the tail of a large file the first time', async () => {
		const home = tempDir();
		const filler = `${JSON.stringify({ timestamp: '2026-12-15T20:00:00Z', type: 'response_item', payload: { type: 'message', text: 'x'.repeat(1000) } })}\n`;
		put(join(sessions(home), 'rollout-a.jsonl'), rollout('reached.jsonl') + filler.repeat(100) + rollout('rollout.jsonl'));
		const { read } = await rolloutRead(home, login(home, A));
		const [s] = await read();
		expect(s!.windows![0]).toMatchObject({ usedPercent: 17 });
	});

	it('hands on what the host app-server pushed', async () => {
		const own = fakeAppServer();
		const server = await connectAppServer(() => own.open(), { client: { name: 't', version: '0' }, clock: fakeClock(NOW) });
		const src = codexSource({ logins: { scan: async () => [login('/h/own', A)] }, clock: fakeClock(NOW), probe: null, own: { home: '/h/own', server: () => server } });
		await src.discover();
		own.core.pushRateLimits({ limitId: 'codex', primary: null, secondary: null, credits: null }); // says nothing
		own.core.pushRateLimits({ limitId: 'codex', primary: { usedPercent: 55, windowDurationMins: 300, resetsAt: 1797379048 }, secondary: null, rateLimitReachedType: null });
		await new Promise((ok) => setTimeout(ok, 5));
		const got = await src.read({ key: 'rollouts', pace: 'local' }, signal);
		expect(got).toEqual([{ identity: A, provider: 'codex', home: '/h/own', windows: [{ id: '5h', usedPercent: 55, windowMins: 300, resetsAt: 1797379048_000, asOf: NOW }], blocked: false }]);
		expect(await src.read({ key: 'rollouts', pace: 'local' }, signal)).toEqual([]);
	});
});

describe('codexSource in the ledger', () => {
	it('a busy home whose rollouts are fresh is not probed', async () => {
		const home = tempDir();
		const clock = fakeClock(NOW);
		put(join(sessions(home), 'rollout-a.jsonl'), rollout('rollout.jsonl').replaceAll('2026-12-15T20:40:10.060Z', '2026-12-15T20:59:00.000Z'));
		const { probe, started } = probes(READ);
		const src = codexSource({ logins: { scan: async () => [login(home, A, { pids: [1] })] }, clock, probe });
		const usage = createUsage({ sources: [src], store: memoryStore(), clock, policy: { jitter: 0 } });
		let last: Sighting[] = [];
		usage.watch((b) => (last = b.accounts as unknown as Sighting[]));
		await advance(clock, 60_000, 1000);
		expect(started).toEqual([]);
		expect(last).toHaveLength(1);
		await usage.close();
	});
});
