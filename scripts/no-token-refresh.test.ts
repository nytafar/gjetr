// Usage never refreshes a token it does not own (design 10, 6.1): the usage code holds no token endpoint and
// never names `refresh_token`. A read uses the stored access token as it is and gives up on 401.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');
/** Directories and single files. The statusline forwarder lives beside the session hook. */
export const USAGE_DIRS = ['packages/usage', 'apps/host/src/usage', 'apps/host/src/session/statusline.ts', 'apps/host/src/session/claude-statusline.sh'];

const FORBIDDEN: Array<[string, RegExp]> = [
	['refresh_token', /refresh_token/i],
	['refreshToken', /refreshToken/],
	['grant_type', /grant_type/i],
	['token endpoint', /\/oauth2?\/token\b|\/v1\/oauth\/token|\/token\?|auth\.openai\.com\/oauth/i],
];

export function forbidden(text: string): string[] {
	return FORBIDDEN.filter(([, re]) => re.test(text)).map(([name]) => name);
}

function* files(dir: string): Generator<string> {
	if (!statSync(dir).isDirectory()) {
		yield dir;
		return;
	}
	for (const n of readdirSync(dir)) {
		if (n === 'node_modules') continue;
		const p = join(dir, n);
		if (statSync(p).isDirectory()) yield* files(p);
		else yield p;
	}
}

it('the pattern catches token refreshes and lets the usage endpoint through', () => {
	expect(forbidden('body: { grant_type: "refresh_token", refresh_token: t }')).toEqual(['refresh_token', 'grant_type']);
	expect(forbidden("fetch('https://console.anthropic.com/v1/oauth/token')")).toEqual(['token endpoint']);
	expect(forbidden("fetch('https://auth.openai.com/oauth/token')")).toEqual(['token endpoint']);
	expect(forbidden('const refreshToken = creds.claudeAiOauth.refreshToken')).toEqual(['refreshToken']);
	expect(forbidden("fetch('https://api.anthropic.com/api/oauth/usage')")).toEqual([]);
});

it('usage code holds no token endpoint and no refresh_token', () => {
	const bad: string[] = [];
	const seen: string[] = [];
	for (const d of USAGE_DIRS) {
		const dir = join(root, d);
		expect(existsSync(dir), d).toBe(true);
		seen.push(...[...files(dir)].map((f) => relative(root, f)));
		for (const f of files(dir)) {
			const hits = forbidden(readFileSync(f, 'utf8'));
			if (hits.length) bad.push(`${relative(root, f)}: ${hits.join(', ')}`);
		}
	}
	expect(bad).toEqual([]);
	for (const f of ['apps/host/src/usage/claudeSource.ts', 'apps/host/src/session/statusline.ts', 'apps/host/src/session/claude-statusline.sh']) expect(seen).toContain(f);
});
