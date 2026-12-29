// The session view's chrome, from what a source knows (design 05, 4.2-4.4): SessionInfo, the
// waiting request as a card, and the rule for when a sent prompt has landed. Pure.
import {
	cutText, firstLine, WIRE_LIMITS,
	type CodexDecision, type PendingRequest, type Picker, type SessionInfo,
} from '@gjetr/conversation';
import { agentFormat } from '@gjetr/plugin/session';
import { isCurrentModel } from '@gjetr/plugin/settings';
import type { ToolEntry, Turn as PluginTurn } from '@gjetr/plugin/turns';
import type { CodexRequest, CodexThread } from './codexThread.ts';
import type { Facts } from './facts.ts';
import type { HerdrTerminal } from '@gjetr/herdr';
import { TESTED_CODEX_VERSIONS } from './managed.ts';

const CLAUDE_MODE = 'Changed in the terminal, with shift+tab';
/** Claude takes these at rest only; its own picker says which an account has. */
const CLAUDE_MODELS = (agentFormat('claude')?.models ?? []).map((m) => ({ id: m.value, label: m.label }));
const CLAUDE_EFFORTS = (agentFormat('claude')?.efforts ?? []).map((e) => ({ id: e, label: e }));
/** Claude keeps a default of its own for new sessions; Codex's is its config file's, which is not written from here. */
const CLAUDE_SCOPES: Picker['scopes'] = ['session', 'default'];
const COS_FIXED = 'The CoS\'s settings are in the host\'s config';

const pick = (cur: { value: string; label?: string; asOf: 'live' | 'reply' | 'prompt' | 'command' } | undefined, options: Array<{ id: string; label: string }>, enabled: boolean, why?: string, scopes: Picker['scopes'] = ['session']): Picker => ({
	current: cur ? (options.find((o) => o.id === cur.value) ?? { id: cur.value, label: cur.label ?? cur.value }) : null,
	...(cur ? { asOf: cur.asOf } : {}),
	options: options.slice(0, 40),
	scopes,
	enabled,
	...(why ? { why } : {}),
});

/** Codex's modes as presets of thread settings (the plugin's parity recordings). */
export const CODEX_MODES: Record<string, { label: string; settings: Record<string, string> }> = {
	ask: { label: 'Ask', settings: { approvalPolicy: 'on-request', approvalsReviewer: 'user', permissions: ':workspace' } },
	'auto-review': { label: 'Approve for me', settings: { approvalPolicy: 'on-request', approvalsReviewer: 'auto_review', permissions: ':workspace' } },
	'read-only': { label: 'Read only', settings: { approvalPolicy: 'on-request', approvalsReviewer: 'user', permissions: ':read-only' } },
	'full-access': { label: 'Full access', settings: { approvalPolicy: 'never', permissions: ':danger-full-access' } },
};

export function codexModeOf(m: { approvalPolicy?: string; sandbox?: string; reviewer?: string } | undefined): string | null {
	if (!m) return null;
	if (m.sandbox === 'dangerFullAccess' && m.approvalPolicy === 'never') return 'full-access';
	if (m.sandbox === 'readOnly') return 'read-only';
	if (m.reviewer === 'auto_review') return 'auto-review';
	if (m.approvalPolicy === 'on-request' || m.approvalPolicy === 'untrusted') return 'ask';
	return null;
}

/** Whether Claude asks before it switches model: it does once there are replies, which the new model reads again. */
export const switchAsks = (f: Facts): boolean => !!f.context;

function claudeModel(f: Facts): Picker {
	const now = f.model && { id: f.model.value, label: f.model.label ?? f.model.value };
	const others = switchAsks(f) ? CLAUDE_MODELS.filter((m) => !isCurrentModel(now, { value: m.id, label: m.label })) : [];
	return {
		...pick(f.model, CLAUDE_MODELS, true, undefined, CLAUDE_SCOPES),
		...(others.length ? { confirm: Object.fromEntries(others.map((m) => [m.id, `${m.label} reads this whole conversation again, so the next reply is slower and uses more tokens.`])) } : {}),
	};
}

export interface CodexModels {
	models: Array<{ id: string; label: string; efforts: string[] }>;
}

