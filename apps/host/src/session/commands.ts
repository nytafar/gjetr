// What a `/` in the prompt box offers (#45): the agent's own commands and skills, asked where the agent runs.
// Claude's are files on its machine, read by the plugin's catalogue through hc. Codex's are its App Server's
// `skills/list`, and a prompt that names one goes with the skill beside it, as Codex's own composer sends it. Of its
// commands the list has those with a call of their own; the rest belong to its terminal.
import {
	codexDollarCatalog, codexSkills, codexSkillsNamed, codexSkillsParams, HcCommandCatalog, matchCommands, mayNameSkill, type codexCommand, type CatalogEntry, type CommandCatalogSource,
} from '@gjetr/plugin/commands';
import type { SessionCompletions } from '@gjetr/protocol';

type Request = <T = unknown>(method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }) => Promise<T>;
type Ask = (method: string, params: Record<string, unknown>) => Promise<unknown>;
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

/** What Codex takes in `cwd`, as its own composer lists it: its skills after a `$`, its commands after a `/`. */
export async function codexCommands(ask: Ask, cwd: string): Promise<CatalogEntry[]> {
	return codexDollarCatalog(codexSkills(await ask('skills/list', codexSkillsParams(cwd || null) as Record<string, unknown>)));
}

/** A prompt as Codex's `input`. `commands` is asked only for one that may name a skill; without a list it goes as the text it is. */
export async function codexInput(prompt: string, commands: () => Promise<readonly CatalogEntry[]>): Promise<Array<Record<string, unknown>>> {
	const { text, skills } = codexSkillsNamed(prompt, mayNameSkill(prompt) ? await commands().catch(() => []) : []);
	return [{ type: 'text', text, text_elements: [] }, ...skills.map((skill) => ({ type: 'skill', ...skill }))];
}

/** One of Codex's own commands as the call that does it: none of them is text its model understands. */
export function codexCall(command: NonNullable<ReturnType<typeof codexCommand>>): { method: string; params: Record<string, unknown> } {
	switch (command.type) {
		case 'compact':
			return { method: 'thread/compact/start', params: {} };
		case 'rename':
			return { method: 'thread/name/set', params: { name: command.name } };
		case 'review':
			return { method: 'review/start', params: { target: command.target } };
	}
}

/** The entries `query` offers, best first, as the page is sent them. */
export function completions(entries: readonly CatalogEntry[], query: string): Completion[] {
	return matchCommands([...entries], query).slice(0, MOST).map((e) => ({
		insert: `${e.trigger ?? '/'}${e.name}`,
		label: e.name,
		...(e.description ? { detail: e.description.slice(0, DETAIL_CHARS) } : {}),
		scope: e.scope,
		kind: e.kind,
		...(e.argumentHint ? { hint: e.argumentHint.slice(0, DETAIL_CHARS) } : {}),
		...(e.aliases?.length ? { aliases: [...e.aliases] } : {}),
	}));
}
