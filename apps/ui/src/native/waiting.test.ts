import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PendingRequest as HostRequest } from '@gjetr/conversation';
import { CLAUDE_FORMAT } from '@plugin/agents/claude/format';
import { CODEX_VOCABULARY } from '@plugin/agents/codex/vocabulary';
import { waitingCard } from '@plugin/native/waitingCard';
import type { Turn } from '@plugin/native/conversation';
import { pluginTurn3 } from './hostSession3';
import { agentStatus, hostAnswer, splitAnswer, waitingFacts, withPendingInput } from './waiting';

/** A fixtures/session case's waiting request (v1's shape, which protocol 3 keeps). */
const pendingOf = (name: string): HostRequest =>
	(JSON.parse(readFileSync(join(import.meta.dirname, '../../../../fixtures/session', name, 'open.json'), 'utf8')) as { pending: HostRequest }).pending;

describe('the waiting card', () => {
	const codex = { pending: pendingOf('codex-approval') };
	const question = { pending: pendingOf('claude-question') };

	it('answers a Codex approval on the plugin’s managed card', () => {
		const facts = waitingFacts(codex.pending);
		expect(facts.request?.managed).toEqual({ state: 'open', waiting: false, stillAsking: false, answers: ['allow', 'deny'], supported: true, asking: null });
		const card = waitingCard({ request: facts.request, hasTranscript: true, turns: [], vaultPath: '', format: CODEX_VOCABULARY });
		expect(card.title).toBe('Waiting for you');
		expect(card.body).toBe((codex.pending as Extract<HostRequest, { kind: 'codex-command' }>).command);
		expect(hostAnswer({ type: 'allow' }, codex.pending!)).toEqual({ t: 'codex', decision: 'accept' });
		expect(hostAnswer({ type: 'deny' }, codex.pending!)).toEqual({ t: 'codex', decision: 'decline' });
		expect(hostAnswer({ type: 'allow-session' }, codex.pending!)).toBeNull();
	});

	it('shows a Claude question the host cannot answer yet, with its options, off the dangling call', () => {
		const facts = waitingFacts(question.pending);
		expect(facts).toMatchObject({ request: null, blockKind: 'question', answeredByProtocol: false });
		// The turn as the host sends it: the question's call dangling, its input only what the title said.
		const asking: Turn = {
			id: 'u-c2-1',
			prompt: 'Add input validation to the API',
			headings: [],
			entries: [
				{ kind: 'text', messageId: 'm1', text: 'Two libraries would fit. I will ask which one you want.' },
				{ kind: 'tool', id: question.pending.id, name: 'AskUserQuestion', input: { questions: [{ question: 'Which validation library?', options: [] }] }, result: null, status: 'pending', notification: null, report: null },
			],
		};
		const turns = withPendingInput([asking], question.pending);
		const card = waitingCard({ request: null, blockKind: facts.blockKind, hasTranscript: true, turns, vaultPath: '', format: CLAUDE_FORMAT });
		const asked = (question.pending as Extract<HostRequest, { kind: 'question' }>).questions[0]!;
		expect(card).toMatchObject({ kind: 'question', body: asked.question });
		expect(card.options.map((o) => o.label)).toEqual(asked.options.map((o) => o.label));
	});

	it('still reads the dangling question when the turn ends with the host’s failed-call line', () => {
		const turn = pluginTurn3({
			id: 'u-1', n: 1, live: true, prompt: 'Add validation', headings: [], failedCalls: 1,
			entries: [
				{ key: 'c:x', kind: 'tool', id: 'x', name: 'Bash', input: { command: 'npm test' }, result: 'boom', status: 'error', notification: null, report: null },
				{ key: `c:${question.pending.id}`, kind: 'tool', id: question.pending.id, name: 'AskUserQuestion', input: {}, result: null, status: 'pending', notification: null, report: null },
			],
		});
		expect(turn.entries.at(-1)).toMatchObject({ kind: 'notice', tone: 'warn' });
		const card = waitingCard({ request: null, blockKind: 'question', hasTranscript: true, turns: withPendingInput([turn], question.pending), vaultPath: '', format: CLAUDE_FORMAT });
		expect(card).toMatchObject({ kind: 'question', body: (question.pending as Extract<HostRequest, { kind: 'question' }>).questions[0]!.question });
	});

	it('answers a Claude question once the host says it can', () => {
		const pending = { ...question.pending!, answerable: { now: 'yes', voice: true } } as HostRequest;
		const facts = waitingFacts(pending);
		expect(facts.request).toMatchObject({ kind: 'question', toolUseId: pending.id });
		const q = (pending as Extract<HostRequest, { kind: 'question' }>).questions;
		const labels = q[0]!.options.map((o) => o.label);
		const answer = hostAnswer({ type: 'answer', answers: { [q[0]!.question]: `${labels[0]}, my own words` } }, pending);
		expect(answer).toEqual({ t: 'choose', answers: [{ chosen: [labels[0]], other: 'my own words' }, ...q.slice(1).map(() => ({ chosen: [] }))] });
		expect(hostAnswer({ type: 'dismiss' }, pending)).toEqual({ t: 'dismiss' });
	});

	it('maps a Claude permission and a plan, and leaves other blocks to the terminal', () => {
		const permission: HostRequest = { kind: 'permission', id: 'tu1', answerable: { now: 'yes', voice: true }, tool: 'Bash', title: 'rm -rf build', command: 'rm -rf build', options: [{ id: 'allow', label: 'Yes' }, { id: 'allow-always', label: "Yes, and don't ask again" }, { id: 'deny', label: 'No' }] };
		expect(waitingFacts(permission).request).toMatchObject({ kind: 'permission', toolName: 'Bash', input: { command: 'rm -rf build' }, session: { lines: ["Yes, and don't ask again"] } });
		expect(hostAnswer({ type: 'allow-session' }, permission)).toEqual({ t: 'permit', option: 'allow-always' });
		const plan: HostRequest = { kind: 'plan', id: 'p1', answerable: { now: 'later', voice: false }, md: '1. Build' };
		expect(waitingFacts(plan)).toMatchObject({ request: null, plan: '1. Build', answeredByProtocol: false });
		expect(hostAnswer({ type: 'reject-plan', feedback: 'no' }, { ...plan, answerable: { now: 'yes', voice: true } })).toEqual({ t: 'plan', decision: 'revise', feedback: 'no' });
		expect(waitingFacts({ kind: 'other', id: 'o', answerable: { now: 'terminal', voice: false }, label: 'x' })).toMatchObject({ request: null, answeredByProtocol: true });
		expect(waitingFacts({ kind: 'trust', id: 'tr', answerable: { now: 'terminal', voice: false }, folder: '/w' }).blockKind).toBeNull();
		expect(waitingFacts({ kind: 'trust', id: 'tr', answerable: { now: 'yes', voice: false }, folder: '/w' }).blockKind).toBe('trust');
	});
});