/** `raw`: what the agent said that no turn shows, counted by its type. [fixed]: shown but not changeable here (CoS's own thread: its settings are the host's config). */
export function sessionInfo(agent: 'claude-code' | 'codex', { facts: f, raw: unshown }: { facts: Facts; raw: Record<string, number> }, t: HerdrTerminal | undefined, models?: CodexModels, fixed = false): SessionInfo {
	const diag = Object.keys(unshown).length ? { diag: { raw: unshown, ...(f.version ? { sourceVersion: f.version } : {}) } } : {};
	const context = f.context ? { context: { ...f.context, warn: f.context.window ? f.context.used >= 0.8 * f.context.window : false } } : {};
	const base = {
		agent,
		...(f.version ? { agentVersion: f.version } : {}),
		...(f.title ? { title: firstLine(f.title, 300) } : {}),
		cwd: f.cwd ?? t?.cwd ?? '',
		...(f.branch ? { branch: f.branch } : {}),
		...context,
		...(f.limits ? { limits: f.limits } : {}),
		...(f.contextReport ? { contextReport: f.contextReport } : {}),
		...diag,
	};
	if (agent === 'claude-code') {
		return { ...base, model: claudeModel(f), effort: pick(f.effort, CLAUDE_EFFORTS, true, undefined, CLAUDE_SCOPES), mode: pick(f.mode, [], false, CLAUDE_MODE) };
	}
	const modelOptions = (models?.models ?? []).map((m) => ({ id: m.id, label: m.label }));
	const current = models?.models.find((m) => m.id === f.model?.value);
	const efforts = (current?.efforts ?? ['low', 'medium', 'high']).map((e) => ({ id: e, label: e }));
	const mode = codexModeOf(f.codexMode);
	const modes = Object.entries(CODEX_MODES).map(([id, m]) => ({ id, label: m.label }));
	if (fixed) return { ...base, model: pick(f.model, [], false, COS_FIXED), effort: f.effort ? pick(f.effort, [], false, COS_FIXED) : null, mode: pick(mode ? { value: mode, asOf: 'live' } : undefined, [], false, COS_FIXED) };
	return {
		...base,
		model: pick(f.model, modelOptions, modelOptions.length > 0),
		effort: pick(f.effort, efforts, true),
		mode: { ...pick(mode ? { value: mode, asOf: 'live' } : undefined, modes, true), confirm: { 'full-access': 'Full access lets Codex run anything without asking. Turn it on?' } },
	};
}

// ---------- the waiting request ----------

type Amendment = { acceptWithExecpolicyAmendment: { execpolicy_amendment: string[] } };
const isAmendment = (d: unknown): d is Amendment => {
	if (typeof d !== 'object' || d === null) return false;
	const a = (d as Record<string, unknown>).acceptWithExecpolicyAmendment;
	if (typeof a !== 'object' || a === null) return false;
	const argv = (a as Record<string, unknown>).execpolicy_amendment;
	return Array.isArray(argv) && argv.length > 0 && argv.every((x) => typeof x === 'string');
};

/** Codex's own amendment offer on a command approval (0.174: `{acceptWithExecpolicyAmendment: {execpolicy_amendment}}`), when there is one. */
export function codexAmendment(r: CodexRequest): Amendment | null {
	const offered: unknown[] = Array.isArray(r.params.availableDecisions) ? r.params.availableDecisions : [];
	return offered.find(isAmendment) ?? null;
}

