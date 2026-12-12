// A synthetic Responses endpoint for real Codex runs without an account (after Gjetr Obsidian's
// scripts/codex/lib/responsesStub.mjs, MIT, same author). It answers on 127.0.0.1 by the latest
// user text:
//   run <label>   a shell call that appends <label> to the count file, then prints 42
//   anything else "ok <text>"
// After a function_call_output it answers "done <call_id>"; the title request gets a fixed title.
import { createServer } from 'node:http';

type Ev = Record<string, unknown>;
const sse = (ev: Ev) => `event: ${String(ev.type)}\ndata: ${JSON.stringify(ev)}\n\n`;
const created = (id: string): Ev => ({ type: 'response.created', response: { id } });
const completed = (id: string): Ev => ({
	type: 'response.completed',
	response: { id, usage: { input_tokens: 10, input_tokens_details: null, output_tokens: 2, output_tokens_details: null, total_tokens: 12 } },
});
const message = (id: string, text: string): Ev => ({ type: 'response.output_item.done', item: { type: 'message', role: 'assistant', id, content: [{ type: 'output_text', text }] } });
const call = (callId: string, args: unknown): Ev => ({ type: 'response.output_item.done', item: { type: 'function_call', call_id: callId, name: 'exec_command', arguments: JSON.stringify(args) } });

type Item = { type?: string; role?: string; content?: unknown; call_id?: string };
const textOf = (i: Item | undefined): string => {
	if (!i || i.type !== 'message') return '';
	if (typeof i.content === 'string') return i.content;
	return ((i.content as Array<{ text?: string }>) ?? []).map((p) => p.text ?? '').join('');
};

export interface Stub {
	url: string;
	requests: Array<{ n: number; decision: string }>;
	close(): void;
}

export function startStub(countFile: string): Promise<Stub> {
	const requests: Stub['requests'] = [];
	let seq = 0;
	const server = createServer((req, res) => {
		let body = '';
		req.on('data', (d: Buffer) => (body += d.toString()));
		req.on('end', () => {
			if (req.method !== 'POST' || !req.url?.includes('/responses')) return void res.writeHead(404).end();
			let json: { input?: Item[] } = {};
			try {
				json = JSON.parse(body) as typeof json;
			} catch {
				/* empty */
			}
			const input = Array.isArray(json.input) ? json.input : [];
			const last = input.at(-1);
			const lastUser = textOf(input.filter((i) => i.type === 'message' && i.role === 'user').at(-1)).trim();
			const n = ++seq;
			const rid = `resp-${n}`;
			let decision = 'ok';
			let events: Ev[];
			const m = /^run\s+(\S+)/.exec(lastUser.split('\n').pop() ?? '') ?? /^run\s+(\S+)/.exec(lastUser);
			if (lastUser.startsWith('Generate a concise')) {
				decision = 'title';
				events = [created(rid), message(`msg-${n}`, 'Test title'), completed(rid)];
			} else if (last?.type === 'function_call_output') {
				decision = `done:${last.call_id}`;
				events = [created(rid), message(`msg-${n}`, `done ${last.call_id}`), completed(rid)];
			} else if (m) {
				const callId = `call-${m[1]}-${n}`;
				decision = `exec:${callId}`;
				events = [created(rid), call(callId, { cmd: `echo ${m[1]} >> ${countFile} && echo 42`, yield_time_ms: 5000 }), completed(rid)];
			} else events = [created(rid), message(`msg-${n}`, `ok ${lastUser.slice(0, 40)}`), completed(rid)];
			requests.push({ n, decision });
			res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
			res.end(events.map(sse).join(''));
		});
	});
	return new Promise((resolve) => {
		server.listen(0, '127.0.0.1', () => {
			const port = (server.address() as { port: number }).port;
			resolve({ url: `http://127.0.0.1:${port}`, requests, close: () => server.close() });
		});
	});
}

/** A scratch Codex home whose only provider is the stub. */
export function stubConfig(stubUrl: string, work: string): string {
	return [
		'model = "mock-model"',
		'approval_policy = "on-request"',
		'sandbox_mode = "danger-full-access"',
		'model_provider = "mock_provider"',
		'check_for_update_on_startup = false',
		'',
		'[model_providers.mock_provider]',
		'name = "Mock provider for test"',
		`base_url = "${stubUrl}/v1"`,
		'wire_api = "responses"',
		'request_max_retries = 0',
		'stream_max_retries = 0',
		'supports_websockets = false',
		'',
		`[projects."${work}"]`,
		'trust_level = "trusted"',
		'',
	].join('\n');
}
