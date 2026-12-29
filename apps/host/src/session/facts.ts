// What an agent said of its session beside the turns: its title, folder, model, mode and context. Codex's come
// with its thread's messages (./codexThread.ts); Claude's are read here, from what the plugin keeps of a
// transcript and, for the title, which the plugin does not read, from the lines themselves. Pure.
import { fromStart, withStartInfo } from '@gjetr/plugin/settings';
import type { SessionInfo as PluginInfo } from '@gjetr/plugin/turns';
import type { SessionInfo } from '@gjetr/conversation';

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export type ContextReport = NonNullable<SessionInfo['contextReport']>;

/** Claude's own words for it, cut to what the wire takes: a table of another shape is shown short, never refused. */
const report = (r: ContextReport): ContextReport => ({
	id: r.id.slice(0, 200),
	model: r.model.slice(0, 200),
	used: r.used.slice(0, 40),
	window: r.window.slice(0, 40),
	percent: r.percent.slice(0, 40),
	categories: r.categories.slice(0, 40).map((c) => ({ name: c.name.slice(0, 200), tokens: c.tokens.slice(0, 40), share: c.share.slice(0, 40) })),
});

/** Facts about the session the view's chrome shows (design 05, 4.2). Only what the source said. */
export interface Facts {
	title?: string;
	cwd?: string;
	branch?: string;
	version?: string;
	/** `label`: the source's own name for the model, when it has one beside the id. */
	model?: { value: string; label?: string; asOf: 'live' | 'reply' | 'prompt' | 'command' };
	effort?: { value: string; asOf: 'live' | 'reply' | 'prompt' | 'command' };
	mode?: { value: string; asOf: 'live' | 'reply' | 'prompt' | 'command' };
	/** Codex: the thread settings as the server said (approvalPolicy, sandbox, reviewer). */
	codexMode?: { approvalPolicy?: string; sandbox?: string; reviewer?: string };
	context?: { used: number; window?: number; windowSource?: 'agent' | 'context-command' | 'runtime' };
	limits?: Array<{ name: string; usedPercent: number }>;
	/** The breakdown Claude last printed for `/context`. */
	contextReport?: ContextReport;
}

/**
 * What the plugin's reading of a Claude transcript says of the session, as this host's facts. The plugin
 * keeps the newest value of each and not which record said it, so `asOf` is the record that usually does:
 * the model and the effort from a reply (the model from a `/model` command while only its name is known,
 * no id), the mode from a prompt.
 *
 * `start`: what Claude's screen says a session was started with (./claudeSettings.ts). It stands in for each
 * thing the transcript has not said, which before the first prompt is everything, as `live`.
 */
export function claudeFacts(said: PluginInfo, title: string | null, start: PluginInfo | null = null): Facts {
	const info = withStartInfo(said, start);
	const live = (field: 'model' | 'effort' | 'permissionMode'): boolean => fromStart(said, start, field);
	return {
		...(title ? { title } : {}),
		...(info.cwd ? { cwd: info.cwd } : {}),
		...(info.gitBranch ? { branch: info.gitBranch } : {}),
		...(info.agentVersion ? { version: info.agentVersion } : {}),
		...(info.model && (info.model.id || info.model.label)
			? { model: { value: info.model.id || info.model.label, ...(info.model.id && info.model.label && info.model.label !== info.model.id ? { label: info.model.label } : {}), asOf: live('model') ? ('live' as const) : info.model.id ? ('reply' as const) : ('command' as const) } }
			: {}),
		...(info.effort ? { effort: { value: info.effort, asOf: live('effort') ? ('live' as const) : ('reply' as const) } } : {}),
		...(info.permissionMode ? { mode: { value: info.permissionMode, asOf: live('permissionMode') ? ('live' as const) : ('prompt' as const) } } : {}),
		...(info.contextUsed !== undefined && info.contextUsed > 0
			? { context: { used: info.contextUsed, ...(info.contextWindow ? { window: info.contextWindow.tokens, windowSource: info.contextWindow.source } : {}) } }
			: {}),
		...(info.contextReport?.id ? { contextReport: report(info.contextReport) } : {}),
	};
}

/**
 * The session's title, which the plugin's model does not read: Claude's own title for it (`aiTitle`, the
 * first one said), the user's name for it (`customTitle`, the newest, over anything else), or the summary
 * a continued session opens with. Fed the transcript's lines as they are read.
 */
export class TitleReader {
	#first: string | null = null;
	#custom: string | null = null;

	get title(): string | null {
		return this.#custom ?? this.#first;
	}

	reset(): void {
		this.#first = null;
		this.#custom = null;
	}

	feed(lines: readonly string[]): void {
		for (const line of lines) {
			if (!line.includes('Title"') && !line.includes('"summary"')) continue;
			let v: unknown;
			try {
				v = JSON.parse(line);
			} catch {
				continue;
			}
			if (!isRec(v)) continue;
			if (v.type === 'custom-title' && str(v.customTitle)) this.#custom = str(v.customTitle);
			else if (v.type === 'ai-title' && str(v.aiTitle)) this.#first ??= str(v.aiTitle);
			else if (v.type === 'summary' && str(v.summary)) this.#first ??= str(v.summary);
		}
	}
}