/** An argv as one shell line, quoted where needed. */
export function shellLine(argv: readonly string[]): string {
	return argv.map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`)).join(' ');
}

/**
 * The decisions we may send for a command approval (05 3.5), in Codex's order: accept (when offered,
 * or when Codex lists nothing); acceptForSession and acceptWithExecpolicyAmendment when offered;
 * decline when offered or on a tested version (0.174 takes it unlisted, recorded); cancel when offered.
 */
export function codexDecisions(r: CodexRequest, version: string | undefined): CodexDecision[] {
	const offered = Array.isArray(r.params.availableDecisions) ? r.params.availableDecisions.filter((d): d is string => typeof d === 'string') : null;
	const out: CodexDecision[] = [];
	if (!offered || offered.includes('accept')) out.push('accept');
	if (offered?.includes('acceptForSession')) out.push('acceptForSession');
	if (codexAmendment(r)) out.push('acceptWithExecpolicyAmendment');
	if (offered?.includes('decline') || (version !== undefined && TESTED_CODEX_VERSIONS.includes(version))) out.push('decline');
	if (offered?.includes('cancel')) out.push('cancel');
	return out;
}

/** What a decision is in words, for "Sent: …". */
export const DECISION_TEXT: Record<CodexDecision, string> = {
	accept: 'Allow (accept)',
	acceptForSession: 'Allow for this session (acceptForSession)',
	acceptWithExecpolicyAmendment: 'Allow always (acceptWithExecpolicyAmendment)',
	decline: 'Deny (decline)',
	cancel: 'Deny and stop (cancel)',
};

/** Deny: decline (the turn goes on), else cancel (the turn stops), else nothing to say no with. */
export function denyDecision(decisions: readonly CodexDecision[]): CodexDecision | null {
	if (decisions.includes('decline')) return 'decline';
	if (decisions.includes('cancel')) return 'cancel';
	return null;
}

/** A clear yes and a clear no (05 4.8): what Term.request.decidable says. */
export function decidable(decisions: readonly CodexDecision[]): boolean {
	return decisions.includes('accept') && denyDecision(decisions) !== null;
}

/**
 * The lasting approval when Codex offers one (Allow always is the default, 05 §7, §11): the
 * exec policy amendment first (it outlives the session), then acceptForSession, else accept.
 */
export function lastingDecision(decisions: readonly CodexDecision[]): CodexDecision {
	if (decisions.includes('acceptWithExecpolicyAmendment')) return 'acceptWithExecpolicyAmendment';
	if (decisions.includes('acceptForSession')) return 'acceptForSession';
	return 'accept';
}

/** The JSON-RPC result for a decision in Codex's shape: the amendment is the tagged value Codex offered, unchanged. Null when it was not offered. */
export function codexReply(r: CodexRequest, decision: CodexDecision): { decision: unknown } | null {
	if (decision !== 'acceptWithExecpolicyAmendment') return { decision };
	const a = codexAmendment(r);
	return a ? { decision: a } : null;
}

/** Answers we sent, by request id, with the epoch they went on (a replay on a later epoch means it never landed). */
export type CodexSent = Map<string, { state: 'sent' | 'uncertain'; epoch: number }>;

const METHOD_LABEL: Record<string, string> = {
	'item/fileChange/requestApproval': 'Codex wants to change files',
	'item/tool/requestUserInput': 'Codex is asking something',
	'item/permissions/requestApproval': 'Codex ber om tillatelser',
	'mcpServer/elicitation/request': 'An MCP tool is asking something',
	applyPatchApproval: 'Codex wants to change files',
	execCommandApproval: 'Codex wants to run a command',
};

export function codexCard(s: CodexThread, bindingId: string, voice: boolean, sent: CodexSent): { card: PendingRequest; request: CodexRequest } | null {
	const r = s.pending();
	if (!r) return null;
	const id = `${bindingId}:${r.gen}:${String(r.rpcId)}`;
	const p = r.params;
	if (r.method === 'item/commandExecution/requestApproval' && !p.networkApprovalContext) {
		const command = Array.isArray(p.command) ? p.command.join(' ') : typeof p.command === 'string' ? p.command : '';
		const state = sent.get(id)?.state ?? 'open';
		const amendment = codexAmendment(r);
		return {
			request: r,
			card: {
				kind: 'codex-command', id,
				answerable: state === 'open' ? { now: 'yes', voice } : { now: 'terminal', why: state === 'sent' ? 'The answer was sent.' : 'The answer may not have arrived. Look in the terminal.', voice: false },
				command: cutText(command, WIRE_LIMITS.text).text,
				cwd: typeof p.cwd === 'string' ? p.cwd : (s.facts.cwd ?? ''),
				...(typeof p.reason === 'string' && p.reason ? { reason: firstLine(p.reason, 300) } : {}),
				decisions: codexDecisions(r, s.facts.version),
				...(amendment ? { amendment: cutText(shellLine(amendment.acceptWithExecpolicyAmendment.execpolicy_amendment), WIRE_LIMITS.text).text } : {}),
				state,
			},
		};
	}
	return {
		request: r,
		card: { kind: 'other', id, answerable: { now: 'terminal', why: 'Answer in the terminal.', voice: false }, label: METHOD_LABEL[r.method] ?? r.method },
	};
}

/**
 * The name a call goes by on the card when Claude waits on it, or null when it does not. As a transcript tells
 * it, which is not always so: an edit, a question and a plan go by what they are and not by their tool, a web
 * tool or a to-do list never waits, and a question whose answer cannot be read waits still. A call's id and
 * whether it waits name an alert, so a change here notifies again.
 */
function waitsAs(e: ToolEntry): string | null {
	const ended = e.status === 'done' || e.status === 'error' || e.status === 'declined';
	switch (e.name.trim().toLowerCase()) {
		case 'edit':
		case 'multiedit':
		case 'write':
		case 'notebookedit':
			return e.status === 'pending' || e.status === 'running' ? 'change' : null;
		case 'websearch':
		case 'webfetch':
			return null;
		case 'exitplanmode':
			return ended ? null : 'plan';
		case 'todowrite':
			if (Array.isArray(e.input.todos)) return null;
			break;
		case 'askuserquestion':
			if (Array.isArray(e.input.questions)) return e.status === 'error' || e.status === 'declined' || answered(e.input.questions, e.result ?? '') ? null : 'asked';
	}
	// `running` is a call that goes on in the background: nothing waits on it.
	return e.status === 'pending' ? e.name : null;
}

/** Whether a question's result gives an answer to any of them (`"<question>"="<answer>"`). */
function answered(questions: readonly unknown[], result: string): boolean {
	return questions.some((q) => {
		if (typeof q !== 'object' || q === null || Array.isArray(q)) return false;
		const { question } = q as { question?: unknown };
		const words = (typeof question === 'string' ? question : '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		return !!new RegExp(`"${words}"="([^"]*)"`).exec(result)?.[1];
	});
}

