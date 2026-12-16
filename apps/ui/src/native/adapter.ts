// The host's session model in the plugin's terms (design 07, F2): the adapter seam the plugin itself uses
// for Codex (ADR-0010), fed from `packages/conversation` instead of a transcript or a thread.
//
// Nothing is parsed here. The host has read the agent's source already and sends finished turns (design
// 05, 4.1); this only moves each field to where the plugin's model keeps it. Where the host sends less
// than a transcript holds, the plugin gets what the host has and says no more:
//
// - A tool call's input is rebuilt from its one-line title, under the field the plugin's kind table reads
//   for that kind (`file_path`, `command`, `pattern`, ...). The plugin shows a call by that field anyway.
// - A change is a write or an edit of its path (Claude), or a `fileChange` naming it (Codex).
// - Search sources become the `Links:` line the plugin reads off a `WebSearch` result.
// - A plan is its Markdown as prose, with a line for how it was answered.
// - What the host cut (design 05, 4.7) ends with a line saying how much.
//
// Pure: no DOM, no bridge. Turns are converted once per host turn object (a changed turn is a new object).
import type { Item, PendingRequest as HostRequest, SessionInfo as HostInfo, ToolCall, Turn as HostTurn, WaitingAnswer as HostAnswer } from '@gjetr-live/conversation';
import { turnHeadings, type SessionInfo, type ToolEntry, type Turn, type TurnEntry } from '@plugin/native/conversation';
import type { PendingQuestion, PendingRequest, WaitingAnswer } from '@plugin/native/pendingRequest';
import type { BlockKind } from '@plugin/native/sessionWatcher';
import type { AgentStatus } from '@plugin/herdr/types.gen';
import type { HostView } from './hostSession';
import type { Attention, SessionPhase } from './bridge';

type Agent = HostView['agent'];

/** What the host left out of a text it cut, as the reader's last line. */
export function cutNote(omitted: number | undefined): string {
	if (!omitted) return '';
	return `\n\n*… ${omitted.toLocaleString('en')} more characters are not shown on the phone.*`;
}

const withCut = (text: string, cut?: { omitted: number }): string => text + cutNote(cut?.omitted);

/** The agent's own name for a kind of call the host made from an item rather than a tool. */
const NAMES: Record<Agent, { write: string; edit: string; search: string; todo: string; question: string }> = {
	'claude-code': { write: 'Write', edit: 'Edit', search: 'WebSearch', todo: 'TodoWrite', question: 'AskUserQuestion' },
	codex: { write: 'fileChange', edit: 'fileChange', search: 'webSearch', todo: 'plan', question: 'AskUserQuestion' },
};

/** A call's input, as far as its title says it: under the field the plugin reads for its kind. */
export function inputOf(call: ToolCall, agent: Agent): Record<string, unknown> {
	const title = call.title;
	switch (call.kind) {
		case 'read':
		case 'edit':
		case 'write':
			return title ? { file_path: title } : {};
		case 'search':
			return title ? { pattern: title } : {};
		case 'command':
			return title ? { command: title } : {};
		case 'web':
			return /^https?:\/\//.test(title) ? { url: title } : title ? { query: title } : {};
		case 'agent':
			return title ? { description: title } : {};
		case 'question':
			return title ? { questions: [{ question: title, options: [] }] } : {};
		case 'mcp':
			// Claude's name says the server and the tool already; Codex's is the item type.
			return agent === 'codex' && title ? { description: title } : {};
		default:
			return title && title !== call.name ? { description: title } : {};
	}
}

const RUNNING = new Set(['pending', 'running']);

export function toolEntry(call: ToolCall, agent: Agent): ToolEntry {
	const output = call.output !== undefined ? (call.outputCut ? `…\n${call.output}` : call.output) : undefined;
	const entry: ToolEntry = {
		kind: 'tool',
		id: call.id,
		name: call.name,
		input: inputOf(call, agent),
		result: output ?? (call.raw !== undefined ? call.raw : RUNNING.has(call.status) ? null : ''),
		status: call.status,
		notification: null,
		report: call.subagent?.reportMd !== undefined ? withCut(call.subagent.reportMd, call.subagent.reportCut) : null,
	};
	if (call.continues) entry.continues = call.continues;
	if (call.durationMs !== undefined) entry.durationMs = call.durationMs;
	if (agent === 'codex' && call.kind === 'command') entry.row = { kind: 'command', exitCode: call.exitCode ?? null };
	else if (agent === 'codex' && call.raw !== undefined) entry.row = { kind: 'item' };
	if (call.subagent) {
		const latest = call.subagent.latest;
		entry.subagent = {
			running: call.subagent.running,
			calls: call.subagent.calls,
			latest: latest ? { kind: 'text', messageId: `${call.id}:latest`, text: latest } : null,
		};
	}
	return entry;
}

