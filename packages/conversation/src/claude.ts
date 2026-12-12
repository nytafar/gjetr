// claudeReducer: Claude Code transcript lines (JSONL) → the draft (design 05, 2.2-2.3, 5.2).
// Written new; the rules were learned from Gjetr Obsidian's transcript parser and its findings.
//
// - A turn starts at a human prompt: a string (or block list, U21) `user` line that is not meta,
//   that says a human sent it (`origin.kind: human`, a `promptSource`), or that no pending enqueue
//   of the same words preceded (U16). Its id is the line's uuid.
// - A steer is a `queued_command` attachment from a human: an entry in the running turn (U15).
// - Assistant text and thinking merge per `message.id` across lines (U18). A `tool_result` finds
//   its `tool_use` wherever it is (U19); text beside a result is feedback, never a prompt (U20).
// - The conversation is the branch the newest prompt hangs from: a prompt whose parent lies in an
//   older turn drops the turns after it (rewind, resend, U22).
// - `/clear` inside the file resets only as its whole envelope (U23). A compaction is a divider in
//   the turn (U24). Runtime notes are notices in the running turn, merged within 1 s (U25). A slash
//   command's own output is hidden, what it set goes to the facts (U26). Bash mode opens a turn
//   with a shell entry (U27). Task notifications end the call they name and never open a turn (U28).
// - Anything else counts as raw by type and is never an error (U29).
import { WIRE_LIMITS } from './cuts.ts';
import type { ToolKind } from './model.ts';
import {
	addEntry, Changes, cloneBase, countRaw, emptyBase, keepTail, newTurn, removeTurns,
	type ConversationState, type DraftCall, type DraftTurn, type Entry,
} from './state.ts';

type Json = Record<string, unknown>;
const isRec = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const ms = (iso: string): number | undefined => {
	const t = Date.parse(iso);
	return Number.isFinite(t) ? t : undefined;
};

export interface ClaudeState extends ConversationState {
	claude: {
		/** message.id → where its text and thinking went. */
		messages: Map<string, { turn: string; text?: string; thinking?: string }>;
		/** tool_use id → its turn and entry. */
		calls: Map<string, { turn: string; entry: string }>;
		/** record uuid → the turn it landed in (for the branch rule). */
		marks: Map<string, string>;
		/** Enqueued words not yet spent (human words and notifications). */
		enqueued: string[];
		/** Prompts waiting in Claude's own queue (U111): words and when. */
		inAgent: Array<{ text: string; at: string }>;
		/** The newest slash command typed, until its output says what it did. */
		command: string | null;
		/** Dequeues not yet paired with a prompt line. */
		dequeues: number;
		/** The dangling tool_use: the last call with no result in the newest turn. */
		lastNotice: { turn: string; entry: string; at: number } | null;
		sessionId: string | null;
		/** The newest away summary, for the voice (U31). */
		recap: { text: string; at: string } | null;
	};
}

export interface ClaudePending {
	/** The tool_use the agent waits on, if the transcript has one (it can lack it, U114). */
	callId: string;
	name: string;
	input: Json;
	turn: string;
}

const HUMAN_SOURCES = new Set(['typed', 'queued', 'sdk', 'suggestion_accepted', 'user']);
const TASK_NOTIFICATION = /<task-notification>/;
const CLEAR_ENVELOPE = /^\s*<command-name>\/clear<\/command-name>\s*(<command-message>clear<\/command-message>)?\s*(<command-args>\s*<\/command-args>)?\s*$/;
const COMMAND = /<command-name>([^<]*)<\/command-name>(?:[\s\S]*?<command-args>([\s\S]*?)<\/command-args>)?/;
const LOCAL_STDOUT = /^\s*<local-command-(stdout|stderr)>([\s\S]*?)<\/local-command-\1>\s*$/;
const BASH_INPUT = /^\s*<bash-input>([\s\S]*?)<\/bash-input>\s*$/;
const BASH_OUTPUT = /<bash-stdout>([\s\S]*?)<\/bash-stdout>\s*(?:<bash-stderr>([\s\S]*?)<\/bash-stderr>)?/;
const SYSTEM_REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/g;
const BACKGROUND_STARTED = /^command running in background with id:/i;
const ASYNC_AGENT = /^async agent launched/i;
const RECAP_TAIL = /\s*\(disable recaps in \/config\)\s*$/i;

