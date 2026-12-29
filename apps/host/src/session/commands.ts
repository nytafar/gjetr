// What a `/` in the prompt box offers (#45): the agent's own commands and skills, asked where the agent runs.
// Claude's are files on its machine, read by the plugin's catalogue through hc. Codex's are its App Server's
// `skills/list`, and a prompt that names one goes with the skill beside it, as Codex's own composer sends it.
import {
	codexCatalog, codexSkills, codexSkillsParams, codexSlash, HcCommandCatalog, matchCommands, type CatalogEntry, type CommandCatalogSource,
} from '@gjetr/plugin/commands';
import type { SessionCompletions } from '@gjetr/protocol';

type Request = <T = unknown>(method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }) => Promise<T>;
type Completion = SessionCompletions['items'][number];

/** The most of a description that is sent: two lines on a phone. */
const DETAIL_CHARS = 200;
const MOST = 1000;
/** Longer than hc gives the read itself (the plugin's CATALOG_EXEC_TIMEOUT_S). */
const READ_MS = 35_000;

/** Claude's configuration folder, by where its transcript lies: an agent may run with another than its machine's own. */
export function configDirOf(transcript: string): string | null {
	return /^(\/.+)\/projects\/[^/]+\/[^/]+\.jsonl$/.exec(transcript)?.[1] ?? null;
}

/** The catalogue of a Claude session on `machine` (null: the host's own), by its transcript. */
export function claudeCommands(request: Request, machine: string | null, transcript: string): CommandCatalogSource {
	const config = configDirOf(transcript);
	return new HcCommandCatalog({
		request: (method, params) => {
			const asked = params as { argv: string[] };
			return request(method, { ...asked, argv: config ? ['env', `CLAUDE_CONFIG_DIR=${config}`, ...asked.argv] : asked.argv, ...(machine ? { on: machine } : {}) }, { timeoutMs: READ_MS });
		},
	});
}

/** The skills Codex has in `cwd`. Its own `/compact` and the like are not among them: those are not sent from here. */
export async function codexCommands(ask: (method: string, params: Record<string, unknown>) => Promise<unknown>, cwd: string): Promise<CatalogEntry[]> {
	const skills = codexSkills(await ask('skills/list', codexSkillsParams(cwd || null) as Record<string, unknown>));
	return codexCatalog(skills).filter((entry) => entry.kind === 'skill');
}

/** A prompt as Codex's `input`. `commands` is asked only for one that starts with `/`; without a list it goes as the text it is. */
export async function codexInput(text: string, commands: () => Promise<readonly CatalogEntry[]>): Promise<Array<Record<string, unknown>>> {
	const slash = text.trimStart().startsWith('/') ? codexSlash(text, await commands().catch(() => [])) : null;
	if (slash?.type !== 'skill') return [{ type: 'text', text, text_elements: [] }];
	return [{ type: 'text', text: slash.text, text_elements: [] }, { type: 'skill', ...slash.skill }];
}

/** The entries `query` offers, best first, as the page is sent them. */
export function completions(entries: readonly CatalogEntry[], query: string): Completion[] {
	return matchCommands([...entries], query).slice(0, MOST).map((e) => ({
		insert: `/${e.name}`,
		label: e.name,
		...(e.description ? { detail: e.description.slice(0, DETAIL_CHARS) } : {}),
		scope: e.scope,
		kind: e.kind,
		...(e.argumentHint ? { hint: e.argumentHint.slice(0, DETAIL_CHARS) } : {}),
		...(e.aliases?.length ? { aliases: [...e.aliases] } : {}),
	}));
}