function done(status: ToolCall['status']): string | null {
	return RUNNING.has(status) ? null : '';
}

/** One host item as the plugin's entries (most are one; a tool group is one per call). */
export function entriesOf(item: Item, agent: Agent, turn: { diff?: string }): TurnEntry[] {
	const names = NAMES[agent];
	switch (item.t) {
		case 'text':
			return [{ kind: 'text', messageId: item.key, text: withCut(item.md, item.cut), ...(item.phase ? { phase: item.phase } : {}) }];
		case 'thinking':
			return [{ kind: 'thinking', messageId: item.key, text: item.md ?? '' }];
		case 'tools': {
			const entries: TurnEntry[] = item.calls.map((call) => toolEntry(call, agent));
			if (item.more) entries.push({ kind: 'notice', text: `${item.more} more calls in this group are not shown on the phone.`, at: '' });
			return entries;
		}
		case 'change': {
			const name = item.op === 'created' ? names.write : names.edit;
			const input =
				agent === 'codex'
					? { changes: [{ path: item.path, kind: item.op === 'created' ? 'add' : item.op === 'deleted' ? 'delete' : 'update' }] }
					: { file_path: item.path };
			return [{ kind: 'tool', id: item.key, name, input, result: done(item.status), status: item.status, notification: null, report: null }];
		}
		case 'sources': {
			const links = item.links.map((l) => ({ title: l.title ?? l.url, url: l.url }));
			const result = `Web search results for query: "${item.query ?? ''}"\n\nLinks: ${JSON.stringify(links)}`;
			return [{ kind: 'tool', id: item.key, name: names.search, input: item.query ? { query: item.query } : {}, result, status: 'done', notification: null, report: null }];
		}
		case 'steer':
			return [{ kind: 'steer', text: withCut(item.text, item.cut), ...(item.spoken ? { spoken: true } : {}) }];
		case 'notice':
			return [{ kind: 'notice', text: item.text, at: item.at, ...(item.tone !== 'info' ? { tone: item.tone } : {}) }];
		case 'compaction':
			return [
				{
					kind: 'compaction',
					summary: item.md ?? '',
					...(item.trigger ? { trigger: item.trigger } : {}),
					...(item.preTokens !== undefined ? { preTokens: item.preTokens } : {}),
					...(item.postTokens !== undefined ? { postTokens: item.postTokens } : {}),
				},
			];
		case 'shell':
			return [{ kind: 'shell', command: item.command, stdout: item.stdout === null ? null : withCut(item.stdout, item.cut), stderr: item.stderr }];
		case 'todo':
			return [
				{
					kind: 'tool',
					id: item.key,
					name: names.todo,
					input: { todos: item.items.map((i) => ({ content: i.text, status: i.status })) },
					result: '',
					status: 'done',
					notification: null,
					report: null,
				},
			];
		case 'asked': {
			const answers = item.questions.map((q) => `"${q.question}"="${[...q.chosen, ...(q.other ? [q.other] : [])].join(', ')}"`).join(', ');
			return [
				{
					kind: 'tool',
					id: item.key,
					name: names.question,
					input: { questions: item.questions.map((q) => ({ question: q.question, header: q.header ?? '', options: q.options.map((label) => ({ label })) })) },
					result: item.dismissed ? 'The user dismissed the question.' : `User has answered your questions: ${answers}.`,
					status: item.dismissed ? 'declined' : 'done',
					notification: null,
					report: null,
				},
			];
		}
		case 'plan': {
			const entries: TurnEntry[] = [{ kind: 'text', messageId: item.key, text: withCut(item.md, item.cut) }];
			if (item.outcome === 'approved') entries.push({ kind: 'notice', text: 'Plan approved.', at: '' });
			if (item.outcome === 'rejected') entries.push({ kind: 'notice', text: item.feedback ? `Plan sent back: ${item.feedback}` : 'Plan sent back.', at: '' });
			return entries;
		}
		case 'diff':
			turn.diff = item.unified;
			return [];
		case 'image':
			return [{ kind: 'image', id: item.key, record: item.ref, index: 0, mediaType: item.mediaType }];
	}
}

