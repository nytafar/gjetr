// The plugin's turn model (the Gjetr plugin's native/conversation.ts, through @gjetr-live/plugin) as this
// host's draft turns (ADR-0009, plan samling step 1.5): plugin Turn → DraftTurn → project(), so grouping,
// keys and wire cuts stay in the one place protocol v1 has them (packages/conversation/src/project.ts).
// Temporary: it goes when protocol 3 carries the plugin's model itself.
//
// - Only what the plugin's model holds is used. What v1 has and the model does not is rebuilt from a
//   call's input and result (change, sources, todo, asked, plan) or left out; the lists are in the
//   finding `reducer-comparison` ("The projection").
// - Kinds come from the plugin's own tables (Claude's format and Codex's vocabulary), mapped onto v1's
//   kinds. Titles are v1's: which field of a call's input says what it is about, by v1 kind.
// - Keys follow this repo's conventions where the plugin has an id; where it has none (steer, notice,
//   compaction, shell) the key is the entry's position among the turn's entries.
import { emptyBase, WIRE_LIMITS, type ConversationState, type DraftCall, type DraftTurn, type Entry, type Facts, type ToolKind, type ToolStatus } from '@gjetr-live/conversation';
import { codexVocabulary } from '@gjetr-live/plugin/turns';

const { CODEX_VOCABULARY } = codexVocabulary;
import { agentFormat } from '@gjetr-live/plugin/session';
import type { ConversationState as PluginState, SessionInfo as PluginInfo, ToolEntry, ToolKind as PluginKind, Turn as PluginTurn, TurnEntry } from '@gjetr-live/plugin/turns';

/** Claude's tool kinds, from the plugin's format. */
const CLAUDE_KINDS: Readonly<Record<string, PluginKind>> = agentFormat('claude')?.toolKinds ?? {};

export type Agent = 'claude-code' | 'codex';

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const lineCount = (s: string): number => (s === '' ? 0 : s.split('\n').length);

/** The plugin's kinds as v1's. */
const V1_KIND: Record<PluginKind, ToolKind> = {
	bash: 'command', read: 'read', edit: 'edit', write: 'write', grep: 'search', glob: 'search',
	webfetch: 'web', websearch: 'web', todo: 'todo', agent: 'agent', question: 'question', other: 'other',
};
/**
 * Names v1 shows by kind and the plugin's table leaves as `other`, because its view would draw them as
 * what they are not (a to-do list, a subagent's report).
 */
const V1_ONLY: Record<string, ToolKind> = { sendmessage: 'agent', taskcreate: 'todo', taskupdate: 'todo' };
/** transcript.ts ASYNC_LAUNCH_NOTICE and BACKGROUND_COMMAND_NOTICE. */
const LAUNCH = /^(async agent launched|command running in background with id:)/i;

function kindOf(name: string, agent: Agent): ToolKind {
	if (/^mcp__/.test(name)) return 'mcp';
	const key = name.trim().toLowerCase();
	if (agent === 'codex') return key === 'mcptoolcall' ? 'mcp' : V1_KIND[CODEX_VOCABULARY.toolKinds[key] ?? 'other'];
	const kind = CLAUDE_KINDS[key];
	return kind ? V1_KIND[kind] : (V1_ONLY[key] ?? 'other');
}

/** What a call is about, in one line: the first of its input's fields that says, by v1 kind. */
function titleOf(e: ToolEntry, kind: ToolKind): string {
	const pick = (...keys: string[]) => keys.map((k) => str(e.input[k])).find((v) => v) ?? '';
	if (/^mcp__/.test(e.name)) {
		const [, server, tool] = e.name.split('__');
		return `${server ?? ''} · ${tool ?? ''}`;
	}
	if (e.name === 'mcpToolCall') return `${str(e.input.server)} · ${str(e.input.tool)}`;
	if (e.name === 'webSearch') return str(e.input.query) || 'web search';
	switch (kind) {
		case 'read': case 'edit': case 'write': return pick('file_path', 'notebook_path', 'path');
		case 'search': return pick('pattern', 'query');
		case 'command': return pick('command', 'shell_id', 'bash_id');
		case 'web': return pick('query', 'url');
		case 'agent': return pick('description', 'prompt', 'message');
		case 'question': {
			const first = Array.isArray(e.input.questions) && isRec(e.input.questions[0]) ? e.input.questions[0] : {};
			return str(first.question);
		}
		default: return pick('description', 'command', 'file_path', 'path', 'query', 'pattern', 'url') || e.name;
	}
}

const msOf = (ts: string | undefined): number | undefined => {
	const ms = ts ? Date.parse(ts) : Number.NaN;
	return Number.isNaN(ms) ? undefined : ms;
};

