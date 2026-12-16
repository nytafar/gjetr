import type { DelegationEvent, PromptVars } from '@gjetr-live/engine';
import { describe, expect, it } from 'vitest';
import { connectAppServer } from '../src/index.ts';
import { cosTargets } from '../src/cos/index.ts';
import { fakeAppServer, type FakeCodexOptions } from '../src/testing/fakeCodex.ts';

const realClock = { now: () => Date.now(), after: (ms: number, fn: () => void) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); } };

async function setup(opts: FakeCodexOptions = {}, saved: string | null = null, tuning: { model?: string; effort?: string; serviceTier?: string; instructions?: string; vars?: () => PromptVars } = {}) {
	const fake = fakeAppServer({ clock: realClock, turnDelayMs: 20, ...opts });
	const as = await connectAppServer(fake.open, { client: { name: 't', version: '0' }, clock: realClock });
	let stored = saved;
	const cos = cosTargets({
		appServer: () => as, instructions: 'COS', cwd: '/tmp/cos', approvalPolicy: 'never', sandbox: 'danger-full-access', ...tuning,
		threadStore: { load: () => stored, save: (id) => (stored = id) },
	});
	return { fake, cos, stored: () => stored };
}
async function collect(it: AsyncIterable<DelegationEvent>) {
	const out: DelegationEvent[] = [];
	for await (const e of it) out.push(e);
	return out;
}