/** One host turn as the plugin's. */
export function pluginTurn(t: HostTurn, agent: Agent): Turn {
	const extra: { diff?: string } = {};
	const entries = t.items.flatMap((item) => entriesOf(item, agent, extra));
	return {
		id: t.id,
		prompt: t.prompt ? withCut(t.prompt.text, t.prompt.cut) : '',
		entries,
		headings: turnHeadings(entries),
		...(t.outcome ? { outcome: t.outcome } : {}),
		...(extra.diff !== undefined ? { diff: extra.diff } : {}),
		...(t.startedAt ? { ts: t.startedAt } : {}),
		// v1 has one end time, the record that ended the turn: the plugin's `endedTs`, and its last-reply time too.
		...(t.endedAt ? { endTs: t.endedAt, endedTs: t.endedAt } : {}),
		...(t.workedMs !== undefined ? { workedMs: t.workedMs } : {}),
		...(t.waitedMs !== undefined ? { waitedMs: t.waitedMs } : {}),
		...(t.prompt?.mode || t.prompt?.spoken
			? { promptFacts: { ...(t.prompt.mode ? { mode: t.prompt.mode } : {}), ...(t.prompt.spoken ? { spoken: true } : {}) } }
			: {}),
	};
}

/** Converts turns once per host turn object. */
export class TurnCache {
	private readonly cache = new WeakMap<HostTurn, Turn>();
	turn(t: HostTurn, agent: Agent): Turn {
		let turn = this.cache.get(t);
		if (!turn) {
			turn = pluginTurn(t, agent);
			this.cache.set(t, turn);
		}
		return turn;
	}
}

/** What the session runs with, in the plugin's fields. */
export function pluginInfo(info: HostInfo): SessionInfo {
	const out: SessionInfo = { cwd: info.cwd };
	if (info.model.current) out.model = { id: info.model.current.id, label: info.model.current.label };
	if (info.effort?.current) out.effort = info.effort.current.id;
	if (info.mode.current) out.permissionMode = info.mode.current.id;
	if (info.context) {
		out.contextUsed = info.context.used;
		if (info.context.window) out.contextWindow = { tokens: info.context.window, source: info.context.windowSource ?? 'agent' };
	}
	if (info.agentVersion) out.agentVersion = info.agentVersion;
	if (info.branch) out.gitBranch = info.branch;
	return out;
}

/** What the plugin's status is, from the session, the terminal and the link. */
export function agentStatus(input: { view: (Pick<HostView, 'pending'> & { turns: readonly { live: boolean }[] }) | null; phase: SessionPhase; attention: Attention | null; link: boolean }): AgentStatus {
	const { view, phase, attention, link } = input;
	if (!link || phase !== 'live' || !view) return 'unknown';
	if (view.pending || attention === 'blocked') return 'blocked';
	if (attention === 'working' || view.turns.at(-1)?.live) return 'working';
	if (attention === 'done') return 'done';
	return 'idle';
}

/** What the waiting card is given for the host's pending request. */
export interface WaitingFacts {
	/** A request the card answers through the responder; null when it only shows the block. */
	request: PendingRequest | null;
	blockKind: BlockKind | null;
	/** No dialog to read off a transcript: the card says the agent waits, and where to answer. */
	answeredByProtocol: boolean;
	/** The plan a Claude plan approval shows, when the card cannot answer it. */
	plan: string | null;
}

const NOTHING: WaitingFacts = { request: null, blockKind: null, answeredByProtocol: true, plan: null };

function base(r: HostRequest): Omit<PendingRequest, 'kind' | 'toolName'> {
	return { id: r.id, toolUseId: r.id, input: {}, reason: '', questions: [], plan: '', session: null, project: null };
}

function questionsOf(r: Extract<HostRequest, { kind: 'question' }>): PendingQuestion[] {
	return r.questions.map((q) => ({
		question: q.question,
		header: q.header ?? '',
		options: q.options.map((o) => ({ label: o.label, description: o.description ?? '' })),
		multiSelect: q.multiSelect,
	}));
}

/** The card's facts for the host's request, or for a blocked terminal without one. */
export function waitingFacts(pending: HostRequest | null): WaitingFacts {
	if (!pending) return NOTHING;
	const yes = pending.answerable.now === 'yes';
	switch (pending.kind) {
		case 'codex-command': {
			const d = pending.decisions;
			const answers: ('allow' | 'deny' | 'allow-session')[] = [];
			if (d.includes('accept')) answers.push('allow');
			if (d.includes('acceptForSession')) answers.push('allow-session');
			if (d.includes('decline') || d.includes('cancel')) answers.push('deny');
			return {
				request: {
					...base(pending),
					kind: 'permission',
					toolName: 'commandExecution',
					input: { command: pending.command, cwd: pending.cwd },
					reason: pending.reason ?? '',
					managed: { state: pending.state, waiting: !yes && pending.state === 'carried', stillAsking: false, answers: yes ? answers : [], supported: true, asking: null },
				},
				blockKind: 'permission',
				answeredByProtocol: true,
				plan: null,
			};
		}
		case 'question':
			if (!yes) return { request: null, blockKind: 'question', answeredByProtocol: false, plan: null };
			return {
				request: { ...base(pending), kind: 'question', toolName: 'AskUserQuestion', input: { questions: pending.questions }, questions: questionsOf(pending) },
				blockKind: 'question',
				answeredByProtocol: true,
				plan: null,
			};
		case 'permission': {
			if (!yes) return { request: null, blockKind: 'permission', answeredByProtocol: false, plan: null };
			const always = pending.options.find((o) => o.id === 'allow-always');
			const input: Record<string, unknown> = {};
			if (pending.command) input.command = pending.command;
			if (pending.path) input.file_path = pending.path;
			if (pending.body) input.content = pending.body;
			return {
				request: {
					...base(pending),
					kind: 'permission',
					toolName: pending.tool,
					input,
					reason: pending.reason ?? '',
					session: always ? { lines: [always.label] } : null,
				},
				blockKind: 'permission',
				answeredByProtocol: true,
				plan: null,
			};
		}
		case 'plan': {
			const md = withCut(pending.md, pending.cut);
			if (!yes) return { request: null, blockKind: null, answeredByProtocol: false, plan: md };
			return { request: { ...base(pending), kind: 'plan', toolName: 'ExitPlanMode', input: { plan: pending.md }, plan: md }, blockKind: null, answeredByProtocol: true, plan: null };
		}
		case 'trust':
			// Answered here only where the host takes it; else the terminal, as every other block.
			return yes ? { request: null, blockKind: 'trust', answeredByProtocol: false, plan: null } : NOTHING;
		case 'other':
			return NOTHING;
	}
}

