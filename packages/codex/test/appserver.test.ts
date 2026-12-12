import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeClock } from '@gjetr-live/protocol';
import { describe, expect, it } from 'vitest';
import { connectAppServer, createAppServer, RpcCallError, RpcReplyError, RpcTimeoutError, type MessageChannel } from '../src/index.ts';
import { stdioChannel } from '../src/appserver/node.ts';
import { fakeAppServer } from '../src/testing/fakeCodex.ts';

const realClock = { now: () => Date.now(), after: (ms: number, fn: () => void) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); } };
const tick = () => new Promise((r) => setTimeout(r, 0));

/** A channel that replays a recorded app-server's outgoing frames in order. */
function replayChannel(file: string): { channel: MessageChannel; sent: string[]; flush(): void } {
	const frames = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { dir: string; msg: unknown });
	const incoming = frames.filter((f) => f.dir === 'in').map((f) => JSON.stringify(f.msg));
	const sent: string[] = [];
	let h: ((t: string) => void) | null = null;
	return {
		sent,
		channel: { send: (t) => void sent.push(t), onMessage: (x) => (h = x), onEnd: () => {}, close: () => {} },
		flush: () => { for (const t of incoming) h?.(t); },
	};
}

describe('AppServer', () => {
	it('correlates responses, routes notifications and answers unknown server requests with -32601', async () => {
		const fake = fakeAppServer();
		const server = await connectAppServer(fake.open, { client: { name: 't', version: '0' }, clock: realClock });
		const started: string[] = [];
		server.on('thread/started', (p) => started.push(p.thread.id));
		const res = await server.request<{ thread: { id: string } }>('thread/start', { cwd: '/tmp' });
		await tick();
		expect(started).toEqual([res.thread.id]);
		await expect(server.request('nope/method')).rejects.toBeInstanceOf(RpcCallError);
		expect(fake.core.calls('initialize')[0]!.params.capabilities).toEqual({ experimentalApi: true });
	});

	it('times out on the clock', async () => {
		const clock = fakeClock();
		const sent: string[] = [];
		const server = createAppServer({ send: (t) => void sent.push(t), onMessage: () => {}, onEnd: () => {}, close: () => {} }, clock);
		const p = server.request('slow', undefined, { timeoutMs: 1000 });
		clock.advance(1000);
		await expect(p).rejects.toBeInstanceOf(RpcTimeoutError);
	});

	it('server request handlers: result, error reply, and -32601 fallback', async () => {
		let deliver!: (t: string) => void;
		const sent: unknown[] = [];
		const server = createAppServer({ send: (t) => void sent.push(JSON.parse(t)), onMessage: (h) => (deliver = h), onEnd: () => {}, close: () => {} }, realClock);
		server.onServerRequest((r) => (r.method === 'item/commandExecution/requestApproval' ? { decision: 'decline' } : undefined));
		server.onServerRequest((r) => { if (r.method === 'bad') throw new RpcReplyError(-32000, 'nope'); return undefined; });
		deliver(JSON.stringify({ id: 0, method: 'item/commandExecution/requestApproval', params: {} }));
		deliver(JSON.stringify({ id: 'x', method: 'bad' }));
		deliver(JSON.stringify({ id: 2, method: 'mcpServer/elicitation/request' }));
		await tick();
		expect(sent).toEqual([
			{ id: 0, result: { decision: 'decline' } },
			{ id: 'x', error: { code: -32000, message: 'nope' } },
			{ id: 2, error: { code: -32601, message: 'method not supported: mcpServer/elicitation/request' } },
		]);
	});

	it("unhandled: 'leave' sends nothing for a request nobody answers; reply answers it later (B20)", async () => {
		let deliver!: (t: string) => void;
		const sent: unknown[] = [];
		const server = createAppServer({ send: (t) => void sent.push(JSON.parse(t)), onMessage: (h) => (deliver = h), onEnd: () => {}, close: () => {} }, realClock, { unhandled: 'leave' });
		const seen: unknown[] = [];
		server.onServerRequest((r) => void seen.push(r.id));
		deliver(JSON.stringify({ id: 7, method: 'item/fileChange/requestApproval', params: {} }));
		deliver(JSON.stringify({ id: 8, method: 'item/commandExecution/requestApproval', params: {} }));
		await tick();
		expect(seen).toEqual([7, 8]);
		expect(sent).toEqual([]);
		expect(server.reply(8, { decision: 'accept' })).toBe(true);
		expect(sent).toEqual([{ id: 8, result: { decision: 'accept' } }]);
	});

	it('reply says false when the channel did not take it, or the link has ended', () => {
		let up = false;
		let end!: (e: { reason: string }) => void;
		const server = createAppServer({ send: () => up, onMessage: () => {}, onEnd: (h) => (end = h), close: () => {} }, realClock, { unhandled: 'leave' });
		expect(server.reply(1, {})).toBe(false);
		up = true;
		expect(server.reply(1, {})).toBe(true);
		end({ reason: 'gone' });
		expect(server.reply(1, {})).toBe(false);
	});

	it('replays the recorded 0.174 call through the client', async () => {
		const r = replayChannel(join(import.meta.dirname, '../../../fixtures/codex-0.174/s2v3-webrtc-call.jsonl'));
		const server = createAppServer(r.channel, realClock);
		const seen: string[] = [];
		server.on('*', (_p, m) => seen.push(m));
		r.flush();
		expect(seen).toContain('thread/realtime/sdp');
		expect(seen).toContain('thread/realtime/transcript/done');
		expect(seen.filter((m) => m === 'thread/realtime/itemAdded')).toHaveLength(1);
	});

	it('fake-codex runs as a process and answers initialize and realtime/start', async () => {
		const bin = join(import.meta.dirname, '../bin/fake-codex.mjs');
		const server = await connectAppServer(() => stdioChannel(['node', bin, 'app-server']), { client: { name: 't', version: '0' }, clock: realClock });
		const th = await server.request<{ thread: { id: string } }>('thread/start', { ephemeral: true });
		const sdp = new Promise<string>((res) => server.on('thread/realtime/sdp', (p) => res(p.sdp)));
		await server.request('thread/realtime/start', { threadId: th.thread.id, transport: { type: 'webrtc', sdp: 'v=0' } });
		expect(await sdp).toMatch(/^v=0\r\n/);
		server.close();
		void spawn;
	});
});

describe.skipIf(!process.env.GJETR_LIVE_E2E)('real codex', () => {
	it('initialize + account/read', async () => {
		const server = await connectAppServer(() => stdioChannel(['codex', 'app-server']), { client: { name: 'gjetr-live-test', version: '0' }, clock: realClock });
		const acc = await server.request<{ account: { type: string } | null }>('account/read', {});
		expect(acc.account?.type).toBe('chatgpt');
		server.close();
	});
});