describe('cosTargets', () => {
	it('starts the CoS thread once with its instructions and answers each delegation in order', async () => {
		const { fake, cos, stored } = await setup({ turnReply: (s) => `Answer to ${s.length}` });
		const [a, b] = await Promise.all([collect(cos.delegate('cos', { id: 'd1', text: 'one' })), collect(cos.delegate('cos', { id: 'd2', text: 'two' }))]);
		expect(a).toEqual([{ type: 'accepted' }, { type: 'result', text: expect.stringMatching(/^Answer to/), status: 'ok', final: true }]);
		expect(b.at(-1)).toMatchObject({ type: 'result', final: true });
		expect(fake.core.calls('thread/start')).toHaveLength(1);
		expect(fake.core.calls('thread/start')[0]!.params).toMatchObject({ developerInstructions: 'COS', approvalPolicy: 'never', sandbox: 'danger-full-access', cwd: '/tmp/cos' });
		const turns = fake.core.calls('turn/start').map((c) => c.params);
		expect(turns.map((t) => t.clientUserMessageId)).toEqual(['d1', 'd2']);
		expect(turns[0].input[0].text).toContain('"one"');
		expect(stored()).toMatch(/^thread-/);
	});

	it('reads the tag the answer opens with as its outcome, and takes the tag out of the text', async () => {
		const replies: Record<string, string> = {
			a: '[sent] api got the message.',
			b: '**[checked]** api is at its prompt.',
			c: '[waiting] Which session do you mean?',
			d: '[FAILED] hc did not answer.',
			e: '[started] ios is running.',
			f: '[done]',
			g: '[finished] is not a tag.',
			h: 'Sent, but without a tag.',
			i: '[sendt] Norwegian words are not tags either.',
		};
		const { cos } = await setup({ turnReply: (s) => replies[/"(.)"$/.exec(s)![1]!]! });
		const results = [];
		for (const k of Object.keys(replies)) results.push((await collect(cos.delegate('cos', { id: `d-${k}`, text: k }))).at(-1));
		expect(results).toEqual([
			{ type: 'result', text: 'api got the message.', status: 'ok', final: true, outcome: 'sent' },
			{ type: 'result', text: 'api is at its prompt.', status: 'ok', final: true, outcome: 'checked' },
			{ type: 'result', text: 'Which session do you mean?', status: 'question', final: true, outcome: 'waiting' },
			{ type: 'result', text: 'hc did not answer.', status: 'ok', final: true, outcome: 'failed' },
			{ type: 'result', text: 'ios is running.', status: 'ok', final: true, outcome: 'started' },
			{ type: 'result', text: '', status: 'ok', final: true, outcome: 'done' },
			{ type: 'result', text: replies.g, status: 'ok', final: true },
			{ type: 'result', text: replies.h, status: 'ok', final: true },
			{ type: 'result', text: replies.i, status: 'ok', final: true },
		]);
	});

	it('tells CoS the request id, whether it came on a call or typed, and which other requests are still open', async () => {
		const { fake, cos } = await setup({ turnDelayMs: 30 });
		await Promise.all([
			collect(cos.delegate('cos', { id: 'd1', text: 'Tell api to continue', via: 'call' })),
			collect(cos.delegate('cos', { id: 'd2', text: 'How is the   ios session on the Mac doing now?', via: 'call' })),
			collect(cos.delegate('cos', { id: 'd3', text: 'check CI', via: 'text' })),
		]);
		const inputs = fake.core.calls('turn/start').map((c) => c.params.input[0].text as string);
		expect(inputs).toEqual([
			'Request d1, on a call. Other open requests: d2 "How is the ios session …", d3 "check CI". Answer in English.\n'
				+ 'The user said (speech recognition, may contain errors): "Tell api to continue"',
			'Request d2, on a call. Other open requests: d3 "check CI". Answer in English.\n'
				+ 'The user said (speech recognition, may contain errors): "How is the   ios session on the Mac doing now?"',
			'Request d3, typed. No other open requests. Answer in English.\nThe user wrote: "check CI"',
		]);
	});

	it('fills the user and the language into its instructions and each request', async () => {
		const vars = (): PromptVars => ({ user: 'Kari', language: 'Norwegian Bokmål' });
		const { fake, cos } = await setup({}, null, { instructions: 'You are {{user}}\'s Chief of Staff. Answer in {{language}}.', vars });
		await collect(cos.delegate('cos', { id: 'd1', text: 'sjekk CI', via: 'call' }));
		expect(fake.core.calls('thread/start')[0]!.params).toMatchObject({ developerInstructions: 'You are Kari\'s Chief of Staff. Answer in Norwegian Bokmål.' });
		expect(fake.core.calls('turn/start')[0]!.params.input[0].text).toBe(
			'Request d1, on a call. No other open requests. Answer in Norwegian Bokmål.\nKari said (speech recognition, may contain errors): "sjekk CI"',
		);
	});

	it('runs the thread on the configured model and tier, and each turn at the configured effort', async () => {
		const { fake, cos } = await setup({}, null, { model: 'gpt-6.2-sol', effort: 'medium', serviceTier: 'priority' });
		await collect(cos.delegate('cos', { id: 'd1', text: 'one' }));
		expect(fake.core.calls('thread/start')[0]!.params).toMatchObject({ model: 'gpt-6.2-sol', serviceTier: 'priority' });
		expect(fake.core.calls('turn/start')[0]!.params).toMatchObject({ effort: 'medium' });
	});

	it('lists CoS pinned, working while a turn runs', async () => {
		const { cos } = await setup({ turnDelayMs: 200 });
		expect(await cos.list()).toEqual([{ id: 'cos', kind: 'cos', title: 'Chief of Staff', state: 'idle', unheard: 0, pinned: true, activity: 'idle', changedAt: expect.any(String) }]);
		const run = collect(cos.delegate('cos', { id: 'd1', text: 'hello' }));
		await new Promise((r) => setTimeout(r, 30));
		expect(await cos.list()).toMatchObject([{ state: 'working', activity: 'working', pinned: true }]);
		await run;
	});

	it('says on the line whether CoS works, waits on the user or is done, and how many wait behind', async () => {
		const replies: Record<string, string> = { a: '[done]', b: '[waiting] Which session do you mean?' };
		const { cos } = await setup({ turnDelayMs: 100, turnReply: (s) => replies[/"(.)"$/.exec(s)![1]!]! });
		const runs = [collect(cos.delegate('cos', { id: 'd1', text: 'a' })), collect(cos.delegate('cos', { id: 'd2', text: 'b' }))];
		await new Promise((r) => setTimeout(r, 30));
		expect(await cos.list()).toMatchObject([{ activity: 'working', subtitle: '1 queued' }]);
		await runs[0];
		await new Promise((r) => setTimeout(r, 10));
		const [mid] = await cos.list();
		expect(mid).toMatchObject({ activity: 'working' });
		expect(mid).not.toHaveProperty('subtitle');
		await runs[1];
		expect(await cos.list()).toMatchObject([{ activity: 'waiting' }]);
		await collect(cos.delegate('cos', { id: 'd3', text: 'a' }));
		expect(await cos.list()).toMatchObject([{ activity: 'done' }]);
	});

	it('names its thread for the session view, and says when a new one replaces it', async () => {
		const { cos, fake } = await setup();
		expect(cos.threadId()).toBe(null);
		const seen: string[] = [];
		cos.onThread((id) => seen.push(id));
		await collect(cos.delegate('cos', { id: 'd1', text: 'hello' }));
		expect(cos.threadId()).toMatch(/^thread-/);
		expect(seen).toEqual([cos.threadId()]);
		expect(cos.appServer()).not.toBe(null);
		expect(fake.core.calls('thread/start')).toHaveLength(1);
		// A saved thread is named before CoS has resumed it.
		const saved = await setup({}, 'thread-saved');
		expect(saved.cos.threadId()).toBe('thread-saved');
	});

	it('resumes a saved thread', async () => {
		const { fake, cos } = await setup({}, 'thread-saved');
		await collect(cos.delegate('cos', { id: 'd1', text: 'hello' }));
		expect(fake.core.calls('thread/start')).toHaveLength(0);
		expect(fake.core.calls('thread/resume')[0]!.params).toMatchObject({ threadId: 'thread-saved', developerInstructions: 'COS' });
	});

	it('cancels a running turn with turn/interrupt', async () => {
		const { fake, cos } = await setup({ turnDelayMs: 5000 });
		const run = collect(cos.delegate('cos', { id: 'd1', text: 'lang jobb' }));
		await new Promise((r) => setTimeout(r, 30));
		expect(cos.busy).toBe(true);
		await cos.cancel('cos', 'd1');
		expect(await run).toEqual([{ type: 'accepted' }, { type: 'failed', message: 'interrupted' }]);
		expect(fake.core.calls('turn/interrupt')).toHaveLength(1);
	});

	it('fails cleanly for an unknown line and when Codex is gone', async () => {
		const { cos, fake } = await setup({ turnDelayMs: 5000 });
		expect(await collect(cos.delegate('nope', { id: 'x', text: 'y' }))).toEqual([{ type: 'failed', message: 'unknown line nope' }]);
		const run = collect(cos.delegate('cos', { id: 'd1', text: 'hello' }));
		await new Promise((r) => setTimeout(r, 30));
		fake.kill();
		expect((await run).at(-1)).toEqual({ type: 'failed', message: 'Codex stopped' });
	});
});