/**
 * A blocked Claude call the card cannot answer, with what the host's request says it asks: the card reads
 * the question and its options, or the command, off the dangling call (`AgentFormat.pendingCall`).
 */
export function withPendingInput(turns: Turn[], pending: HostRequest | null): Turn[] {
	if (!pending || (pending.kind !== 'question' && pending.kind !== 'permission')) return turns;
	const last = turns.at(-1);
	const at = last?.entries.findIndex((e) => e.kind === 'tool' && e.id === pending.id) ?? -1;
	if (!last || at < 0) return turns;
	const entry = last.entries[at] as ToolEntry;
	const input: Record<string, unknown> = { ...entry.input };
	if (pending.kind === 'question') input.questions = pending.questions;
	else {
		if (pending.command) input.command = pending.command;
		if (pending.path) input.file_path = pending.path;
	}
	const entries = last.entries.map((e, i) => (i === at ? { ...entry, input } : e));
	return [...turns.slice(0, -1), { ...last, entries }];
}

/** The card's answer in the host's terms; null for one the host has no answer for. */
export function hostAnswer(answer: WaitingAnswer, pending: HostRequest): HostAnswer | null {
	switch (pending.kind) {
		case 'codex-command': {
			const d = pending.decisions;
			if (answer.type === 'allow' && d.includes('accept')) return { t: 'codex', decision: 'accept' };
			if (answer.type === 'allow-session' && d.includes('acceptForSession')) return { t: 'codex', decision: 'acceptForSession' };
			if (answer.type === 'deny') return { t: 'codex', decision: d.includes('decline') ? 'decline' : 'cancel' };
			return null;
		}
		case 'permission':
			if (answer.type === 'allow') return { t: 'permit', option: 'allow' };
			if (answer.type === 'allow-session' || answer.type === 'allow-project') return { t: 'permit', option: 'allow-always' };
			if (answer.type === 'deny') return { t: 'permit', option: 'deny' };
			return null;
		case 'question':
			if (answer.type === 'dismiss') return { t: 'dismiss' };
			if (answer.type !== 'answer') return null;
			return {
				t: 'choose',
				answers: pending.questions.map((q) => splitAnswer(answer.answers[q.question] ?? '', q.options.map((o) => o.label))),
			};
		case 'plan':
			if (answer.type === 'approve-plan') return { t: 'plan', decision: 'approve' };
			if (answer.type === 'reject-plan') return { t: 'plan', decision: 'revise', ...(answer.feedback ? { feedback: answer.feedback } : {}) };
			return null;
		default:
			return null;
	}
}

/**
 * One question's answer back into its parts: the card sends the options picked, in the order offered,
 * then the typed words, joined with ", " (`questionAnswer`). Options are taken from the front, longest
 * label first; what is left is the typed answer.
 */
export function splitAnswer(text: string, labels: readonly string[]): { chosen: string[]; other?: string } {
	const byLength = [...labels].sort((a, b) => b.length - a.length);
	const chosen: string[] = [];
	let rest = text;
	for (;;) {
		const label = byLength.find((l) => l && !chosen.includes(l) && (rest === l || rest.startsWith(`${l}, `)));
		if (!label) break;
		chosen.push(label);
		rest = rest === label ? '' : rest.slice(label.length + 2);
	}
	const ordered = labels.filter((l) => chosen.includes(l));
	return rest.trim() ? { chosen: ordered, other: rest.trim() } : { chosen: ordered };
}
