// agent.read and agent.screen: a session nobody has open, read by its terminal's address (v3link.test.ts
// has the same over a real link).
import { describe, expect, it } from 'vitest';
import { AgentPage, AgentScreen } from '@gjetr/protocol/v3';
import { READY_MS } from '../src/session/service.ts';
import { agentHost, claude, ended, replied, said } from './agentHost.ts';

const turnsOf = (n: number) => Array.from({ length: n }, (_, i) => [said(`question ${i + 1}`), replied(`answer ${i + 1}`), ended()]).flat();
const read = (addr = 't3', more: Record<string, unknown> = {}) => ({ t: 'agent.read', addr, turns: 2, ...more });

describe('agent.read', () => {
	it('gives the newest turns of a session nobody has open, and pages back from there', async () => {
		const h = agentHost({ file: turnsOf(5) });
		const c = h.link();
		const page = AgentPage.parse(await c.ask(read()));
		expect(page).toMatchObject({ sessionKey: 'claude:cs1', addr: 't3', agent: 'claude-code', earlier: 3, pending: null, messages: [] });
		expect(page.turns.map((t) => [t.n, t.prompt])).toEqual([[4, 'question 4'], [5, 'question 5']]);
		const before = AgentPage.parse(await c.ask(read('t3', { before: page.turns[0]!.id })));
		expect(before.turns.map((t) => t.prompt)).toEqual(['question 2', 'question 3']);
		expect(before.earlier).toBe(1);
		expect(c.error(await c.ask(read('t3', { before: 'gone' })))).toBe('stale');
		// Nothing was written anywhere: no label, no word to the terminal.
		expect(h.calls).toEqual([]);
	});

	it('pages past what a big turn leaves room for, without losing any', async () => {
		const big = 'x'.repeat(30_000);
		const h = agentHost({ file: Array.from({ length: 12 }, (_, i) => [said(`q${i + 1}`), replied(big), ended()]).flat() });
		const c = h.link();
		const got: number[] = [];
		let before: string | undefined;
		for (let i = 0; i < 6; i++) {
			const page = AgentPage.parse(await c.ask(read('t3', { turns: 10, ...(before ? { before } : {}) })));
			got.unshift(...page.turns.map((t) => t.n));
			expect(page.earlier).toBe(page.turns[0]!.n - 1);
			before = page.turns[0]!.id;
			if (!page.earlier) break;
		}
		expect(got).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
	});

	it('waits for a slow transcript, and says when it is still not read', async () => {
		const waiting: Array<() => void> = [];
		const h = agentHost({ readWaits: () => new Promise<void>((r) => void waiting.push(r)) });
		const c = h.link();
		const first = c.post(read());
		await h.settle();
		expect(first()).toBeUndefined();
		for (let ms = 0; ms <= READY_MS; ms += 1000) await h.step(1000);
		expect(c.error(first())).toBe('not-ready');
		const second = c.post(read());
		await h.step(1000);
		for (let i = 0; i < 5; i++) {
			for (const go of waiting.splice(0)) go();
			await h.step();
		}
		expect(second()).toMatchObject({ turns: [{ prompt: 'hello' }] });
	});

	it('tells what is on its way: held, and handed over but not in the conversation', async () => {
		const h = agentHost();
		const c = h.link();
		await c.send('p1', 'first');
		await h.status('working');
		await c.send('p2', 'second');
		const messages = async () => (await c.ask<AgentPage>(read())).messages.map((m) => [m.promptId, m.state, m.text]);
		expect(await messages()).toEqual([['p1', 'handed-over', 'first'], ['p2', 'queued', 'second']]);
		// A sent row leaves the view after a while; the message is still on its way.
		await h.step(30_000);
		expect(await messages()).toHaveLength(2);
		await h.grow(said('first'));
		expect(await messages()).toEqual([['p2', 'queued', 'second']]);
	});

	it('says why a terminal has no session to read', async () => {
		const h = agentHost({ terms: [claude('idle', { address: 't4', labels: {} }), claude('idle', { address: 't5', state: 'finished' })] });
		const c = h.link();
		const none = await c.ask<{ code: string; message: string }>(read('t4'));
		expect(none).toMatchObject({ code: 'no-session' });
		expect(none.message).toMatch(/hook/);
		expect(c.error(await c.ask(read('t5')))).toBe('exited');
		expect(c.error(await c.ask(read('t9')))).toBe('unknown-terminal');
	});
});

describe('agent.screen', () => {
	it('reads what an agent’s terminal shows, also one with no session view, and only an agent’s', async () => {
		const h = agentHost({
			terms: [claude('idle', { address: 'mac/t4', labels: {} }), claude('idle', { address: 't6', argv: ['bash'], labels: {}, status: null })],
			hc: (m) => (m === 'terminal.read' ? { text: 'Do you trust this folder?', complete: true, how: 'screen' } : undefined),
		});
		const c = h.link();
		const screen = AgentScreen.parse(await c.ask({ t: 'agent.screen', addr: 'mac/t4' }));
		expect(screen).toEqual({ addr: 'mac/t4', text: 'Do you trust this folder?', at: expect.any(String) });
		expect(h.calls).toEqual([{ method: 'terminal.read', terminal: 'mac/t4', lines: 0 }]);
		expect(c.error(await c.ask({ t: 'agent.screen', addr: 't6' }))).toBe('not-agent');
		expect(c.error(await c.ask({ t: 'agent.screen', addr: 't9' }))).toBe('unknown-terminal');
	});

	it('says when it is not all', async () => {
		const h = agentHost({ hc: () => ({ text: 'x', complete: false, how: 'screen', why: 'working' }) });
		expect(await h.link().ask({ t: 'agent.screen', addr: 't3', lines: 200 })).toMatchObject({ text: 'x', partial: true });
	});
});
