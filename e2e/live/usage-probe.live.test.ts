// Live: one real Codex probe (design 10, 3.2), as codexSource makes it: the real `codex` binary past
// Omarchy's shims, a short-lived app-server in an explicit CODEX_HOME, one `account/rateLimits/read`.
// Spends one read of the ChatGPT budget of the home's account. Checks the answer maps to windows, the
// identity matches the login, the probe exits, and `auth.json` is left as it was.
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { codexSource, probeWith, realCodex } from '../../apps/host/src/usage/codexSource.ts';
import { createLogins } from '../../apps/host/src/usage/logins.ts';
import { systemClock } from '../../apps/host/src/clock.ts';

const home = process.env.GJETR_USAGE_CODEX_HOME ?? join(homedir(), '.codex');
const authOf = () => {
	const p = join(home, 'auth.json');
	return { mtime: statSync(p).mtimeMs, hash: createHash('sha256').update(readFileSync(p)).digest('hex') };
};

describe.runIf(process.env.GJETR_LIVE_E2E === '1')('live: a Codex usage probe', () => {
	it('reads the limits of the login in CODEX_HOME through a short-lived app-server', async () => {
		const bin = await realCodex();
		expect(bin, 'a codex binary on PATH').toBeTruthy();
		expect(bin).not.toMatch(/omarchy/);
		const before = authOf();
		const logins = createLogins({ procs: null, clock: systemClock, env: { ...process.env, HOME: join(home, '..') } });
		const login = (await logins.scan()).find((l) => l.provider === 'codex' && l.home === home);
		expect(login?.identity, `a ChatGPT login in ${home}`).toBeTruthy();
		const src = codexSource({ logins: { scan: async () => [login!] }, clock: systemClock, probe: probeWith(bin!, systemClock) });
		const { offers } = await src.discover();
		const offer = offers.find((o) => o.key === `limits:${home}`);
		expect(offer).toBeTruthy();
		const t0 = performance.now();
		const [s] = await src.read(offer!, new AbortController().signal);
		const ms = performance.now() - t0;
		expect(s!.identity).toEqual(login!.identity);
		expect(s!.windows!.map((w) => w.id)).toContain('5h');
		expect(s!.windows!.every((w) => w.usedPercent == null || (w.usedPercent >= 0 && w.usedPercent <= 100))).toBe(true);
		expect(ms).toBeLessThan(15_000);
		expect(authOf()).toEqual(before);
		console.log(`probe: ${Math.round(ms)} ms, windows ${s!.windows!.map((w) => `${w.id}=${w.usedPercent}`).join(' ')}`);
	});
});