/** The newest call of the newest turn that Claude waits on: its id, and its name on the card. */
export function claudeWaiting(turns: readonly PluginTurn[]): { callId: string; name: string } | null {
	for (const e of turns.at(-1)?.entries.toReversed() ?? []) {
		const name = e.kind === 'tool' ? waitsAs(e) : null;
		if (e.kind === 'tool' && name !== null) return { callId: e.id, name };
	}
	return null;
}

/**
 * Claude's card: hc's status says what kind it is and in which words, the transcript which call it is about.
 * What the call itself says is not shown: a question comes as a permission, a command without its text. The
 * card's kind and id name an alert, so a change here notifies again. Answered in the terminal.
 */
export function claudeCard(turns: readonly PluginTurn[], t: HerdrTerminal): PendingRequest | null {
	if (t.status?.state !== 'blocked') return null;
	const kind = t.status.kind ?? '';
	const msg = t.status.msg ?? '';
	const call = claudeWaiting(turns);
	const id = call?.callId ?? `hc:${t.address}:${t.turn}:${hash(`${kind}\n${msg}`)}`;
	const later = { now: 'later' as const, why: 'Answering from here comes later. Answer in the terminal.', voice: false };
	const inTerminal = { now: 'terminal' as const, why: 'Answer in the terminal.', voice: false };
	if (kind === 'plan') {
		const md = cutText(msg, WIRE_LIMITS.words);
		return { kind: 'plan', id, answerable: later, md: md.text, ...(md.cut ? { cut: md.cut } : {}) };
	}
	if (kind === 'trust') return { kind: 'trust', id, answerable: inTerminal, folder: t.cwd };
	if (kind === 'permission' || call) {
		return {
			kind: 'permission', id, answerable: later,
			tool: call?.name ?? 'tool',
			title: firstLine(msg, 300) || (call?.name ?? 'Tillatelse'),
			options: [{ id: 'allow', label: 'Yes' }, { id: 'allow-always', label: 'Yes, and don\'t ask again' }, { id: 'deny', label: 'No' }],
		};
	}
	return { kind: 'other', id, answerable: inTerminal, label: firstLine(msg || 'Claude is waiting', 300) };
}

export function summaryOf(p: PendingRequest): string {
	switch (p.kind) {
		case 'codex-command': return firstLine(p.command, 300);
		case 'question': return firstLine(p.questions[0]?.question ?? 'Question', 300);
		case 'permission': return p.title;
		case 'plan': return 'Plan';
		case 'trust': return `Trust ${p.folder}?`;
		case 'other': return p.label;
	}
}

function hash(s: string): string {
	let h = 2166136261;
	for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
	return (h >>> 0).toString(36);
}
