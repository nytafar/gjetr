// Checks a running ws-server.ts from Node with the plain `ws` client: the subprotocol, two addresses on one
// port, bodies in parts past maxPayload, a single message past it, pings and pongs, a peer that never pongs,
// and close codes. Prints one line per check and exits 1 when one fails.
//
//   node scripts/runtime-probe/ws-client.mjs <port>
import WebSocket from 'ws';
import { CLOSE, decodeTransport, encodeControl, encodeJson, encodeTerm, Parts, SUBPROTOCOL_3 } from '@gjetr-live/protocol/v3';

const port = Number(process.argv[2] ?? 7551);
const results = [];
const check = (name, ok, detail = '') => {
	results.push(ok);
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);
};

function open(host, protocols, opts = {}) {
	return new Promise((resolve) => {
		const ws = new WebSocket(`ws://${host}:${port}/v1`, protocols, opts);
		const got = [];
		const parts = new Parts(16 * 1024 * 1024);
		let pings = 0;
		ws.on('ping', () => pings++);
		ws.on('message', (d) => {
			const m = decodeTransport(new Uint8Array(d));
			if (m.kind !== 'control') return got.push(m);
			const whole = parts.add(m);
			if (whole) got.push(whole);
		});
		const closed = new Promise((r) => ws.on('close', (code, reason) => r({ code, reason: reason.toString() })));
		ws.on('open', () => resolve({ ws, got, closed, pings: () => pings, error: null }));
		ws.on('error', (e) => resolve({ ws, got, closed, pings: () => pings, error: e.message }));
	});
}
const hello = (ws) => { for (const p of encodeJson({ t: 'hello' }, { token: 'probe', device: { kind: 'phone', name: 'probe' }, app: { name: 'probe', version: '0' }, caps: ['subs'] })) ws.send(p); };
const waitFor = async (got, pred, ms = 3000, from = 0) => { const end = Date.now() + ms; while (Date.now() < end) { const m = got.slice(from).find(pred); if (m) return m; await new Promise((r) => setTimeout(r, 10)); } return null; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

for (const host of ['127.0.0.1', '127.0.0.2']) {
	const c = await open(host, [SUBPROTOCOL_3]);
	check(`${host}: subprotocol chosen`, c.ws.protocol === SUBPROTOCOL_3, c.error ?? c.ws.protocol);
	hello(c.ws);
	check(`${host}: hello accepted`, !!(await waitFor(c.got, (m) => m.header?.t === 'probe.ready')));
	c.ws.close(1000);
	await c.closed;
}

{
	const c = await open('127.0.0.1', []);
	const r = await Promise.race([c.closed, sleep(3000).then(() => null)]);
	check('no subprotocol: closed with 4400', r?.code === CLOSE.protocolError, JSON.stringify(r));
}
{
	const c = await open('127.0.0.1', ['other.1']);
	check('only another subprotocol: refused in the handshake', !!c.error, c.error ?? `protocol=${c.ws.protocol}`);
}
{
	const c = await open('127.0.0.1', [SUBPROTOCOL_3]);
	for (const p of encodeJson({ t: 'hello' }, { token: 'nope', device: { kind: 'phone', name: 'x' }, app: { name: 'x', version: '0' }, caps: [] })) c.ws.send(p);
	const r = await Promise.race([c.closed, sleep(3000).then(() => null)]);
	check('unknown token: closed with 4001', r?.code === CLOSE.notPaired, JSON.stringify(r));
}
{
	const c = await open('127.0.0.1', [SUBPROTOCOL_3]);
	hello(c.ws);
	await waitFor(c.got, (m) => m.header?.t === 'probe.ready');
	for (const size of [200 * 1024, 700 * 1024]) {
		const body = new Uint8Array(size).map((_, i) => (i * 31) & 0xff);
		// The client sends whole messages under maxPayload; the server answers in parts.
		const n = c.got.length;
		for (const p of (await import('@gjetr-live/protocol/v3')).encodeControlParts({ t: 'probe.echo' }, body)) c.ws.send(p);
		const back = await waitFor(c.got, (m) => m.header?.t === 'probe.echo', 5000, n);
		check(`echo ${size / 1024} KB in parts`, !!back && back.body.length === size && back.body.every((v, i) => v === body[i]), back ? `${back.body.length} bytes` : 'none');
	}
	await sleep(800);
	check('server pings, client pongs, link kept past deadMs', c.pings() > 0 && c.ws.readyState === WebSocket.OPEN, `${c.pings()} pings`);
	const term = encodeTerm(7, 2, new Uint8Array([104, 105]));
	const n = c.got.length;
	c.ws.send(term);
	const tf = await waitFor(c.got, (m) => m.kind === 'term', 3000, n);
	check('terminal frame round trip', !!tf && tf.streamId === 7, tf ? `stream ${tf.streamId}` : 'none');
	c.ws.send(encodeControl({ t: 'probe.close' }));
	const r = await Promise.race([c.closed, sleep(3000).then(() => null)]);
	check('server close code 4030 with reason', r?.code === 4030 && r.reason === 'replaced', JSON.stringify(r));
}
{
	const c = await open('127.0.0.1', [SUBPROTOCOL_3], { maxPayload: 64 * 1024 * 1024 });
	hello(c.ws);
	await waitFor(c.got, (m) => m.header?.t === 'probe.ready');
	// Raw bytes: the size check comes before any decoding.
	c.ws.send(new Uint8Array(300 * 1024));
	const r = await Promise.race([c.closed, sleep(3000).then(() => null)]);
	check('one message past maxPayload (300 KB): closed with 1009', r?.code === 1009, JSON.stringify(r));
}
{
	const c = await open('127.0.0.1', [SUBPROTOCOL_3], { autoPong: false });
	hello(c.ws);
	await waitFor(c.got, (m) => m.header?.t === 'probe.ready');
	const r = await Promise.race([c.closed, sleep(4000).then(() => null)]);
	check('a peer that never pongs is dropped (1006)', r?.code === 1006, JSON.stringify(r));
}
process.exit(results.every(Boolean) ? 0 : 1);
