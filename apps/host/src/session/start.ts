// What starting an agent by term.start rests on, apart from the start itself: the folder looked up on its
// machine first (whether it is there, and whether Claude trusts it), the program's words, and the labels that
// let a start asked for twice find the first terminal, also after a host restart.
import { createHash } from 'node:crypto';
import type { FeatureMessage } from '@gjetr/engine';

export type StartRequest = Extract<FeatureMessage, { t: 'term.start' }>;
type Request = <T = unknown>(method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }) => Promise<T>;

/** Who asked for the start (`term.start`'s `origin`). On a managed Codex both terminals carry it. */
export const LABEL_ORIGIN = 'gjetr.origin';
/** The `startId` a terminal was started for, and what was asked then. */
export const LABEL_START = 'gjetr.start';
export const LABEL_START_WHAT = 'gjetr.start.what';

/** What a start asks for, in a few characters: the same startId for something else is another start. */
export function startWhat(m: StartRequest): string {
	const { machine, cwd, agent, spaceId, name, prompt, model, effort, origin } = m;
	return createHash('sha256').update(JSON.stringify([machine, cwd, agent, spaceId, name, prompt, model, effort, origin])).digest('hex').slice(0, 16);
}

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
export function agentArgv(agent: 'claude' | 'codex-plain', o: StartOptions, prompt?: string): string[] {
	const flags = agent === 'claude'
		? [...(o.model ? [`--model=${o.model}`] : []), ...(o.effort ? [`--effort=${o.effort}`] : []), ...(o.permissions ? CLAUDE_PERMISSIONS[o.permissions] : [])]
		: [...(o.model ? [`--model=${o.model}`] : []), ...(o.effort ? ['-c', `model_reasoning_effort=${o.effort}`] : []), ...(o.permissions ? CODEX_PERMISSIONS[o.permissions] : [])];
	return [agent === 'claude' ? 'claude' : 'codex', ...flags, ...(prompt ? ['--', prompt] : [])];
}

export type Trust = 'trusted' | 'untrusted' | 'unknown';
export interface FolderLook {
	/** The folder as an absolute path; null when there is none. */
	cwd: string | null;
	/** Whether Claude has been told to trust it: until then it asks, and reads no prompt. */
	trust: Trust;
}

// First what the folder is, by the machine's own home; then, for Claude, the file its answers are in.
const LOOK = [
	'case $1 in "~") d=$HOME;; "~/"*) d=$HOME/${1#"~/"};; *) d=$1;; esac;',
	'[ -d "$d" ] && cd "$d" 2>/dev/null || { echo missing; exit 0; };',
	'echo there; pwd; pwd -P;',
	'[ "$2" = claude ] || exit 0;',
	'f=${CLAUDE_CONFIG_DIR:-$HOME}/.claude.json; [ -e "$f" ] || { echo none; exit 0; };',
	'echo file; cat "$f"',
].join(' ');

/** Looks a folder up on its machine. Null when the machine did not say. */
export async function lookAtFolder(request: Request, cwd: string, agent: StartRequest['agent'], on: { on?: string }): Promise<FolderLook | null> {
	let out: string;
	try {
		const r = await request<{ stdout?: unknown } | null>('machine.exec', { argv: ['sh', '-c', LOOK, 'sh', cwd, agent], timeout: 10, ...on });
		out = typeof r?.stdout === 'string' ? Buffer.from(r.stdout, 'base64').toString('utf8') : '';
	} catch {
		return null;
	}
	const [there, logical = '', physical = '', kind = '', ...rest] = out.split('\n');
	if (there === 'missing') return { cwd: null, trust: 'unknown' };
	if (there !== 'there' || !logical.startsWith('/')) return null;
	const trust: Trust = kind === 'none' ? 'untrusted' : kind === 'file' ? trustOf(rest.join('\n'), [logical, physical]) : 'unknown';
	return { cwd: cwd.startsWith('/') ? cwd : logical, trust };
}

/** Claude's own record: the folder, or one it is in, was accepted in its trust dialog. */
export function trustOf(claudeJson: string, folders: readonly string[]): Trust {
	let projects: unknown;
	try {
		projects = (JSON.parse(claudeJson) as { projects?: unknown } | null)?.projects ?? {};
	} catch {
		return 'unknown';
	}
	if (typeof projects !== 'object' || projects === null) return 'unknown';
	const accepted = (p: string): boolean => Object.hasOwn(projects, p) && (projects as Record<string, { hasTrustDialogAccepted?: unknown } | null>)[p]?.hasTrustDialogAccepted === true;
	for (const folder of folders) {
		for (let p = folder; p; p = p.slice(0, p.lastIndexOf('/'))) if (accepted(p)) return 'trusted';
		if (accepted('/')) return 'trusted';
	}
	return 'untrusted';
}

/** The most folders offered to choose from. */
const FOLDERS_OFFERED = 50;

/** Whether a start's folder is only a name, to be looked for among the folders the host knows. */
export const isFolderName = (cwd: string): boolean => !cwd.includes('/') && !['~', '.', '..'].includes(cwd);

/**
 * The folder a name means among `known` ones: the one called that, whatever its case where no other differs
 * only by it. Else the ones it could mean, or every known one when there is none.
 */
export function folderNamed(name: string, known: readonly string[]): { folder: string } | { code: 'no-folder' | 'ambiguous-folder'; folders: string[] } {
	const all = [...new Set(known.map((p) => p.replace(/(?<=.)\/+$/, '')).filter((p) => p.startsWith('/')))].sort();
	const called = (same: (base: string) => boolean): string[] => all.filter((p) => same(p.slice(p.lastIndexOf('/') + 1)));
	const exact = called((b) => b === name);
	const found = exact.length ? exact : called((b) => b.toLowerCase() === name.toLowerCase());
	if (found.length === 1) return { folder: found[0]! };
	return found.length ? { code: 'ambiguous-folder', folders: found.slice(0, FOLDERS_OFFERED) } : { code: 'no-folder', folders: all.slice(0, FOLDERS_OFFERED) };
}
