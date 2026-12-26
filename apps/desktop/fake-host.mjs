// A host of nobody's: one agent that asks for permission, a Chief of Staff that can be called, and a list of what
// the app answers. For trying notifications, answers and calls without an agent's real question or a voice service.
// Calls need the answering side: cargo build --release -p gjetr-call --example answer, and GJETR_CALL_WAV for the
// app, so that no microphone is opened. SIGUSR1 parks the call, SIGUSR2 wakes it. The Chief of Staff has a terminal
// of its own, t9, which says what is typed to it and ends on a `q`.
//   node apps/desktop/fake-host.mjs <runtime dir> [seconds]     GJETR_RUNTIME_DIR=<runtime dir> for the app
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createInterface } from 'node:readline';
import { WebSocketServer } from 'ws';

const [dir, secs = '60'] = process.argv.slice(2);
const wss = new WebSocketServer({ port: 0, host: '127.0.0.1', handleProtocols: () => 'gjetr-live.3' });
const say = (o) => console.log(JSON.stringify(o));

/** [0][flags][header's length, u16 LE][header][body] */
function frame(header, body) {
	const h = Buffer.from(JSON.stringify(header));
	const len = Buffer.alloc(2);
	len.writeUInt16LE(h.length);
	return Buffer.concat([Buffer.from([0, 0]), len, h, body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body))]);
}
function read(b) {
	const end = 4 + b.readUInt16LE(2);
	const rest = b.subarray(end).toString();
	return [JSON.parse(b.subarray(4, end).toString()), rest ? JSON.parse(rest) : {}];
}

const at = new Date().toISOString();
const agent = { addr: 't1', machine: 'box', agent: 'claude', name: 'parser fix', at };
const asks = { ...agent, id: 'p:t1:1', kind: 'permission', actions: ['approve', 'deny'], request: { id: 'req-1', kind: 'permission', summary: 'Bash: grep -n "<b>" *.html', decidable: true } };
const done = { ...agent, id: 'd:t2:1', addr: 't2', name: 'docs', kind: 'done', last: 'All tests pass & the docs are up.' };

const chiefs = { addr: 't9', machine: 'box', name: 'chief-of-staff', agent: 'codex', isAgent: true, cwd: '/home/user', attention: 'idle', turn: 1, pinned: false, lineId: 'cos' };
const workspace = { machines: [{ name: 'box', state: 'local' }], spaces: [], terms: [chiefs] };

const lines = [{ id: 'cos', kind: 'cos', title: 'Chief of Staff', state: 'idle', unheard: 0 }];
const answerer = resolve(import.meta.dirname, process.env.CARGO_TARGET_DIR ?? 'target', 'release/examples/answer');

