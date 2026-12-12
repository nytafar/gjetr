import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_POLICY, type EnginePolicy } from '@gjetr-live/engine';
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
}

export const DEFAULT_CONFIG: HostConfig = {
	listen: { hosts: ['tailscale', '127.0.0.1'], port: 7421 },
	codex: { bin: 'codex', args: ['app-server'] },
	cos: { approvalPolicy: 'never', sandbox: 'danger-full-access', model: 'gpt-6.2-sol', effort: 'medium' },
	sessions: { hc: true },
	policy: DEFAULT_POLICY,
	local: { client: 'rust' },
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
	};
}

const REPO_PROMPTS = new URL('../../../prompts/', import.meta.url).pathname;

/** Prompt text: `<configDir>/prompts/<name>` overrides the repo's `prompts/<name>`. */
export function loadPrompt(name: string, dir = configDir()): string {
	const override = join(dir, 'prompts', name);
	const p = existsSync(override) ? override : join(REPO_PROMPTS, name);
	return readFileSync(p, 'utf8').trim();
}