function statusOf(e: ToolEntry, agent: Agent): ToolStatus {
	if (agent === 'claude-code' && e.status === 'pending') return 'running';
	return e.status;
}

function diffCounts(diff: string): { added: number; removed: number } {
	let added = 0;
	let removed = 0;
	for (const line of diff.split('\n')) {
		if (line.startsWith('+') && !line.startsWith('+++')) added++;
		else if (line.startsWith('-') && !line.startsWith('---')) removed++;
	}
	return { added, removed };
}

/** One plugin tool entry as gjetr-live draft entries (a Codex fileChange is one per file). */
function toolEntries(e: ToolEntry, agent: Agent, turnId: string): Entry[] {
	const status = statusOf(e, agent);
	const name = e.name;
	const lower = name.trim().toLowerCase();
	const input = e.input;
	if (agent === 'claude-code') {
		if (/^(edit|multiedit|write|notebookedit)$/.test(lower)) {
			const write = lower === 'write';
			const edits = Array.isArray(input.edits) ? input.edits.filter(isRec) : null;
			const lines = (k: string) => lineCount(str(input[k]));
			const added = write ? lines('content') : edits ? edits.reduce((a, x) => a + lineCount(str(x.new_string)), 0) : lines('new_string');
			const removed = write ? undefined : edits ? edits.reduce((a, x) => a + lineCount(str(x.old_string)), 0) : lines('old_string');
			return [{ t: 'change', id: e.id, path: str(input.file_path) || str(input.notebook_path), op: write ? 'created' : 'edited', added, ...(removed !== undefined ? { removed } : {}), status }];
		}
		if (lower === 'websearch' || lower === 'webfetch') {
			const links: Array<{ url: string }> = [];
			const url = str(input.url);
			if (url && /^https?:/.test(url)) links.push({ url });
			for (const m of (e.result ?? '').matchAll(/https?:\/\/[^\s)"'\]]+/g)) if (links.length < 20 && !links.some((l) => l.url === m[0])) links.push({ url: m[0] });
			return [{ t: 'sources', id: e.id, ...(str(input.query) ? { query: str(input.query) } : {}), links }];
		}
		if (lower === 'todowrite' && Array.isArray(input.todos)) {
			return [{ t: 'todo', id: e.id, items: input.todos.filter(isRec).map((x) => ({ text: str(x.content) || str(x.activeForm), status: (['pending', 'in_progress', 'completed'].includes(str(x.status)) ? str(x.status) : 'pending') as 'pending' })) }];
		}
		if (lower === 'askuserquestion' && Array.isArray(input.questions)) {
			const text = e.result ?? '';
			const questions = input.questions.filter(isRec).map((q) => {
				const options = (Array.isArray(q.options) ? q.options : []).map((o) => (isRec(o) ? str(o.label) : str(o))).filter(Boolean);
				const question = str(q.question);
				const a = new RegExp(`"${question.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"="([^"]*)"`).exec(text)?.[1] ?? '';
				const chosen = a ? a.split(', ').filter((x) => options.includes(x)) : [];
				return { ...(str(q.header) ? { header: str(q.header) } : {}), question, options, chosen, ...(a && !chosen.length ? { other: a } : {}) };
			});
			return [{ t: 'asked', id: e.id, dismissed: status === 'error' || status === 'declined', questions }];
		}
		if (lower === 'exitplanmode') {
			const outcome = status === 'done' ? 'approved' : status === 'error' || status === 'declined' ? 'rejected' : 'pending';
			return [{ t: 'plan', id: e.id, md: str(input.plan), outcome, ...(outcome === 'rejected' && e.result ? { feedback: e.result } : {}) }];
		}
	} else {
		if (name === 'fileChange' && Array.isArray(input.changes)) {
			return input.changes.filter(isRec).map((c, i) => {
				const kind = str(c.kind);
				return { t: 'change', id: `${e.id}:${i}`, path: str(c.path), op: kind === 'add' ? 'created' : kind === 'delete' ? 'deleted' : 'edited', ...diffCounts(str(c.diff)), status } as Entry;
			});
		}
		if (name === 'plan' && e.id === `plan:${turnId}`) {
			const todos = Array.isArray(input.todos) ? input.todos.filter(isRec) : [];
			return [{ t: 'todo', id: e.id, ...(str(input.explanation) ? { explanation: str(input.explanation) } : {}), items: todos.map((x) => ({ text: str(x.content), status: (['pending', 'in_progress', 'completed'].includes(str(x.status)) ? str(x.status) : 'pending') as 'pending' })) }];
		}
	}
	const kind = kindOf(name, agent);
	const startMs = msOf(e.startTs);
	const endMs = msOf(e.endTs);
	// Codex times a call itself; for Claude it is the time between the call and its answer.
	const durationMs = e.durationMs ?? (agent === 'claude-code' && startMs !== undefined && endMs !== undefined ? endMs - startMs : undefined);
	const call: DraftCall = {
		id: e.id, kind, name, title: titleOf(e, kind), status,
		...(startMs !== undefined ? { startMs } : {}),
		...(endMs !== undefined ? { endMs } : {}),
		...(durationMs !== undefined ? { durationMs } : {}),
	};
	const result = e.result;
	if (agent === 'codex') {
		if (e.row?.kind === 'command' && e.row.exitCode !== null) call.exitCode = e.row.exitCode;
		if (e.row?.kind === 'item') {
			call.kind = 'other';
			if (result !== null) call.raw = result;
		} else if (kind === 'command' && result !== null) call.output = result;
	} else {
		// A background launch's notice is no output: its notification says how it ended (gjetr-live does the same).
		const launch = result !== null && LAUNCH.test(result.trimStart());
		if ((kind === 'command' || kind === 'other' || kind === 'mcp') && result !== null && !launch) call.output = result;
		if (e.notification?.exitCode !== undefined) call.exitCode = e.notification.exitCode;
		else if (kind === 'command' && result !== null) {
			const code = /exit code (\d+)/i.exec(result)?.[1];
			if (code !== undefined) call.exitCode = Number(code);
			else if (status === 'done') call.exitCode = 0;
		}
		if (e.status === 'running') call.background = true;
		if (kind === 'agent' && /^(task|agent)$/.test(lower)) {
			const report = e.report ?? (launch || result === null ? '' : result);
			const md = report.slice(0, WIRE_LIMITS.report);
			const latest = e.subagent?.latest;
			const latestText = latest ? (latest.kind === 'text' ? latest.text : latest.name) : '';
			call.subagent = {
				label: str(input.subagent_type) || 'agent',
				running: e.subagent?.running ?? (status === 'running' || status === 'pending'),
				calls: e.subagent?.calls ?? 0,
				...(latestText ? { latest: latestText.slice(0, 160) } : {}),
				...(md ? { reportMd: md } : {}),
				...(report.length > md.length ? { reportCut: { omitted: report.length - md.length } } : {}),
			};
		}
	}
	return [{ t: 'call', id: e.id, call }];
}

function entriesOf(t: PluginTurn, agent: Agent): Entry[] {
	const out: Entry[] = [];
	t.entries.forEach((e: TurnEntry, i) => {
		switch (e.kind) {
			case 'text':
				out.push({ t: 'text', id: e.messageId, md: e.text, ...(e.phase ? { phase: e.phase } : {}) });
				return;
			case 'thinking':
				out.push({ t: 'thinking', id: agent === 'claude-code' ? `th:${e.messageId}` : e.messageId, md: e.text.trim() ? (agent === 'claude-code' ? e.text.trim() : e.text) : null });
				return;
			case 'tool':
				out.push(...toolEntries(e, agent, t.id));
				return;
			case 'steer':
				out.push({ t: 'steer', id: `steer${i}`, text: e.text, ...(e.spoken ? { spoken: true } : {}) });
				return;
			case 'image':
				out.push({ t: 'image', id: e.id, mediaType: e.mediaType || 'image', ref: e.id });
				return;
			case 'compaction':
				out.push({
					t: 'compaction', id: `compaction${i}`, md: e.summary || null,
					...(e.trigger ? { trigger: e.trigger } : {}),
					...(e.preTokens !== undefined ? { preTokens: e.preTokens } : {}),
					...(e.postTokens !== undefined ? { postTokens: e.postTokens } : {}),
				});
				return;
			case 'notice':
				out.push({ t: 'notice', id: `notice${i}`, text: e.text, tone: e.tone ?? 'info', at: e.at || new Date(0).toISOString() });
				return;
			case 'shell':
				out.push({ t: 'shell', id: `shell${i}`, command: e.command, stdout: e.stdout, stderr: e.stderr });
				return;
			case 'resume':
				return;
		}
	});
	if (t.diff !== undefined) out.push({ t: 'diff', id: `diff:${t.id}`, unified: t.diff, files: [...t.diff.matchAll(/^diff --git a\/(.+?) b\//gm)].map((m) => m[1]!) });
	return out;
}

/**
 * The turn's prompt. The plugin's "" means no prompt, but an image-only prompt and a bash-mode command
 * open a turn with "" too: those are a prompt of their images, and `! <command>` (gjetr-live's form).
 */
function promptOf(t: PluginTurn, images: number): DraftTurn['prompt'] {
	const facts = { ...(t.promptFacts?.spoken ? { spoken: true } : {}), ...(t.promptFacts?.mode ? { mode: t.promptFacts.mode } : {}) };
	if (t.prompt) return { text: t.prompt, ...facts, ...(images ? { images } : {}) };
	if (images) return { text: '', ...facts, images };
	const first = t.entries[0];
	if (first?.kind === 'shell') return { text: `! ${first.command}` };
	return null;
}

/** One plugin turn as a gjetr-live draft turn. */
export function draftTurn(t: PluginTurn, agent: Agent, newest: boolean): DraftTurn {
	const entries = entriesOf(t, agent);
	let images = 0;
	if (agent === 'claude-code') for (const e of t.entries) {
		if (e.kind !== 'image') break;
		images++;
	}
	return {
		id: t.id,
		prompt: promptOf(t, images),
		entries,
		byId: new Map(entries.map((e) => [e.id, e] as const)),
		live: !t.outcome && (agent === 'codex' || newest),
		...(t.outcome ? { outcome: t.outcome } : {}),
		...(t.ts ? { startedAt: t.ts } : {}),
		// When the turn ended, by the record that ended it. The plugin's `endTs` (the last reply) is not that.
		...(t.endedTs ? { endedAt: t.endedTs } : {}),
		...(t.workedMs !== undefined ? { workedMs: t.workedMs } : {}),
		...(t.waitedMs !== undefined ? { waitedMs: t.waitedMs } : {}),
	};
}

/**
 * The draft state over a plugin state, kept current turn by turn: the plugin folds its turns in place and
 * says which changed, so only those (and the turn that stopped or started being the newest) are drafted
 * again. Entries are new objects each time; nothing here is folded into.
 */
export class Drafts {
	readonly state: ConversationState = emptyBase();
	#agent: Agent;
	#dirty = new Set<string>();
	#all = true;
	#newest: string | null = null;
	#overlay: ((t: DraftTurn) => void) | undefined;

	/** `overlay` adds what the host knows and the plugin's turn does not (a call waiting on a server request). */
	constructor(agent: Agent, overlay?: (t: DraftTurn) => void) {
		this.#agent = agent;
		this.#overlay = overlay;
	}

	/** These turns changed; with no ids, everything did. */
	touch(ids?: Iterable<string>): void {
		if (!ids) this.#all = true;
		else for (const id of ids) this.#dirty.add(id);
	}

	/** The draft of `p` as it is now. */
	sync(p: PluginState): ConversationState {
		const had = this.state.byId;
		const byId = new Map<string, DraftTurn>();
		const last = p.turns.length - 1;
		const turns = p.turns.map((t, i) => {
			const newest = i === last;
			const old = had.get(t.id);
			const keep = old && !this.#all && !this.#dirty.has(t.id) && newest === (t.id === this.#newest);
			const d = keep ? old : draftTurn(t, this.#agent, newest);
			if (!keep) this.#overlay?.(d);
			byId.set(d.id, d);
			return d;
		});
		this.state.turns = turns;
		this.state.byId = byId;
		this.state.earlierIds = [...(p.window?.earlier ?? [])];
		this.state.raw = p.raw;
		this.#newest = p.turns.at(-1)?.id ?? null;
		this.#dirty.clear();
		this.#all = false;
		return this.state;
	}
}

/**
 * What the plugin's reading of a Claude transcript says of the session, as this host's facts. The plugin
 * keeps the newest value of each and not which record said it, so `asOf` is the record that usually does:
 * the model and the effort from a reply (the model from a `/model` command while only its name is known,
 * no id), the mode from a prompt.
 */
export function claudeFacts(info: PluginInfo, title: string | null): Facts {
	return {
		...(title ? { title } : {}),
		...(info.cwd ? { cwd: info.cwd } : {}),
		...(info.gitBranch ? { branch: info.gitBranch } : {}),
		...(info.agentVersion ? { version: info.agentVersion } : {}),
		...(info.model && (info.model.id || info.model.label)
			? { model: { value: info.model.id || info.model.label, ...(info.model.id && info.model.label && info.model.label !== info.model.id ? { label: info.model.label } : {}), asOf: info.model.id ? ('reply' as const) : ('command' as const) } }
			: {}),
		...(info.effort ? { effort: { value: info.effort, asOf: 'reply' as const } } : {}),
		...(info.permissionMode ? { mode: { value: info.permissionMode, asOf: 'prompt' as const } } : {}),
		...(info.contextUsed !== undefined && info.contextUsed > 0
			? { context: { used: info.contextUsed, ...(info.contextWindow ? { window: info.contextWindow.tokens, windowSource: info.contextWindow.source } : {}) } }
			: {}),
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