describe('splitAnswer', () => {
	it('takes options off the front, longest first, and leaves the typed words', () => {
		expect(splitAnswer('A, B', ['A', 'B', 'A, B'])).toEqual({ chosen: ['A, B'] });
		expect(splitAnswer('B, A', ['A', 'B'])).toEqual({ chosen: ['A', 'B'] });
		expect(splitAnswer('Neither of them', ['A', 'B'])).toEqual({ chosen: [], other: 'Neither of them' });
		expect(splitAnswer('', ['A'])).toEqual({ chosen: [] });
	});
});

describe('agentStatus', () => {
	const view = { pending: null, turns: [{ live: false }, { live: true }] };
	it('reads the link, the session and the terminal', () => {
		expect(agentStatus({ view, phase: 'live', attention: 'idle', link: false })).toBe('unknown');
		expect(agentStatus({ view, phase: 'waiting', attention: 'idle', link: true })).toBe('unknown');
		expect(agentStatus({ view: { ...view, turns: view.turns.map((t) => ({ ...t, live: false })) }, phase: 'live', attention: 'done', link: true })).toBe('done');
		expect(agentStatus({ view: { ...view, turns: view.turns.map((t) => ({ ...t, live: false })) }, phase: 'live', attention: null, link: true })).toBe('idle');
		expect(agentStatus({ view, phase: 'live', attention: 'working', link: true })).toBe('working');
		expect(agentStatus({ view: { ...view, pending: pendingOf('codex-approval') }, phase: 'live', attention: 'working', link: true })).toBe('blocked');
	});
	it('is idle while only what the agent left running works', () => {
		const over = { pending: null, turns: [{ live: false }] };
		expect(agentStatus({ view: { ...over, resting: true }, phase: 'live', attention: 'working', link: true })).toBe('idle');
		expect(agentStatus({ view: { ...over, resting: false }, phase: 'live', attention: 'working', link: true })).toBe('working');
		expect(agentStatus({ view: { ...over, resting: true }, phase: 'live', attention: 'blocked', link: true })).toBe('blocked');
	});
});
