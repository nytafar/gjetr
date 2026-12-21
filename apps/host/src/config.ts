import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_LANGUAGE, DEFAULT_POLICY, type EnginePolicy } from '@gjetr/engine';
import type { McpConfig } from '@gjetr/mcp';
import { configDir } from './platform.ts';
import { assetPath } from './assets.ts';
import type { LiveProfileName } from '@gjetr/codex';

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
	/** The MCP server, for chats that reach the agents of this host. Set here only: no client can change it. */
	mcp: {
		/** The host runs it. Off, nothing listens for it. */
		enabled: boolean;
		/**
		 * How agents started with the origin `mcp` ask for permission. own: as the agent does by default. auto:
		 * Claude's auto mode and Codex's auto review judge most of it. skip: nothing is asked or held back
		 * (Claude's `--dangerously-skip-permissions`, Codex's no approvals and no sandbox).
		 */
		permissions: 'own' | 'auto' | 'skip';
		/** Where it listens, who may ask and the rest: apps/mcp/src/config.ts, which checks them before it starts. */
	} & McpConfig;
	policy: EnginePolicy;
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
	 * Codex on other machines are always mediated. GJETR_PROVIDER=mediated forces both.
	 * Any other name is a live profile of the Codex session provider (`stock`, `stock-bare`:
	 * packages/codex fused/profiles.ts), so set-ups can be tried against each other.
	 */
	live: { cos: LiveChoice; sessions: LiveChoice };
}

export type LiveChoice = 'mediated' | LiveProfileName;

export const DEFAULT_CONFIG: HostConfig = {
	listen: { hosts: ['tailscale', '127.0.0.1'], port: 7421 },
	codex: { bin: 'codex', args: ['app-server'] },
	cos: { approvalPolicy: 'never', sandbox: 'danger-full-access', model: 'gpt-6.2-sol', effort: 'medium' },
	sessions: { hc: true },
	mcp: { enabled: false, permissions: 'own' },
	policy: DEFAULT_POLICY,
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
		// Only the exact words turn these on: a mistyped value is not a yes.
		mcp: { ...raw.mcp, enabled: raw.mcp?.enabled === true, permissions: raw.mcp?.permissions === 'auto' || raw.mcp?.permissions === 'skip' ? raw.mcp.permissions : 'own' },
		policy: { ...DEFAULT_CONFIG.policy, ...raw.policy },
		user: { ...DEFAULT_CONFIG.user, ...raw.user },
		voice: { ...DEFAULT_CONFIG.voice, ...raw.voice },
		live: { ...DEFAULT_CONFIG.live, ...raw.live },
	};
}

/**
 * Prompt text: `<configDir>/prompts/<name>` replaces the repo's `prompts/<name>`, and
 * `<configDir>/prompts/<name minus .md>.extra.md` is appended to whichever is used, so the user's own
 * rules stay theirs while the shipped prompt keeps getting fixes.
 */
export function loadPrompt(name: string, dir = configDir(), repo = assetPath('prompts')): string {
	const override = join(dir, 'prompts', name);
	const base = readFileSync(existsSync(override) ? override : join(repo, name), 'utf8').trim();
	const extra = join(dir, 'prompts', name.replace(/\.md$/, '') + '.extra.md');
	return existsSync(extra) ? `${base}\n\n${readFileSync(extra, 'utf8').trim()}` : base;
}
