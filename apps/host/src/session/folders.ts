// Folders on a machine, for a start: whether one is there and whether Claude trusts it, asked of the machine
// itself, and the folder a bare name means among those the host knows.
type Request = <T = unknown>(method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }) => Promise<T>;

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
export async function lookAtFolder(request: Request, cwd: string, agent: string, on: { on?: string }): Promise<FolderLook | null> {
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

/** The folders accepted in Claude's trust dialog, by its own record. */
export function trustedFolders(claudeJson: string): string[] {
	try {
		const projects = (JSON.parse(claudeJson) as { projects?: Record<string, { hasTrustDialogAccepted?: unknown } | null> } | null)?.projects ?? {};
		return Object.keys(projects).filter((p) => projects[p]?.hasTrustDialogAccepted === true);
	} catch {
		return [];
	}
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
