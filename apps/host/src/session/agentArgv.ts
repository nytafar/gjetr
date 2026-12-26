// The program of an agent and what it is started with, as the words hc runs.
/**
 * How an agent asks for permission, when that is not its own default. auto: a model of its own maker's judges
 * what would be asked (Claude's `auto`, Codex's `auto_review`). skip: nothing is asked and nothing is held back.
 */
export type Permissions = 'auto' | 'skip';

export interface StartOptions {
	model?: string;
	effort?: string;
	/** A setting of the host's, never the client's to ask for. Left out: the agent's own. */
	permissions?: Permissions;
}

const CLAUDE_PERMISSIONS: Record<Permissions, string[]> = { auto: ['--permission-mode=auto'], skip: ['--dangerously-skip-permissions'] };
const CODEX_PERMISSIONS: Record<Permissions, string[]> = { auto: ['-c', 'approval_policy=on-request', '-c', 'approvals_reviewer=auto_review'], skip: ['--dangerously-bypass-approvals-and-sandbox'] };

/** Everything after `--` is words, so a prompt that starts with `-` is not read as a flag. */
export function agentArgv(agent: 'claude' | 'codex-plain' | 'shell', o: StartOptions, prompt?: string): string[] {
	if (agent === 'shell') return ['sh', '-c', 'exec "${SHELL:-sh}" -l'];
	const flags = agent === 'claude'
		? [...(o.model ? [`--model=${o.model}`] : []), ...(o.effort ? [`--effort=${o.effort}`] : []), ...(o.permissions ? CLAUDE_PERMISSIONS[o.permissions] : [])]
		: [...(o.model ? [`--model=${o.model}`] : []), ...(o.effort ? ['-c', `model_reasoning_effort=${o.effort}`] : []), ...(o.permissions ? CODEX_PERMISSIONS[o.permissions] : [])];
	return [agent === 'claude' ? 'claude' : 'codex', ...flags, ...(prompt ? ['--', prompt] : [])];
}
