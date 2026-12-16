// The projection's own parts (src/session/fromPlugin.ts): the draft kept over a plugin state, the facts,
// and the title. What a whole source becomes is conversation.test.ts.
import { describe, expect, it } from 'vitest';
import type { ConversationState as PluginState, Turn as PluginTurn } from '@gjetr-live/plugin/turns';
import { claudeFacts, Drafts, draftTurn, TitleReader } from '../src/session/fromPlugin.ts';

const turn = (id: string, o: Partial<PluginTurn> = {}): PluginTurn => ({ id, prompt: `prompt ${id}`, entries: [], headings: [], ...o });

describe('draftTurn', () => {
	it('takes the end of a turn from the transcript, and leaves the newest open one to the runtime', () => {
		expect(draftTurn(turn('a'), 'claude-code', true).live).toBe(true);
		// Claude writes no lifecycle: a turn that is not the newest is over, said or not.
		expect(draftTurn(turn('a'), 'claude-code', false).live).toBe(false);
		expect(draftTurn(turn('a', { outcome: 'completed', endedTs: '2026-12-12T10:00:05Z', endTs: '2026-12-12T10:00:04Z', workedMs: 4000, waitedMs: 12_000 }), 'claude-code', true))
			.toMatchObject({ live: false, outcome: 'completed', endedAt: '2026-12-12T10:00:05Z', workedMs: 4000, waitedMs: 12_000 });
		// Codex says when a turn ends: one without an outcome runs, wherever it is.
		expect(draftTurn(turn('a'), 'codex', false).live).toBe(true);
	});

	it('carries what the prompt was beyond its words', () => {
		expect(draftTurn(turn('a', { promptFacts: { mode: 'plan', spoken: true } }), 'claude-code', true).prompt).toEqual({ text: 'prompt a', mode: 'plan', spoken: true });
		expect(draftTurn(turn('a', { prompt: '' }), 'claude-code', true).prompt).toBeNull();
	});
});

describe('Drafts', () => {
	it('drafts again only what was said changed, and the turn that stopped being the newest', () => {
		const p: PluginState = { turns: [turn('a'), turn('b')], raw: {} };
		const d = new Drafts('claude-code');
		const [a1, b1] = d.sync(p).turns;
		expect(d.sync(p).turns).toEqual([a1, b1]);
		expect(d.sync(p).turns[0]).toBe(a1);
		// A turn changed in place, said: drafted again; the other kept.
		p.turns[0]!.entries.push({ kind: 'text', messageId: 'm1', text: 'hello' });
		d.touch(['a']);
		const [a2, b2] = d.sync(p).turns;
		expect(a2).not.toBe(a1);
		expect(a2!.entries).toHaveLength(1);
		expect(b2).toBe(b1);
		// A new turn: the one before it is no longer the newest, said or not.
		p.turns.push(turn('c'));
		d.touch(['c']);
		const [a3, b3, c3] = d.sync(p).turns;
		expect(a3).toBe(a2);
		expect(b3).not.toBe(b2);
		expect(b3!.live).toBe(false);
		expect(c3!.live).toBe(true);
		// Everything: all again.
		d.touch();
		expect(d.sync(p).turns[0]).not.toBe(a3);
	});

	it('names the turns the plugin does not hold, and adds what the host knows', () => {
		const p: PluginState = { turns: [turn('c')], raw: { attachment: 2 }, window: { turns: 100, bytes: 1, earlier: ['a', 'b'], weights: new Map(), held: 0 } };
		const d = new Drafts('codex', (t) => void (t.error = 'host says'));
		const s = d.sync(p);
		expect(s.earlierIds).toEqual(['a', 'b']);
		expect(s.raw).toEqual({ attachment: 2 });
		expect(s.byId.get('c')).toBe(s.turns[0]);
		expect(s.turns[0]!.error).toBe('host says');
	});
});

describe('claudeFacts', () => {
	it('maps the plugin\'s session info, with the model by id and its name beside it', () => {
		expect(claudeFacts({ model: { id: 'claude-x', label: 'X 1' }, effort: 'high', permissionMode: 'plan', contextUsed: 1200, contextWindow: { tokens: 200_000, source: 'agent' }, agentVersion: '2.1.0', cwd: '/w', gitBranch: 'main' }, 'A title')).toEqual({
			title: 'A title', cwd: '/w', branch: 'main', version: '2.1.0',
			model: { value: 'claude-x', label: 'X 1', asOf: 'reply' }, effort: { value: 'high', asOf: 'command' }, mode: { value: 'plan', asOf: 'prompt' },
			context: { used: 1200, window: 200_000, windowSource: 'agent' },
		});
		// A `/model` answer gives the name only, until a reply says the id.
		expect(claudeFacts({ model: { id: '', label: 'X 1 (1M context)' } }, null)).toEqual({ model: { value: 'X 1 (1M context)', asOf: 'command' } });
		expect(claudeFacts({}, null)).toEqual({});
	});
});

describe('TitleReader', () => {
	const rec = (o: Record<string, unknown>) => JSON.stringify(o);
	it('takes Claude\'s first title, and the user\'s newest over it', () => {
		const t = new TitleReader();
		t.feed(['not json "aiTitle"', rec({ type: 'user', message: { content: 'the "aiTitle" in words' } })]);
		expect(t.title).toBeNull();
		t.feed([rec({ type: 'summary', summary: 'Continued work' }), rec({ type: 'ai-title', aiTitle: 'Later title' })]);
		expect(t.title).toBe('Continued work');
		t.feed([rec({ type: 'custom-title', customTitle: 'Mine' }), rec({ type: 'ai-title', aiTitle: 'Another' }), rec({ type: 'custom-title', customTitle: 'Mine 2' })]);
		expect(t.title).toBe('Mine 2');
		t.reset();
		expect(t.title).toBeNull();
		t.feed([rec({ type: 'ai-title', aiTitle: 'First' }), rec({ type: 'ai-title', aiTitle: 'Second' })]);
		expect(t.title).toBe('First');
	});
});