wss.on('connection', (ws) => {
	let call;
	/** The answer to an offer, from a process that then is the other end of the call. */
	function answer(offer, then) {
		call.peer?.stdin.end();
		call.peer = spawn(answerer, { stdio: ['pipe', 'pipe', 'inherit'] });
		call.peer.stdin.write(JSON.stringify(offer.sdp) + '\n');
		let first = true;
		createInterface(call.peer.stdout).on('line', (l) => {
			if (first) then({ kind: 'webrtc', sdp: JSON.parse(l) });
			else say({ heard: JSON.parse(l) });
			first = false;
		});
	}
	const follow = (n) => {
		panels = { sub: n, rev: 1 };
		ws.send(frame({ t: 'sub.snap', sub: n, epoch: 'w', rev: 1 }, workspace));
	};
	const tell = (t, b) => ws.send(frame({ t }, b));
	const spoken = (role, text, final) => tell('event', { at: new Date().toISOString(), lineId: call.lineId, callId: call.callId, event: { type: 'transcript', role, text, final } });
	const on = (signal, f) => {
		process.on(signal, f);
		ws.on('close', () => process.off(signal, f));
	};
	on('SIGUSR1', () => {
		if (!call) return;
		call.peer.stdin.end();
		tell('call.parked', { callId: call.callId });
	});
	on('SIGUSR2', () => call && tell('call.wake', { callId: call.callId }));
	ws.on('close', () => call?.peer?.stdin.end());
	let rev = 0;
	let sub;
	/** The subscription of the panels, and where the Chief of Staff's terminal streams. */
	let panels;
	let stream;
	const frames = (kind, bytes) => {
		const head = Buffer.alloc(6);
		head[0] = 1;
		head.writeUInt32LE(stream, 1);
		head[5] = kind;
		ws.send(Buffer.concat([head, Buffer.from(bytes)]));
	};
	const typed = (keys) => {
		say({ typed: keys });
		if (keys !== 'q') return frames(0, `you typed ${JSON.stringify(keys)}\r\n`);
		tell('term.closed', { streamId: stream, reason: 'ended' });
		ws.send(frame({ t: 'sub.patch', sub: panels.sub, epoch: 'w', rev: ++panels.rev }, { removed: ['t9'] }));
	};
	const alerts = (list) => ws.send(frame({ t: 'sub.snap', sub, epoch: 'e', rev: ++rev }, { alerts: list }));
	ws.on('message', (m) => {
		if (m[0] === 1) return m[5] === 0 ? typed(m.subarray(6).toString()) : undefined;
		const [h, b] = read(m);
		if (h.t === 'hello') {
			ws.send(frame({ t: 'welcome' }, { host: { id: 'h', name: 'box', version: '0' }, caps: ['subs', 'term', 'alerts', 'calls', 'park'], snapshot: { lines, calls: [] }, mediaPlan: { kind: 'webrtc', dataChannels: ['oai-events'] }, limits: {} }));
			sub = b.subs?.find((s) => s.what.kind === 'alerts')?.sub;
			alerts([]);
			const w = b.subs?.find((s) => s.what.kind === 'workspace')?.sub;
			if (w !== undefined) follow(w);
			setTimeout(() => alerts([asks, done]), 1500);
		} else if (h.t === 'sub' && b.kind === 'workspace') follow(h.sub);
		else if (h.t === 'term.attach') {
			stream = 5;
			tell('term.attached', { reqId: b.reqId, streamId: stream });
			frames(0, `\x1b[1mChief of Staff\x1b[0m, its own terminal (${b.addr})\r\n`);
		} else if (h.t === 'call.start') {
			call = b;
			say({ start: b.lineId, caps: b.caps });
			answer(b.media, (media) => {
				tell('call.accepted', { callId: b.callId, media });
				setTimeout(() => spoken('user', 'How far is the parser?', true), 1500);
				setTimeout(() => call && spoken('assistant', 'Two tests are left, and one of them waits for your answer about the grep.', false), 2500);
			});
		} else if (h.t === 'call.resume') answer(b.media, (media) => tell('call.resumed', { callId: b.callId, media }));
		else if (h.t === 'call.end') {
			say({ end: b.reason });
			call.peer.stdin.end();
			call = undefined;
			tell('call.ended', { callId: b.callId, reason: 'client' });
		} else if (h.t.startsWith('call.') || h.t.startsWith('line.')) say({ [h.t]: { ...b, callId: undefined } });
		else if (h.t === 'ping') ws.send(frame({ t: 'pong' }));
		else if (h.t === 'term.watch' && b.on) ws.send(frame({ t: 'term.info' }, { addr: b.addr, live: true, name: 'parser fix', machine: 'box', attention: 'blocked', session: 'claude-code', agent: 'claude' }));
		else if (h.t === 'term.decide') {
			say({ decide: b });
			ws.send(frame({ t: 'session.answered' }, { reqId: b.reqId, ok: true, outcome: 'sent' }));
			setTimeout(() => alerts([done]), 300);
		}
	});
});
wss.on('listening', () => {
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, 'local.endpoint'), `ws://127.0.0.1:${wss.address().port}/v1#fake\n`);
	say({ port: wss.address().port });
});
setTimeout(() => process.exit(0), Number(secs) * 1000);
