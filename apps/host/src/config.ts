import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_LANGUAGE, DEFAULT_POLICY, type EnginePolicy } from '@gjetr-live/engine';
import { configDir } from './platform.ts';

export interface HostConfig {
	listen: { hosts: Array<'tailscale' | string>; port: number };
	codex: { bin: string; args: string[] };
	cos: {
		cwd?: string;
		approvalPolicy: 'never' | 'on-request' | 'untrusted';
		sandbox: 'danger-full-access' | 'workspace-write' | 'read-only';
		model?: string;
		/** Reasoning effort per CoS turn. */
		effort?: string;
		/** 'priority' runs the CoS in Codex Fast mode. */
		serviceTier?: string;
	};
	/** Other agents you can call: herdr terminals through `hc`. */
	sessions: { hc: boolean };
	policy: EnginePolicy;
	/** Which client `gjetr-live local` runs: the native Rust one (apps/local-rs) or the Electron one (apps/local). */
	local: { client: 'rust' | 'electron' };
	/** The user, for the prompts' `{{user}}`; without a name they say "the user". */
	user: { name?: string };
	/**
	 * The spoken language (BCP-47, e.g. "en", "nb") that the voice prompts, the CoS and the session
	 * handoff fill in as `{{language}}`.
	 *
	 * PROVISIONAL: where voice settings live (this config, the host's settings from the app, per-call
	 * overrides, or a Codex project folder per Chief of Staff) is not decided. This one field is the
	 * minimum the prompts need; it is read where the host is wired (real.ts, serve.ts) so it can move.
	 * Which GPT-Live voice speaks stays in the ChatGPT account: Gjetr does not pick voices.
	 */
	voice: { language: string };
	/**
	 * Developer switch (design 09, ADR-0001): which live provider carries the CoS line and managed
	 * Codex sessions on this machine. `fused` (the default) runs GPT-Live on the Codex session's own
	 * thread; `mediated` is the old voice-plus-target pair. Claude Code, plain Codex and managed
	 * Codex on other machines are always mediated. GJETR_LIVE_PROVIDER=mediated forces both.
	 */
	live: { cos: LiveChoice; sessions: LiveChoice };
}

export type LiveChoice = 'fused' | 'mediated';

export const DEFAULT_CONFIG: HostConfig = {
	listen: { hosts: ['tailscale', '127.0.0.1'], port: 7421 },
	codex: { bin: 'codex', args: ['app-server'] },
	cos: { approvalPolicy: 'never', sandbox: 'danger-full-access', model: 'gpt-6.2-sol', effort: 'medium' },
	sessions: { hc: true },
	policy: DEFAULT_POLICY,
	local: { client: 'rust' },
	user: {},
	voice: { language: DEFAULT_LANGUAGE },
	live: { cos: 'fused', sessions: 'fused' },
};

export function loadConfig(dir = configDir()): HostConfig {
	const p = join(dir, 'config.json');
	if (!existsSync(p)) return structuredClone(DEFAULT_CONFIG);
	const raw = JSON.parse(readFileSync(p, 'utf8')) as Partial<HostConfig>;
	return {
		listen: { ...DEFAULT_CONFIG.listen, ...raw.listen },
		codex: { ...DEFAULT_CONFIG.codex, ...raw.codex },
		cos: { ...DEFAULT_CONFIG.cos, ...raw.cos },
		sessions: { ...DEFAULT_CONFIG.sessions, ...raw.sessions },
		policy: { ...DEFAULT_CONFIG.policy, ...raw.policy },
		local: { ...DEFAULT_CONFIG.local, ...raw.local },
		user: { ...DEFAULT_CONFIG.user, ...raw.user },
		voice: { ...DEFAULT_CONFIG.voice, ...raw.voice },
		live: { ...DEFAULT_CONFIG.live, ...raw.live },
	};
}

const REPO_PROMPTS = new URL('../../../prompts/', import.meta.url).pathname;

/**
 * Prompt text: `<configDir>/prompts/<name>` replaces the repo's `prompts/<name>`, and
 * `<configDir>/prompts/<name minus .md>.extra.md` is appended to whichever is used, so the user's own
 * rules stay theirs while the shipped prompt keeps getting fixes.
 */
export function loadPrompt(name: string, dir = configDir(), repo = REPO_PROMPTS): string {
	const override = join(dir, 'prompts', name);
	const base = readFileSync(existsSync(override) ? override : join(repo, name), 'utf8').trim();
	const extra = join(dir, 'prompts', name.replace(/\.md$/, '') + '.extra.md');
	return existsSync(extra) ? `${base}\n\n${readFileSync(extra, 'utf8').trim()}` : base;
}
