// What the agent is doing and what it waits for, in the plugin's terms: its status from the session, the
// terminal and the link; the waiting card's facts for the host's pending request; the card's answer back in the
// host's terms. The request keeps v1's shape in protocol 3 (`PendingRequest` of `@gjetr/conversation`).
//
// Pure: no DOM, no bridge.
import type { PendingRequest as HostRequest, WaitingAnswer as HostAnswer } from '@gjetr/conversation';
import type { ToolEntry, Turn } from '@plugin/native/conversation';
import type { PendingQuestion, PendingRequest, WaitingAnswer } from '@plugin/native/pendingRequest';
import type { BlockKind } from '@plugin/native/sessionWatcher';
import type { AgentStatus } from '@plugin/herdr/types.gen';
import type { Attention, SessionPhase } from './bridge';
import { cutNote } from './hostSession3';

/** What the plugin's status is, from the session, the terminal and the link. */
export function agentStatus(input: { view: { pending: HostRequest | null; turns: readonly { live: boolean }[]; resting?: boolean } | null; phase: SessionPhase; attention: Attention | null; link: boolean }): AgentStatus {
	const { view, phase, attention, link } = input;
	if (!link || phase !== 'live' || !view) return 'unknown';
	if (view.pending || attention === 'blocked') return 'blocked';
	// The terminal says `working` for what the agent left running too; the host says when its own turn is over.
	if ((attention === 'working' && !view.resting) || view.turns.at(-1)?.live) return 'working';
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
			const md = pending.md + cutNote(pending.cut?.omitted);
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
