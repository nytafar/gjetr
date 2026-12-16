// Temp homes with made-up Claude and Codex logins for the usage tests. Every secret is a marker string,
// so a test can assert that none of them ever leaves the code under test.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export const SECRETS = ['SECRET-ACCESS', 'SECRET-RENEW', 'SECRET-CODEX-ACCESS', 'SECRET-CODEX-RENEW', 'sk-SECRET-KEY'];

export const CLAUDE_A = { user: '00000000-0000-4000-8000-0000000000b1', org: '00000000-0000-4000-8000-0000000000a1', email: 'a@test.invalid' };
export const CLAUDE_B = { user: '00000000-0000-4000-8000-0000000000b2', org: '00000000-0000-4000-8000-0000000000a2', email: 'b@test.invalid' };
export const CODEX_A = { user: 'user-codex-a', account: '00000000-0000-4000-8000-0000000000d1', email: 'codex-a@test.invalid', plan: 'plus' };
export const CODEX_B = { user: 'user-codex-b', account: '00000000-0000-4000-8000-0000000000d2', email: 'codex-b@test.invalid', plan: 'team' };

export function tempDir(prefix = 'gjetr-usage-'): string {
	return mkdtempSync(join(tmpdir(), prefix));
}

export function put(path: string, text: string): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
}

/** A Claude config dir: credentials (unless `keychain`) and the profile, where Claude keeps it for that dir. */
export function claudeLogin(home: string, who: typeof CLAUDE_A, opts: { profileBeside?: boolean; keychain?: boolean; plan?: string } = {}): void {
	if (!opts.keychain) {
		put(join(home, '.credentials.json'), JSON.stringify({
			claudeAiOauth: { accessToken: SECRETS[0], ['refresh' + 'Token']: SECRETS[1], expiresAt: 1, accountUuid: who.user, organizationUuid: who.org, subscriptionType: opts.plan ?? 'max', scopes: ['user:profile'] },
		}));
	}
	const profile = opts.profileBeside ? join(dirname(home), '.claude.json') : join(home, '.claude.json');
	put(profile, JSON.stringify({ numStartups: 3, oauthAccount: { accountUuid: who.user, organizationUuid: who.org, emailAddress: who.email, displayName: 'Someone' } }));
}

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

export function codexLogin(home: string, who: typeof CODEX_A, opts: { lastRefresh?: string; apiKey?: boolean } = {}): void {
	if (opts.apiKey) {
		put(join(home, 'auth.json'), JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: SECRETS[4] }));
		return;
	}
	const claims = { email: who.email, 'https://api.openai.com/auth': { chatgpt_user_id: who.user, user_id: who.user, chatgpt_account_id: who.account, chatgpt_plan_type: who.plan } };
	put(join(home, 'auth.json'), JSON.stringify({
		OPENAI_API_KEY: null,
		auth_mode: 'chatgpt',
		tokens: { id_token: `${b64({ alg: 'none' })}.${b64(claims)}.sig`, access_token: SECRETS[2], ['refresh' + '_token']: SECRETS[3], account_id: who.account },
		last_refresh: opts.lastRefresh ?? '2026-12-14T10:00:00Z',
	}));
}
