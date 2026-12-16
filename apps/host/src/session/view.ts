// The session view's chrome, from what a source knows (design 05, 4.2-4.4): SessionInfo, the
// waiting request as a card, and the rule for when a sent prompt has landed. Pure.
import {
	cutText, firstLine, WIRE_LIMITS,
	type CodexDecision, type ConversationState, type PendingRequest, type Picker, type SessionInfo,
} from '@gjetr-live/conversation';
import type { CodexRequest, CodexThread } from './codexThread.ts';
import type { HerdrTerminal } from '@gjetr-live/herdr';
import { TESTED_CODEX_VERSIONS } from './managed.ts';

const PHASE3 = 'Not changeable from here yet';
const COS_FIXED = 'The CoS\'s settings are in the host\'s config';

const pick = (cur: { value: string; label?: string; asOf: 'live' | 'reply' | 'prompt' | 'command' } | undefined, options: Array<{ id: string; label: string }>, enabled: boolean, why?: string): Picker => ({
	current: cur ? (options.find((o) => o.id === cur.value) ?? { id: cur.value, label: cur.label ?? cur.value }) : null,
	...(cur ? { asOf: cur.asOf } : {}),
	options: options.slice(0, 40),
	scopes: ['session'],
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

export interface CodexModels {
	models: Array<{ id: string; label: string; efforts: string[] }>;
}

/** [fixed]: shown but not changeable here (CoS's own thread: its settings are the host's config). */
export function sessionInfo(agent: 'claude-code' | 'codex', s: ConversationState, t: HerdrTerminal | undefined, models?: CodexModels, fixed = false): SessionInfo {
	const f = s.facts;
	const raw = Object.keys(s.raw).length ? { diag: { raw: s.raw, ...(f.version ? { sourceVersion: f.version } : {}) } } : {};
	const context = f.context ? { context: { ...f.context, warn: f.context.window ? f.context.used >= 0.8 * f.context.window : false } } : {};
	const base = {
		agent,
		...(f.version ? { agentVersion: f.version } : {}),
		...(f.title ? { title: firstLine(f.title, 300) } : {}),
		cwd: f.cwd ?? t?.cwd ?? '',
		...(f.branch ? { branch: f.branch } : {}),
		...context,
		...(f.limits ? { limits: f.limits } : {}),
		...raw,
	};
	if (agent === 'claude-code') {
		return { ...base, model: pick(f.model, [], false, PHASE3), effort: f.effort ? pick(f.effort, [], false, PHASE3) : null, mode: pick(f.mode, [], false, PHASE3) };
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

export interface ClaudePending {
	/** The tool_use the agent waits on, if the transcript has one (it can lack it, U114). */
	callId: string;
	name: string;
	input: Record<string, unknown>;
	turn: string;
}

/** The call the newest turn waits on, if the transcript shows one (U113-U114). */
export function claudePending(s: ConversationState): ClaudePending | null {
	const t = s.turns.at(-1);
	if (!t) return null;
	for (let i = t.entries.length - 1; i >= 0; i--) {
		const e = t.entries[i]!;
		const pendingCall = e.t === 'call' && (e.call.status === 'running' || e.call.status === 'pending') && !e.call.background;
		const pendingOther = (e.t === 'asked' && !e.questions.some((q) => q.chosen.length || q.other) && !e.dismissed) || (e.t === 'plan' && e.outcome === 'pending') || (e.t === 'change' && e.status === 'running');
		if (pendingCall || pendingOther) return { callId: e.id, name: e.t === 'call' ? e.call.name : e.t, input: {}, turn: t.id };
	}
	return null;
}

/** Claude's card: hc's status (kind, msg) leads; the transcript's dangling call gives the details. Answered in phase 3. */
export function claudeCard(s: ConversationState, t: HerdrTerminal, voice: boolean): PendingRequest | null {
	if (t.status?.state !== 'blocked') return null;
	const kind = t.status.kind ?? '';
	const msg = t.status.msg ?? '';
	const p = claudePending(s);
	const later = { now: 'later' as const, why: 'Answering from here comes later. Answer in the terminal.', voice: false };
	const id = p?.callId ?? `hc:${t.address}:${t.turn}:${hash(`${kind}\n${msg}`)}`;
	const input = (p?.input ?? {}) as Record<string, unknown>;
	if ((kind === 'question' || p?.name === 'AskUserQuestion') && Array.isArray(input.questions)) {
		const questions = input.questions.filter((q): q is Record<string, unknown> => typeof q === 'object' && q !== null).map((q) => ({
			...(typeof q.header === 'string' ? { header: q.header } : {}),
			question: String(q.question ?? ''),
			multiSelect: q.multiSelect === true,
			options: (Array.isArray(q.options) ? q.options : []).filter((o): o is Record<string, unknown> => typeof o === 'object' && o !== null).map((o) => ({
				label: String(o.label ?? ''),
				...(typeof o.description === 'string' ? { description: o.description } : {}),
			})),
		}));
		return { kind: 'question', id, answerable: later, questions, allowOther: true };
	}
	if (kind === 'plan' || p?.name === 'ExitPlanMode') {
		const md = cutText(typeof input.plan === 'string' ? input.plan : msg, WIRE_LIMITS.text);
		return { kind: 'plan', id, answerable: later, md: md.text, ...(md.cut ? { cut: md.cut } : {}) };
	}
	if (kind === 'trust') return { kind: 'trust', id, answerable: { now: 'terminal', why: 'Answer in the terminal.', voice: false }, folder: t.cwd };
	if (kind === 'permission' || p) {
		const command = typeof input.command === 'string' ? input.command : undefined;
		const path = typeof input.file_path === 'string' ? input.file_path : typeof input.path === 'string' ? input.path : undefined;
		const body = cutText(command ?? (typeof input.content === 'string' ? input.content : ''), WIRE_LIMITS.body);
		return {
			kind: 'permission', id, answerable: later,
			tool: p?.name ?? 'tool',
			title: firstLine(command ?? path ?? msg ?? p?.name ?? '', 300) || (p?.name ?? 'Tillatelse'),
			...(command ? { command: body.text } : {}),
			...(path ? { path } : {}),
			...(!command && body.text ? { body: body.text } : {}),
			...(body.cut ? { bodyCut: body.cut } : {}),
			options: [{ id: 'allow', label: 'Yes' }, { id: 'allow-always', label: 'Yes, and don\'t ask again' }, { id: 'deny', label: 'No' }],
		};
	}
	return { kind: 'other', id, answerable: { now: 'terminal', why: 'Answer in the terminal.', voice: false }, label: firstLine(msg || 'Claude is waiting', 300) };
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

// ---------- landing (4.4) ----------

const norm = (s: string) => s.replace(/\[Image #\d+\]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

/** A turn's prompt or steer with the same words lands a row: whitespace and [Image #n] ignored, one may hold the other. */
export function sameWords(a: string, b: string): boolean {
	const x = norm(a);
	const y = norm(b);
	return !!x && !!y && (x === y || x.includes(y) || y.includes(x));
}

/** The texts the newest turns brought (prompts and steers), to land rows against. */
export function recentTexts(s: ConversationState, turns = 3): string[] {
	const out: string[] = [];
	for (const t of s.turns.slice(-turns)) {
		if (t.prompt?.text) out.push(t.prompt.text);
		for (const e of t.entries) if (e.t === 'steer') out.push(e.text);
	}
	return out;
}
