// The `/` list of the prompt box, and Codex's `$` list of skills (#45): the plugin's popover over the commands and
// skills the host reads where the agent runs. What is typed is matched here, so a key does not wait for the host.
import type { App } from 'obsidian';
import { normalizeCommandUsage, withCommandUsed, type CatalogEntry, type CommandCatalogSource, type CommandScope } from '@plugin/native/commandCatalog';
import type { PromptInputHandle } from '@plugin/native/promptBox';
import { attachPromptSuggest } from '@plugin/native/promptSuggest';
import type { AskSession } from './live';

/** How long a list is used before the host is asked again behind it (a skill was added, a plugin turned on). */
export const COMMANDS_FRESH_MS = 5000;
const USAGE_KEY = 'gj-command-usage';
const SCOPES: readonly string[] = ['project', 'user', 'plugin', 'builtin'];

interface Item {
	insert: string;
	detail?: string;
	scope?: string;
	kind?: string;
	hint?: string;
	aliases?: string[];
}

/** One of the host's items as the plugin's catalogue holds it. */
export function entryOf(item: Item): CatalogEntry {
	return {
		name: item.insert.replace(/^[/$]/, ''),
		scope: (SCOPES.includes(item.scope ?? '') ? item.scope : 'user') as CommandScope,
		kind: item.kind === 'skill' || item.kind === 'builtin' ? item.kind : 'command',
		description: item.detail ?? '',
		argumentHint: item.hint ?? '',
		path: null,
		...(item.insert.startsWith('$') ? { trigger: '$' as const } : {}),
		...(item.aliases?.length ? { aliases: item.aliases } : {}),
	};
}

/** The agent's commands and skills from the host: the last list at once, read again behind it once it is old. */
export class HostCommands implements CommandCatalogSource {
	private entries: CatalogEntry[] | null = null;
	private at = 0;
	private pending: Promise<CatalogEntry[]> | null = null;

	constructor(
		private readonly ask: AskSession,
		private readonly now: () => number = Date.now,
	) {}

	catalog(): CatalogEntry[] | Promise<CatalogEntry[]> {
		if (!this.entries) return this.load();
		this.prefetch();
		return this.entries;
	}

	prefetch(): void {
		if (!this.entries || this.now() - this.at >= COMMANDS_FRESH_MS) void this.load();
	}

	/** Never rejects: with no answer (an older host, no link) there is nothing new to offer, and the next `/` asks again. */
	private load(): Promise<CatalogEntry[]> {
		this.pending ??= this.ask({ t: 'session.complete', trigger: '/', query: '' })
			.then(
				(body) => {
					this.entries = ((body as { items?: Item[] } | null)?.items ?? []).map(entryOf);
					this.at = this.now();
					return this.entries;
				},
				() => this.entries ?? [],
			)
			.finally(() => (this.pending = null));
		return this.pending;
	}
}

/** Hangs the list on the prompt box. The commands picked most on this device come first. */
export function attachCommands(app: App, input: HTMLTextAreaElement, source: CommandCatalogSource, store: Pick<Storage, 'getItem' | 'setItem'>): PromptInputHandle {
	const usage = (): Record<string, number> => {
		try {
			return normalizeCommandUsage(JSON.parse(store.getItem(USAGE_KEY) ?? '{}'));
		} catch {
			return {};
		}
	};
	// Read when the box is gone to, not when the page opens: most sessions are only read.
	input.addEventListener('focus', () => source.prefetch?.(''));
	return attachPromptSuggest(input, {
		app,
		cwd: () => '',
		vaultPath: () => '',
		catalog: () => source,
		usage,
		onCommandUsed: (name) => {
			try {
				store.setItem(USAGE_KEY, JSON.stringify(withCommandUsed(usage(), name)));
			} catch {
				// Full or refused storage: the order stays as it was.
			}
		},
	});
}
