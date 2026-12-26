// What an agent said of its session beside the turns (src/session/facts.ts): Claude's facts and the title.
import { describe, expect, it } from 'vitest';
import { claudeFacts, TitleReader } from '../src/session/facts.ts';

describe('claudeFacts', () => {
	it('maps the plugin\'s session info, with the model by id and its name beside it', () => {
		expect(claudeFacts({ model: { id: 'claude-x', label: 'X 1' }, effort: 'high', permissionMode: 'plan', contextUsed: 1200, contextWindow: { tokens: 200_000, source: 'agent' }, agentVersion: '2.1.0', cwd: '/w', gitBranch: 'main' }, 'A title')).toEqual({
			title: 'A title', cwd: '/w', branch: 'main', version: '2.1.0',
			model: { value: 'claude-x', label: 'X 1', asOf: 'reply' }, effort: { value: 'high', asOf: 'reply' }, mode: { value: 'plan', asOf: 'prompt' },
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
