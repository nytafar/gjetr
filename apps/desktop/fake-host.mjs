// A host of nobody's: one agent that asks for permission, and a list of what the app answers. For trying the
// app's notifications and answers without an agent's real question.
//   node apps/desktop/fake-host.mjs <runtime dir> [seconds]     GJETR_RUNTIME_DIR=<runtime dir> for the app
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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

wss.on('connection', (ws) => {
	let rev = 0;
	let sub;
	const alerts = (list) => ws.send(frame({ t: 'sub.snap', sub, epoch: 'e', rev: ++rev }, { alerts: list }));
	ws.on('message', (m) => {
		const [h, b] = read(m);
		if (h.t === 'hello') {
			ws.send(frame({ t: 'welcome' }, { host: { id: 'h', name: 'box', version: '0' }, caps: ['subs', 'term', 'alerts'], snapshot: { lines: [], calls: [] }, limits: {} }));
			sub = b.subs?.find((s) => s.what.kind === 'alerts')?.sub;
			alerts([]);
			setTimeout(() => alerts([asks, done]), 1500);
		} else if (h.t === 'ping') ws.send(frame({ t: 'pong' }));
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
