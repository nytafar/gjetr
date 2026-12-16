// The plugin's turn model (vendor/obsidian-herdr/src/native/conversation.ts) projected onto protocol v1's
// turn (packages/conversation/src/model.ts). First draft of what the host uses once it parses with the
// plugin (ADR-0009, plan samling step 1.5): plugin Turn → gjetr-live DraftTurn → projectTurn(), so
// grouping, keys and wire cuts stay in the one place v1 already has them (packages/conversation/src/project.ts).
//
// Rules, in short:
// - Only what the plugin's model holds is used: see DROPPED and INVENTED below, which the comparison
//   report lists. Since nytafar/obsidian-herdr#224 the model holds the turn's end (outcome, endedTs,
//   workedMs, waitedMs), the prompt's mode and whether it was spoken, a call's times, a notice's tone, a
//   compaction's cause and a background command's exit code, and they are read from it.
// - Kinds come from the plugin's own tables (claude/format.ts and codex/vocabulary.ts `toolKinds`),
//   mapped onto v1's kinds. Titles are v1's: which field of a call's input says what it is about, by
//   v1 kind. Item shapes v1 has and the plugin's model folds into a tool call (change, sources, todo,
//   asked, plan) are rebuilt from the call's input and result.
// - Keys follow gjetr-live's conventions where the plugin has an id; where it has none (steer, notice,
//   compaction, shell) the key is the entry's position among the turn's entries.
import { CLAUDE_FORMAT } from '@plugin/agents/claude/format';
import { CODEX_VOCABULARY } from '@plugin/agents/codex/vocabulary';
import type { ToolEntry, ToolKind as PluginKind, Turn as PluginTurn, TurnEntry } from '@plugin/native/conversation';
import type { ToolKind, ToolStatus, Turn } from '@repo/packages/conversation/src/model.ts';
import { projectTurn, type ProjectOptions } from '@repo/packages/conversation/src/project.ts';
import { WIRE_LIMITS } from '@repo/packages/conversation/src/cuts.ts';
import type { DraftCall, DraftTurn, Entry } from '@repo/packages/conversation/src/state.ts';

export type Agent = 'claude-code' | 'codex';

/** Plugin fields the projection cannot carry onto v1. */
export const DROPPED = [
	'ToolEntry.input (all but the fields title, change, todo, asked, plan and sources are rebuilt from)',
	'ToolEntry.result for read/search/edit/write/web/agent/todo/question kinds (v1 carries output only for command/other/mcp, as gjetr-live does)',
	'ToolEntry.notification (taskId, kind, outputFile, at)',
	'ToolEntry.subagent.latest as an entry (only its text, cut to 160)',
	'ToolEntry.row.kind (v1 says it by kind/raw)',
	'ResumeEntry (cause, text, ts, endTs): v1 has no resume item',
	'ImageEntry.record and .index (folded into ref)',
	'Turn.headings (v1 keeps headings per text item; projectTurn recomputes them)',
	'Turn.diff position: v1 diff is an item; the plugin keeps one string per turn, so it goes last',
	'ConversationState.window, pendingQueue, raw (the session, not the turn)',
] as const;

/** v1 fields the projection has to make up, because the plugin's model has no value for them. */
export const INVENTED = [
	'Turn.n (position + earlier count)',
	'Turn.live (the newest turn without an outcome for Claude, unless the runtime says otherwise; any turn without an outcome for Codex)',
	'Turn.prompt null for prompt "" (plugin: "" = no prompt), except an image-only prompt ({text: "", images}) and a bash-mode turn ({text: "! <command>"})',
	'Prompt.images (Claude: leading image entries of the turn)',
	'Item keys for steer, notice, compaction, shell: entry position (plugin entries have no id)',
	'thinking key th:<messageId> for Claude (gjetr-live convention)',
	'NoticeItem.tone = info where the plugin gives none; NoticeItem.at = epoch 0 when the plugin has ""',
	'ToolCall.kind: the plugin\'s kind tables mapped (bash→command, grep/glob→search, webfetch/websearch→web; mcp__* → mcp), plus three names v1 shows by kind and the plugin does not (SendMessage→agent, TaskCreate/TaskUpdate→todo)',
	'ToolCall.title (the first input field that says what the call is about, by v1 kind; mcp: "server · tool")',
	'ToolCall.status pending→running for Claude (plugin "pending" = unanswered; v1 "pending" = awaiting approval)',
	'ToolCall.exitCode for a Claude command with no notification: "exit code N" in the result, 0 for a done command',
	'ToolCall.durationMs for Claude: the time between the call and its answer (the plugin holds both times)',
	'ToolCall.subagent for Claude Task/Agent: label from input.subagent_type, running from status, reportMd from report or result',
	'ToolCall.background (DraftCall) = Claude status running (the plugin marks a background launch running)',
	'ChangeItem added/removed counted from input (Claude) or the change diff (Codex); op from tool name / change kind',
	'SourcesItem links scraped from the result text, plus input.url',
	'AskedItem chosen/other parsed from the result text; dismissed = status error/declined',
	'PlanItem outcome from status (pending/approved/rejected); feedback = result when rejected',
	'TodoBlock items from input.todos',
	'DiffItem files parsed from the unified diff',
] as const;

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
	const kind = CLAUDE_FORMAT.toolKinds[key];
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

/** The plugin's turns as v1 turns, numbered after `earlier` turns not held. */
export function projectPluginTurns(turns: readonly PluginTurn[], agent: Agent, opts: ProjectOptions & { earlier?: number } = {}): Turn[] {
	const last = turns.length - 1;
	return turns.map((t, i) => projectTurn(draftTurn(t, agent, i === last), (opts.earlier ?? 0) + i + 1, { ...opts, newest: i === last }));
}