const norm = (s: string) => s.replace(/\[Image #\d+\]/g, '').replace(/\s+/g, ' ').trim();

export function emptyClaude(window?: number): ClaudeState {
	return {
		...emptyBase(window),
		claude: { messages: new Map(), calls: new Map(), marks: new Map(), enqueued: [], inAgent: [], command: null, dequeues: 0, lastNotice: null, sessionId: null, recap: null },
	};
}

/** Tool name → kind and how it shows (U43). Unknown tools are named for themselves, never guessed. */
function toolKind(name: string): ToolKind {
	if (/^(read|notebookread|ls|view)$/i.test(name)) return 'read';
	if (/^(grep|glob|search|toolsearch)$/i.test(name)) return 'search';
	if (/^(edit|multiedit|notebookedit)$/i.test(name)) return 'edit';
	if (/^write$/i.test(name)) return 'write';
	if (/^(bash|bashoutput|killshell|killbash|powershell)$/i.test(name)) return 'command';
	if (/^(websearch|webfetch)$/i.test(name)) return 'web';
	if (/^(task|agent|sendmessage)$/i.test(name)) return 'agent';
	if (/^(todowrite|taskcreate|taskupdate)$/i.test(name)) return 'todo';
	if (/^askuserquestion$/i.test(name)) return 'question';
	if (/^mcp__/.test(name)) return 'mcp';
	return 'other';
}

function toolTitle(name: string, input: Json): string {
	const pick = (...keys: string[]) => keys.map((k) => str(input[k])).find((v) => v) ?? '';
	if (/^mcp__/.test(name)) {
		const [, server, tool] = name.split('__');
		return `${server ?? ''} · ${tool ?? ''}`;
	}
	switch (toolKind(name)) {
		case 'read': case 'edit': case 'write': return pick('file_path', 'notebook_path', 'path');
		case 'search': return pick('pattern', 'query');
		case 'command': return pick('command', 'shell_id', 'bash_id');
		case 'web': return pick('query', 'url');
		case 'agent': return pick('description', 'prompt', 'message');
		case 'question': return str((Array.isArray(input.questions) && isRec(input.questions[0]) ? input.questions[0] : {}).question);
		default: return pick('description', 'command', 'file_path', 'path', 'query', 'pattern', 'url') || name;
	}
}

function resultText(content: unknown): string {
	if (typeof content === 'string') return content;
	if (Array.isArray(content)) return content.map((b) => (isRec(b) && b.type === 'text' ? str(b.text) : '')).filter(Boolean).join('\n');
	return '';
}

function lineCount(s: string): number {
	return s === '' ? 0 : s.split('\n').length;
}

/** The turn new work goes into: the newest one, or a turn without a prompt when there is none. */
function current(s: ClaudeState, ch: Changes, id: string, at: string): DraftTurn {
	const t = s.turns.at(-1);
	if (t) return t;
	return newTurn(s, ch, `nop:${id}`, null, at || undefined);
}

function mark(s: ClaudeState, uuid: string, turn: string): void {
	if (uuid) s.claude.marks.set(uuid, turn);
}

function endPrevious(s: ClaudeState, ch: Changes): void {
	const t = s.turns.at(-1);
	if (t && t.live) {
		t.live = false;
		ch.touch(t.id);
	}
}

/** Opens a turn for a human prompt, after applying the branch rule (U22). */
function openTurn(s: ClaudeState, ch: Changes, line: Json, text: string, images: number): void {
	const uuid = str(line.uuid);
	const parent = str(line.parentUuid);
	const parentTurn = parent ? s.claude.marks.get(parent) : undefined;
	if (line.parentUuid === null && s.turns.length) {
		// Hangs from the root: a rewind to before the first prompt. Everything held is left behind.
		removeTurns(s, ch, s.turns.map((t) => t.id));
	} else if (parentTurn) {
		const i = s.turns.findIndex((t) => t.id === parentTurn);
		// The parent is in an older turn: the turns after it are a branch left behind.
		if (i >= 0 && i < s.turns.length - 1) removeTurns(s, ch, s.turns.slice(i + 1).map((t) => t.id));
	}
	if (s.removed.has(uuid) || s.byId.has(uuid)) return;
	endPrevious(s, ch);
	const at = str(line.timestamp);
	const mode = str(line.permissionMode);
	const t = newTurn(s, ch, uuid, { text, ...(mode ? { mode } : {}), ...(images ? { images } : {}) }, at || undefined);
	mark(s, uuid, t.id);
	if (mode) s.facts.mode = { value: mode, asOf: 'prompt' };
	// It landed: it is no longer waiting in Claude's queue.
	const n = norm(text);
	const k = s.claude.inAgent.findIndex((q) => norm(q.text) === n);
	if (k >= 0) s.claude.inAgent.splice(k, 1);
}

function notice(s: ClaudeState, ch: Changes, line: Json, text: string, tone: 'info' | 'warn' | 'recap'): void {
	if (!text.trim()) return;
	const at = str(line.timestamp);
	const t = current(s, ch, str(line.uuid), at);
	const last = s.claude.lastNotice;
	const atMs = ms(at) ?? 0;
	if (tone !== 'recap' && last && last.turn === t.id && atMs - last.at <= 1000) {
		const e = t.byId.get(last.entry);
		if (e && e.t === 'notice' && e.tone === tone) {
			e.text = `${e.text}\n${text}`.slice(0, 4000);
			last.at = atMs;
			ch.touch(t.id);
			return;
		}
	}
	const id = str(line.uuid) || `n${t.entries.length}`;
	addEntry(t, { t: 'notice', id, text: text.slice(0, 4000), tone, at: at || new Date(0).toISOString() });
	s.claude.lastNotice = { turn: t.id, entry: id, at: atMs };
	ch.touch(t.id);
}

function taskNotification(s: ClaudeState, ch: Changes, content: string): void {
	const field = (tag: string) => new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(content)?.[1]?.trim() ?? '';
	const id = field('tool-use-id');
	const status = field('status');
	const where = id ? s.claude.calls.get(id) : undefined;
	if (!where) return;
	const t = s.byId.get(where.turn);
	const e = t?.byId.get(where.entry);
	if (!t || !e || e.t !== 'call') return;
	const c = e.call;
	c.background = false;
	c.status = /fail|error|kill/i.test(status) ? 'error' : 'done';
	const code = /exit code (\d+)/.exec(field('summary'))?.[1];
	if (code !== undefined) c.exitCode = Number(code);
	if (c.subagent) c.subagent = { ...c.subagent, running: false };
	ch.touch(t.id);
}

function spendEnqueued(s: ClaudeState, text: string, pairsDequeue = false): boolean {
	const n = norm(text);
	const i = s.claude.enqueued.findIndex((q) => norm(q) === n);
	if (i < 0) return false;
	s.claude.enqueued.splice(i, 1);
	if (pairsDequeue && s.claude.dequeues > 0) s.claude.dequeues--;
	settleQueue(s);
	return true;
}

/**
 * A dequeue names no entry and is not always the oldest, so it spends entries only once the
 * dequeues not yet paired with a line cover every entry pending (learned from the plugin).
 */
function settleQueue(s: ClaudeState): void {
	if (s.claude.dequeues > 0 && s.claude.dequeues >= s.claude.enqueued.length) {
		s.claude.enqueued = [];
		s.claude.inAgent = [];
		s.claude.dequeues = 0;
	}
}

const INTERRUPTED = /^\s*\[Request interrupted by user[^\]]*\]\s*$/;

/** Claude's interrupt marker: the running turn ends as aborted (U65). */
function interrupted(s: ClaudeState, ch: Changes, line: Json): void {
	const t = s.turns.at(-1);
	if (!t) return;
	t.live = false;
	t.outcome = 'aborted';
	if (str(line.timestamp)) t.endedAt = str(line.timestamp);
	ch.touch(t.id);
}

function userString(s: ClaudeState, ch: Changes, line: Json, content: string): void {
	const at = str(line.timestamp);
	const uuid = str(line.uuid);
	if (line.isCompactSummary === true) {
		const t = current(s, ch, uuid, at);
		const md = content.replace(SYSTEM_REMINDER, '').trim();
		const last = [...t.entries].reverse().find((e) => e.t === 'compaction');
		if (last && last.t === 'compaction' && last.md === null) last.md = md || null;
		else addEntry(t, { t: 'compaction', id: uuid || `c${t.entries.length}`, md: md || null });
		mark(s, uuid, t.id);
		ch.touch(t.id);
		return;
	}
	if (TASK_NOTIFICATION.test(content)) {
		spendEnqueued(s, content);
		taskNotification(s, ch, content);
		return;
	}
	const local = LOCAL_STDOUT.exec(content);
	if (local) {
		commandOutput(s, local[2] ?? '');
		return;
	}
	const bashOut = BASH_OUTPUT.exec(content);
	if (bashOut) {
		const t = s.turns.at(-1);
		const sh = t ? [...t.entries].reverse().find((e) => e.t === 'shell') : undefined;
		if (t && sh && sh.t === 'shell') {
			sh.stdout = bashOut[1] ?? '';
			sh.stderr = bashOut[2] ?? '';
			mark(s, uuid, t.id);
			ch.touch(t.id);
		}
		return;
	}
	const bash = BASH_INPUT.exec(content);
	if (bash) {
		const command = (bash[1] ?? '').trim();
		openTurn(s, ch, line, `! ${command}`, 0);
		const t = s.byId.get(uuid);
		if (t) addEntry(t, { t: 'shell', id: uuid, command, stdout: null, stderr: '' });
		return;
	}
	if (line.isMeta === true) return;
	const cmd = COMMAND.exec(content);
	if (cmd) {
		if (CLEAR_ENVELOPE.test(content)) {
			// /clear in the file: everything before is gone (U23).
			removeTurns(s, ch, s.turns.map((t) => t.id));
			s.claude.messages.clear();
			s.claude.calls.clear();
			return;
		}
		const name = (cmd[1] ?? '').trim();
		const args = (cmd[2] ?? '').trim();
		s.claude.command = name;
		openTurn(s, ch, line, args ? `${name} ${args}` : name, 0);
		return;
	}
	if (INTERRUPTED.test(content)) return interrupted(s, ch, line);
	const human = isRec(line.origin) && line.origin.kind === 'human' || HUMAN_SOURCES.has(line.promptSource as string);
	const injected = spendEnqueued(s, content, true);
	if (injected && !human) {
		// Injected content (an enqueue of these words preceded and nothing says a human sent it).
		mark(s, uuid, s.turns.at(-1)?.id ?? '');
		return;
	}
	openTurn(s, ch, line, content, 0);
}

function commandOutput(s: ClaudeState, out: string): void {
	const cmd = s.claude.command;
	s.claude.command = null;
	// «Set model to `Haiku 5.5`» / «Kept model as `Sonnet 5.5`»: the label Claude shows.
	const clean = out.replace(/\x1b\[[0-9;]*m/g, '');
	const model = /(?:Set model to|Kept model as)\s+`([^`]+)`/i.exec(clean)?.[1] ?? /Set model to\s+(\S+)/i.exec(clean)?.[1];
	if (model && (cmd === '/model' || cmd === null)) s.facts.model = { value: model, asOf: 'command' };
	const effort = /(?:Set effort level to|effort(?: level)? set to)\s+(\w+)/i.exec(clean)?.[1];
	if (effort) s.facts.effort = { value: effort.toLowerCase(), asOf: 'command' };
}

function userBlocks(s: ClaudeState, ch: Changes, line: Json, blocks: unknown[]): void {
	const uuid = str(line.uuid);
	const at = str(line.timestamp);
	const results = blocks.filter((b): b is Json => isRec(b) && b.type === 'tool_result');
	if (results.length) {
		const feedback = blocks.filter((b): b is Json => isRec(b) && b.type === 'text').map((b) => str(b.text)).join('\n').trim();
		for (const r of results) toolResult(s, ch, line, r, feedback);
		const t0 = results[0] ? s.claude.calls.get(str(results[0].tool_use_id)) : undefined;
		mark(s, uuid, t0?.turn ?? s.turns.at(-1)?.id ?? '');
		void at;
		return;
	}
	if (line.isMeta === true) return;
	const text = blocks.filter((b): b is Json => isRec(b) && b.type === 'text').map((b) => str(b.text)).join('\n');
	const images = blocks.filter((b) => isRec(b) && b.type === 'image').length;
	if (!text.trim() && !images) return;
	if (INTERRUPTED.test(text)) return interrupted(s, ch, line);
	if (TASK_NOTIFICATION.test(text)) return taskNotification(s, ch, text);
	openTurn(s, ch, line, text, images);
	const t = s.byId.get(uuid);
	if (t) blocks.forEach((b, i) => {
		if (isRec(b) && b.type === 'image' && isRec(b.source)) addEntry(t, { t: 'image', id: `${uuid}:${i}`, mediaType: str(b.source.media_type) || 'image', ref: `${uuid}:${i}` });
	});
}

function toolResult(s: ClaudeState, ch: Changes, line: Json, r: Json, feedback: string): void {
	const id = str(r.tool_use_id);
	const where = s.claude.calls.get(id);
	if (!where) return;
	const t = s.byId.get(where.turn);
	const e = t?.byId.get(where.entry);
	if (!t || !e) return;
	const text = resultText(r.content);
	const isError = r.is_error === true;
	const endMs = ms(str(line.timestamp));
	const rejected = /The user doesn't want to proceed with this tool use|tool use was rejected/i.test(text);
	const status = rejected ? 'declined' : isError ? 'error' : 'done';
	ch.touch(t.id);
	if (e.t === 'call') {
		const c = e.call;
		c.endMs = endMs;
		if (c.startMs !== undefined && endMs !== undefined) c.durationMs = endMs - c.startMs;
		if (c.kind === 'command' && BACKGROUND_STARTED.test(text.trim())) {
			c.background = true;
			c.status = 'running';
			return;
		}
		if (c.kind === 'agent' && ASYNC_AGENT.test(text.trim())) {
			c.background = true;
			c.status = 'running';
			if (c.subagent) c.subagent = { ...c.subagent, running: true };
			return;
		}
		c.status = status;
		if (c.kind === 'command' || c.kind === 'other' || c.kind === 'mcp') c.output = keepTail(text);
		if (c.kind === 'agent' && c.subagent) {
			const report = text.slice(0, WIRE_LIMITS.report);
			c.subagent = { ...c.subagent, running: false, ...(report ? { reportMd: report } : {}), ...(text.length > report.length ? { reportCut: { omitted: text.length - report.length } } : {}) };
		}
		const code = /exit code (\d+)/i.exec(text)?.[1];
		if (c.kind === 'command' && code !== undefined) c.exitCode = Number(code);
		else if (c.kind === 'command' && !isError && status === 'done') c.exitCode = 0;
		return;
	}
	if (e.t === 'change') e.status = status;
	else if (e.t === 'plan') {
		e.outcome = rejected || isError ? 'rejected' : 'approved';
		if (feedback || (isError && text && !rejected)) e.feedback = feedback || text;
	} else if (e.t === 'asked') {
		e.dismissed = rejected || isError;
		const answers = isRec(r.toolUseResult) && isRec(r.toolUseResult.answers) ? (r.toolUseResult.answers as Json) : null;
		for (const q of e.questions) {
			const a = answers ? str(answers[q.question]) : (new RegExp(`"${q.question.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"="([^"]*)"`).exec(text)?.[1] ?? '');
			if (!a) continue;
			const chosen = a.split(', ').filter((x) => q.options.includes(x));
			q.chosen = chosen.length ? chosen : [];
			if (!chosen.length) q.other = a;
		}
	} else if (e.t === 'sources') {
		const links = [...text.matchAll(/https?:\/\/[^\s)"'\]]+/g)].map((m) => m[0]);
		for (const url of links) if (e.links.length < 20 && !e.links.some((l) => l.url === url)) e.links.push({ url });
	}
}

function assistant(s: ClaudeState, ch: Changes, line: Json): void {
	const msg = isRec(line.message) ? line.message : {};
	const uuid = str(line.uuid);
	const at = str(line.timestamp);
	const mid = str(msg.id) || uuid;
	const t = (() => {
		const known = s.claude.messages.get(mid);
		return (known && s.byId.get(known.turn)) || current(s, ch, uuid, at);
	})();
	mark(s, uuid, t.id);
	const slot = s.claude.messages.get(mid) ?? { turn: t.id };
	s.claude.messages.set(mid, slot);
	const model = str(msg.model);
	if (model && model !== '<synthetic>') s.facts.model = { value: model, asOf: 'reply' };
	const usage = isRec(msg.usage) ? msg.usage : null;
	if (usage && line.isSidechain !== true && model !== '<synthetic>') {
		const used = (num(usage.input_tokens) ?? 0) + (num(usage.cache_creation_input_tokens) ?? 0) + (num(usage.cache_read_input_tokens) ?? 0);
		if (used > 0) s.facts.context = { ...(s.facts.context ?? {}), used };
	}
	if (line.isApiErrorMessage === true) {
		const text = (Array.isArray(msg.content) ? msg.content : []).map((b) => (isRec(b) ? str(b.text) : '')).join('\n');
		notice(s, ch, line, text || 'API error', 'warn');
		return;
	}
	const blocks = Array.isArray(msg.content) ? msg.content : typeof msg.content === 'string' ? [{ type: 'text', text: msg.content }] : [];
	for (const b of blocks) {
		if (!isRec(b)) continue;
		if (b.type === 'text') {
			const text = str(b.text);
			if (!slot.text) {
				slot.text = mid;
				addEntry(t, { t: 'text', id: mid, md: text });
			} else {
				const e = t.byId.get(slot.text);
				if (e && e.t === 'text') e.md = e.md ? `${e.md}\n\n${text}` : text;
			}
		} else if (b.type === 'thinking' || b.type === 'redacted_thinking') {
			const text = str(b.thinking).trim();
			if (!slot.thinking) {
				slot.thinking = `th:${mid}`;
				addEntry(t, { t: 'thinking', id: slot.thinking, md: text || null });
			} else {
				const e = t.byId.get(slot.thinking);
				if (e && e.t === 'thinking' && text) e.md = e.md ? `${e.md}\n\n${text}` : text;
			}
		} else if (b.type === 'tool_use') {
			toolUse(s, t, str(b.id), str(b.name), isRec(b.input) ? b.input : {}, at);
		}
	}
	ch.touch(t.id);
}

function toolUse(s: ClaudeState, t: DraftTurn, id: string, name: string, input: Json, at: string): void {
	if (!id || s.claude.calls.has(id)) return;
	s.claude.calls.set(id, { turn: t.id, entry: id });
	const kind = toolKind(name);
	if (/^(edit|multiedit|write|notebookedit)$/i.test(name)) {
		const path = str(input.file_path) || str(input.notebook_path);
		const lines = (k: string) => lineCount(str(input[k]));
		const edits = Array.isArray(input.edits) ? input.edits.filter(isRec) : null;
		const added = /^write$/i.test(name) ? lines('content') : edits ? edits.reduce((a, e) => a + lineCount(str(e.new_string)), 0) : lines('new_string');
		const removed = /^write$/i.test(name) ? undefined : edits ? edits.reduce((a, e) => a + lineCount(str(e.old_string)), 0) : lines('old_string');
		addEntry(t, { t: 'change', id, path, op: /^write$/i.test(name) ? 'created' : 'edited', added, ...(removed !== undefined ? { removed } : {}), status: 'running' });
		return;
	}
	if (/^(websearch|webfetch)$/i.test(name)) {
		const url = str(input.url);
		addEntry(t, { t: 'sources', id, ...(str(input.query) ? { query: str(input.query) } : {}), links: url && /^https?:/.test(url) ? [{ url }] : [] });
		return;
	}
	if (/^todowrite$/i.test(name) && Array.isArray(input.todos)) {
		const items = input.todos.filter(isRec).map((x) => ({
			text: str(x.content) || str(x.activeForm),
			status: (['pending', 'in_progress', 'completed'].includes(str(x.status)) ? str(x.status) : 'pending') as 'pending' | 'in_progress' | 'completed',
		}));
		addEntry(t, { t: 'todo', id, items });
		return;
	}
	if (/^askuserquestion$/i.test(name) && Array.isArray(input.questions)) {
		const questions = input.questions.filter(isRec).map((q) => ({
			...(str(q.header) ? { header: str(q.header) } : {}),
			question: str(q.question),
			options: (Array.isArray(q.options) ? q.options : []).map((o) => (isRec(o) ? str(o.label) : str(o))).filter(Boolean),
			chosen: [] as string[],
		}));
		addEntry(t, { t: 'asked', id, dismissed: false, questions });
		return;
	}
	if (/^exitplanmode$/i.test(name)) {
		addEntry(t, { t: 'plan', id, md: str(input.plan), outcome: 'pending' });
		return;
	}
	const call: DraftCall = { id, kind, name, title: toolTitle(name, input), status: 'running', ...(ms(at) !== undefined ? { startMs: ms(at)! } : {}) };
	if (kind === 'agent' && /^(task|agent)$/i.test(name)) call.subagent = { label: str(input.subagent_type) || 'agent', running: true, calls: 0 };
	if (kind === 'command' && input.run_in_background === true) call.background = true;
	addEntry(t, { t: 'call', id, call });
}

function attachment(s: ClaudeState, ch: Changes, line: Json): void {
	const a = isRec(line.attachment) ? line.attachment : {};
	const type = str(a.type);
	const uuid = str(line.uuid);
	if (type === 'queued_command') {
		const prompt = a.prompt;
		const text = typeof prompt === 'string' ? prompt : Array.isArray(prompt) ? prompt.map((b) => (isRec(b) && b.type === 'text' ? str(b.text) : '')).join('\n') : '';
		if (TASK_NOTIFICATION.test(text)) {
			spendEnqueued(s, text);
			taskNotification(s, ch, text);
			return;
		}
		const human = isRec(a.origin) && a.origin.kind === 'human' || (a.commandMode === 'prompt' && !a.origin);
		if (!human || !text.trim()) return;
		spendEnqueued(s, text);
		const n = norm(text);
		const k = s.claude.inAgent.findIndex((q) => norm(q.text) === n);
		if (k >= 0) s.claude.inAgent.splice(k, 1);
		const t = current(s, ch, uuid, str(line.timestamp));
		addEntry(t, { t: 'steer', id: uuid || `s${t.entries.length}`, text });
		mark(s, uuid, t.id);
		ch.touch(t.id);
		return;
	}
	if (type === 'model' && str(a.model)) s.facts.model = { value: str(a.model), asOf: 'live' };
	if (uuid && s.turns.length) mark(s, uuid, s.turns.at(-1)!.id);
}

function system(s: ClaudeState, ch: Changes, line: Json): void {
	const sub = str(line.subtype);
	const uuid = str(line.uuid);
	const at = str(line.timestamp);
	if (sub === 'turn_duration') {
		const t = s.turns.at(-1);
		if (!t) return;
		const worked = num(line.durationMs);
		if (worked !== undefined) t.workedMs = worked;
		if (at) t.endedAt = at;
		const wall = t.startedAt && at ? (ms(at) ?? 0) - (ms(t.startedAt) ?? 0) : undefined;
		if (wall !== undefined && worked !== undefined && wall - worked > 10_000) t.waitedMs = wall - worked;
		t.live = false;
		if (!t.outcome) t.outcome = 'completed';
		mark(s, uuid, t.id);
		ch.touch(t.id);
		return;
	}
	if (sub === 'away_summary') {
		const text = str(line.content).replace(RECAP_TAIL, '').trim();
		s.claude.recap = { text, at };
		notice(s, ch, line, text, 'recap');
		return;
	}
	if (sub === 'compact_boundary') {
		const meta = isRec(line.compactMetadata) ? line.compactMetadata : {};
		const t = current(s, ch, uuid, at);
		const trigger = str(meta.trigger);
		addEntry(t, {
			t: 'compaction', id: uuid || `c${t.entries.length}`, md: null,
			...(trigger === 'auto' || trigger === 'manual' ? { trigger } : {}),
			...(num(meta.preTokens) !== undefined ? { preTokens: num(meta.preTokens)! } : {}),
			...(num(meta.postTokens) !== undefined ? { postTokens: num(meta.postTokens)! } : {}),
		});
		mark(s, uuid, t.id);
		ch.touch(t.id);
		return;
	}
	if (sub === 'local_command') {
		const content = str(line.content);
		const out = LOCAL_STDOUT.exec(content);
		if (out) commandOutput(s, out[2] ?? '');
		else {
			const cmd = COMMAND.exec(content);
			if (cmd) s.claude.command = (cmd[1] ?? '').trim();
		}
		if (s.turns.length) mark(s, uuid, s.turns.at(-1)!.id);
		return;
	}
	if (sub === 'informational' || sub === 'api_error' || sub === 'model_refusal_fallback') {
		const text = str(line.content) || (isRec(line.error) ? str(line.error.message) : '');
		notice(s, ch, line, text, sub === 'informational' ? 'info' : 'warn');
		return;
	}
	if (s.turns.length) mark(s, uuid, s.turns.at(-1)!.id);
	if (sub !== 'stop_hook_summary') countRaw(s, `system:${sub || '?'}`);
}

function queueOperation(s: ClaudeState, line: Json): void {
	const op = str(line.operation);
	const content = str(line.content);
	if (op === 'enqueue') {
		s.claude.enqueued.push(content);
		if (content && !TASK_NOTIFICATION.test(content) && s.turns.at(-1)?.live) s.claude.inAgent.push({ text: content, at: str(line.timestamp) });
	} else if (op === 'remove' || op === 'popAll') {
		if (content) {
			spendEnqueued(s, content);
			const n = norm(content);
			s.claude.inAgent = s.claude.inAgent.filter((q) => norm(q.text) !== n);
		} else if (op === 'popAll') {
			s.claude.enqueued = [];
			s.claude.inAgent = [];
		}
	} else if (op === 'dequeue') s.claude.dequeues++;
	settleQueue(s);
}

function reduceLine(s: ClaudeState, ch: Changes, raw: string): void {
	if (!raw.trim()) return;
	let line: unknown;
	try {
		line = JSON.parse(raw);
	} catch {
		countRaw(s, '(unparsed)');
		return;
	}
	if (!isRec(line)) return countRaw(s, '(untyped)');
	const type = typeof line.type === 'string' ? line.type : '';
	if (!type) return countRaw(s, '(untyped)');
	if (line.isSidechain === true) return countRaw(s, `sidechain:${type}`);
	if (typeof line.sessionId === 'string' && line.sessionId) s.claude.sessionId = line.sessionId;
	if (typeof line.version === 'string' && line.version) s.facts.version = line.version;
	if (typeof line.cwd === 'string' && line.cwd) s.facts.cwd = line.cwd;
	if (typeof line.gitBranch === 'string' && line.gitBranch) s.facts.branch = line.gitBranch;
	reduceTyped(s, ch, line, type);
	// Every record lands somewhere: a later prompt may hang from it (the branch rule).
	const uuid = str(line.uuid);
	const last = s.turns.at(-1);
	if (uuid && last && !s.claude.marks.has(uuid)) s.claude.marks.set(uuid, last.id);
}

function reduceTyped(s: ClaudeState, ch: Changes, line: Json, type: string): void {
	switch (type) {
		case 'user': {
			const msg = isRec(line.message) ? line.message : {};
			if (typeof msg.content === 'string') return userString(s, ch, line, msg.content);
			if (Array.isArray(msg.content)) return userBlocks(s, ch, line, msg.content);
			return countRaw(s, 'user:?');
		}
		case 'assistant':
			return assistant(s, ch, line);
		case 'attachment':
			return attachment(s, ch, line);
		case 'system':
			return system(s, ch, line);
		case 'queue-operation':
			return queueOperation(s, line);
		case 'permission-mode':
			if (str(line.permissionMode)) s.facts.mode = { value: str(line.permissionMode), asOf: 'live' };
			return;
		case 'ai-title':
			if (str(line.aiTitle) && !s.facts.title) s.facts.title = str(line.aiTitle);
			return;
		case 'custom-title':
			if (str(line.customTitle)) s.facts.title = str(line.customTitle);
			return;
		case 'summary':
			if (str(line.summary) && !s.facts.title) s.facts.title = str(line.summary);
			return;
		case 'last-prompt':
		case 'file-history-snapshot':
		case 'mode':
			return;
		default:
			countRaw(s, type);
	}
}

/** The call the newest turn waits on, if the transcript shows one (U113-U114). */
export function claudePending(s: ClaudeState): ClaudePending | null {
	const t = s.turns.at(-1);
	if (!t) return null;
	for (let i = t.entries.length - 1; i >= 0; i--) {
		const e = t.entries[i]!;
		const id = e.id;
		const pendingCall = e.t === 'call' && (e.call.status === 'running' || e.call.status === 'pending') && !e.call.background;
		const pendingOther = (e.t === 'asked' && !e.questions.some((q) => q.chosen.length || q.other) && !e.dismissed) || (e.t === 'plan' && e.outcome === 'pending') || (e.t === 'change' && e.status === 'running');
		if (pendingCall || pendingOther) return { callId: id, name: e.t === 'call' ? e.call.name : e.t, input: {}, turn: t.id };
	}
	return null;
}

export interface ConversationReducer<I, S extends ConversationState> {
	empty(window?: number): S;
	/** Folds input in place. Never throws. */
	reduce(state: S, batch: readonly I[]): { changed: readonly string[]; removed: readonly string[] };
	/** For previews of unfinished input: a copy that shares nothing with the state. */
	fork(state: S): S;
}

export const claudeReducer: ConversationReducer<string, ClaudeState> = {
	empty: emptyClaude,
	reduce(state, batch) {
		const ch = new Changes();
		for (const line of batch) {
			try {
				reduceLine(state, ch, line);
			} catch {
				countRaw(state, '(failed)');
			}
		}
		return ch.result();
	},
	fork(state) {
		const base = cloneBase(state);
		const c = state.claude;
		return {
			...base,
			claude: {
				...c,
				messages: new Map([...c.messages].map(([k, v]) => [k, { ...v }])),
				calls: new Map(c.calls),
				marks: new Map(c.marks),
				enqueued: [...c.enqueued],
				inAgent: [...c.inAgent],
				lastNotice: c.lastNotice ? { ...c.lastNotice } : null,
			},
		};
	},
};

export type { Entry };
