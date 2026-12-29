// A Claude from its start: followed before its hook has said which session it is in, what it runs with before
// its transcript says, and changing that in its own pickers. The screens are Claude 2.1.348's, as recorded in
// the plugin's fixtures; the terminal here draws them for the keys it gets.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HOOK_MS, STARTING_MS } from '../src/session/held.ts';
import { WHY } from '../src/session/target.ts';
import { agentHost, claude, ended, micro, replied, said } from './agentHost.ts';

const screen = (name: string) => readFileSync(join(import.meta.dirname, '../../../vendor/obsidian-herdr/tests/fixtures/screens/claude-2.1.348', `${name}.txt`), 'utf8');
const RULE = '─'.repeat(60);
const ROWS = ['Default (recommended)', 'Opus 5.5', 'Opus 5.6', 'Fable 5.2', 'Sonnet 5.5', 'Sonnet 5.6', 'Haiku 5.5'];

/** Claude's terminal: the prompt under a fresh session's banner, and the model picker. `asks`: it has replies to read again. */
function fakeClaude(o: { asks?: boolean; input?: string; dim?: boolean } = {}) {
	const c = { model: 'Opus 5.6', effort: ' with high effort', view: 'prompt' as 'prompt' | 'model' | 'switch', cursor: 3, input: o.input ?? '', printed: '', keys: [] as string[], sent: [] as string[], intoPicker: [] as string[] };
	const draw = (): string => {
		if (c.view === 'model') return screen('hc-model-picker').replace('  ❯ 3.', '    3.').replace(new RegExp(`^ {4}${c.cursor}\\.`, 'm'), `  ❯ ${c.cursor}.`);
		if (c.view === 'switch') return screen('hc-switch-model').replaceAll('Sonnet 5.5', ROWS[c.cursor - 1]!);
		return [' ▐▛███▛█   Claude Code v2.1.348', `▝▜██████▀  ${c.model}${c.effort} · Claude Max`, ' ▝▝   ▝▝   /w', ...(c.printed ? ['❯ /model', `  ⎿  ${c.printed}`] : []), RULE, `❯ ${c.input}`, RULE, '  ⏵⏵ auto mode on (shift+tab to cycle)'].join('\n');
	};
	const took = () => {
		c.model = ROWS[c.cursor - 1]!;
		c.effort = '';
		c.printed = `Set model to ${c.model} for this session only`;
		c.view = 'prompt';
	};
	const key = (k: string) => {
		c.keys.push(k);
		if (k === 'down') c.cursor++;
		else if (k === 'up') c.cursor--;
		else if (k === 's' && c.view === 'model') o.asks ? (c.view = 'switch') : took();
		else if (k === 'enter' && c.view === 'switch') took();
		else if (k === 'esc') {
			c.printed = `Kept model as ${c.model}`;
			c.view = 'prompt';
		}
	};
	const hc = (method: string, p: Record<string, unknown>): unknown => {
		if (method === 'terminal.read') return { text: draw() };
		if (method === 'terminal.get') return { ...claude('idle') };
		if (method === 'terminal.keys') return void (p.keys as string[]).forEach(key);
		if (method === 'terminal.send') {
			if (c.view !== 'prompt') c.intoPicker.push(String(p.text));
			c.sent.push(String(p.text));
			if (p.text === '/model') [c.view, c.cursor] = ['model', ROWS.indexOf(c.model) + 1];
		}
	};
	const styledScreen = async () => `\r\n❯ ${o.dim ? `\u001b[0m\u001b[2m${c.input}\u001b[0m` : c.input}\r\n`;
	return { ...c, c, hc, deps: { styledScreen } };
}

const bare = (o: Record<string, unknown> = {}) => claude('idle', { labels: {}, ...o });
const event = (type: string, data: unknown) => ({ kind: 'event', event: { type, terminal: 't3', data } }) as never;

describe('a Claude that has only just started', () => {
	it('is waited for until its hook says the session, and then opens empty, with no failure', async () => {
		const h = agentHost({ terms: [bare({ status: null })], file: [] });
		const p = h.link('phone', 'phone');
		await p.follow('t3');
		await h.step(1000);
		h.herdr.apply(event('status', { status: { app: 'claude-code', state: 'idle' }, status_ms: h.clock.now() }));
		await h.step(300);
		expect([p.snaps(), p.ends()]).toEqual([[], []]);
		h.herdr.apply(event('labels', { labels: claude('idle').labels }));
		await h.settle();
		expect(p.ends()).toEqual([]);
		expect(p.snaps()[0]).toMatchObject({ sessionKey: 'claude:cs1', turns: [] });
		expect(p.snaps()[0]).not.toHaveProperty('problem');
		// The first prompt makes the file.
		await h.grow(said('hello'), replied('hi'), ended());
		expect(p.held().turns.map((t) => t.prompt)).toEqual(['hello']);
	});

	it('is said to have no session when it is up and the hook stays silent', async () => {
		const h = agentHost({ terms: [bare({ status_ms: Date.parse('2026-12-12T12:00:00Z') })] });
		const p = h.link('phone', 'phone');
		await p.follow('t3');
		expect(p.ends()).toEqual([]);
		await h.step(HOOK_MS);
		expect(p.ends()).toMatchObject([{ code: 'no-session', body: { message: WHY.noHook } }]);
	});

	it('is told at once of a Claude that has been up for long', async () => {
		const h = agentHost({ terms: [bare({ status_ms: Date.parse('2026-12-12T11:00:00Z') })] });
		const p = h.link('phone', 'phone');
		await p.follow('t3');
		expect(p.ends()).toMatchObject([{ code: 'no-session', body: { message: WHY.noHook } }]);
	});

	it('has as long as it takes at the question of trust, and 30 s when it says nothing at all', async () => {
		const h = agentHost({ terms: [bare({ status: { app: 'claude-code', state: 'blocked', kind: 'trust' } }), bare({ address: 't4', status: null })] });
		const p = h.link('phone', 'phone');
		const asks = p.open('t3');
		await p.follow('t4');
		await h.step(STARTING_MS - 1000);
		expect(p.ends()).toEqual([]);
		await h.step(10 * 60_000);
		expect(p.ends()).toMatchObject([{ code: 'no-session', body: { message: WHY.starting } }]);
		expect(p.ends()[0]!.sub).not.toBe(asks);
		h.herdr.apply(event('labels', { labels: claude('idle').labels }));
		await h.settle();
		expect(p.snaps()).toHaveLength(1);
	});

	it('ends with the terminal, and is not waited for once nobody follows', async () => {
		const h = agentHost({ terms: [bare({ status: null }), bare({ address: 't4', status: null })] });
		const p = h.link('phone', 'phone');
		const gone = p.open('t3');
		await p.follow('t4');
		// The last one: t4's.
		await p.leave('none');
		h.herdr.apply({ kind: 'snapshot', seq: 2, terminals: [bare({ address: 't4', status: null })] } as never);
		await h.step(STARTING_MS);
		expect(p.ends().map((e) => [e.sub, e.code])).toEqual([[gone, 'exited']]);
	});
});

describe('what a Claude session runs with', () => {
	const open = async (o: Parameters<typeof fakeClaude>[0] = {}, file: string[] = []) => {
		const t = fakeClaude(o);
		const h = agentHost({ file, hc: t.hc, deps: t.deps });
		const p = h.link('phone', 'phone');
		await p.follow('t3');
		await h.settle();
		const set = async (setting: string, value: string) => {
			const answer = p.post({ t: 'session.setting', sessionKey: 'claude:cs1', setting, value, scope: 'session' });
			for (let i = 0; i < 30; i++) await h.step(100);
			return answer() as { t: string; code?: string; message?: string };
		};
		return { t: t.c, h, p, set };
	};
	/** A reply with its usage: a conversation Claude has cached for its model. */
	const conversation = () => [said('hello'), replied('hi').replace('"role":"assistant"', '"role":"assistant","model":"claude-opus-5-6","usage":{"input_tokens":1200,"output_tokens":5}'), ended()];

	it('is read off the screen before the first prompt, and offered to be changed', async () => {
		const { p } = await open();
		expect(p.held().info).toMatchObject({
			model: { current: { id: 'claude-opus-5-6', label: 'Opus 5.6' }, asOf: 'live', enabled: true, options: [{ id: 'opus' }, { id: 'sonnet' }, { id: 'haiku' }, { id: 'fable' }] },
			effort: { current: { id: 'high' }, enabled: true },
			mode: { current: { id: 'auto' }, enabled: false },
		});
		expect(p.held().info!.model.confirm).toBeUndefined();
	});

	it('changes the model in a new session, for this session only', async () => {
		const { t, set } = await open();
		expect(await set('model', 'sonnet')).toMatchObject({ t: 'ack' });
		expect(t.keys).toEqual(['down', 'down', 'down', 's']);
		expect([t.model, t.sent]).toEqual(['Sonnet 5.6', ['/model']]);
	});

	it('asks the user first where there is a conversation, and then says yes to Claude', async () => {
		const { t, p, set } = await open({ asks: true }, conversation());
		expect(Object.keys(p.held().info!.model.confirm!)).toEqual(['sonnet', 'haiku', 'fable']);
		expect(await set('model', 'haiku')).toMatchObject({ t: 'ack' });
		expect(t.keys).toEqual(['down', 'down', 'down', 'down', 's', 'enter']);
		expect(t.model).toBe('Haiku 5.5');
	});

	it('answers Claude no when the user was never asked, and says that nothing changed', async () => {
		const { t, set } = await open({ asks: true });
		expect(await set('model', 'haiku')).toMatchObject({ t: 'error', code: 'unavailable', message: expect.stringContaining('Nothing was changed') });
		expect([t.model, t.view]).toEqual(['Opus 5.6', 'prompt']);
	});

	it('takes Claude’s dim suggestion for no draft, and leaves a draft alone', async () => {
		const suggested = await open({ input: 'run the tests too', dim: true }, conversation());
		expect(await suggested.set('model', 'sonnet')).toMatchObject({ t: 'ack' });
		const draft = await open({ input: 'run the tests too' }, conversation());
		expect(await draft.set('model', 'sonnet')).toMatchObject({ t: 'error', message: expect.stringContaining('holds a draft') });
		expect(draft.t.sent).toEqual([]);
	});

	it('holds a prompt back until the picker is closed', async () => {
		const { t, h, p } = await open();
		const changed = p.post({ t: 'session.setting', sessionKey: 'claude:cs1', setting: 'model', value: 'sonnet', scope: 'session' });
		await h.step(100);
		expect(t.view).toBe('model');
		const prompted = p.post({ t: 'session.prompt', sessionKey: 'claude:cs1', promptId: 'p1', text: 'go', when: 'now' });
		await micro();
		expect(t.sent).toEqual(['/model']);
		for (let i = 0; i < 30; i++) await h.step(100);
		expect([changed(), prompted()]).toMatchObject([{ t: 'ack' }, { t: 'ack' }]);
		expect([t.sent, t.intoPicker]).toEqual([['/model', 'go'], []]);
	});

	it('refuses the mode and a model Claude does not have, without touching the terminal', async () => {
		const { t, set } = await open();
		expect(await set('mode', 'plan')).toMatchObject({ t: 'error', code: 'unsupported' });
		expect(await set('model', 'gpt-y')).toMatchObject({ t: 'error', code: 'unsupported' });
		expect([t.sent, t.keys]).toEqual([[], []]);
	});
});
