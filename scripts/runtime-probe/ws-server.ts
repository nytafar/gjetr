// What the host's WebSocket transport does in this runtime (Node or Bun), for ws-client.mjs to check.
// Serves packages/transport's wsHostTransport on two loopback addresses on one port, with token `probe`.
//
//   bun scripts/runtime-probe/ws-server.ts <port>     (or node)
// Prints `ready <port> <runtime> <ws impl>` once both listen.
import { createRequire } from 'node:module';
import { wsHostTransport } from '@gjetr-live/transport/ws-host';

const port = Number(process.argv[2] ?? 7551);
const t = wsHostTransport({
	hosts: ['127.0.0.1', '127.0.0.2'],
	port,
	pingMs: 200,
	deadMs: 1000,
	authorize: (token) => (token === 'probe' ? { id: 'd-probe', name: 'probe', kind: 'phone' } : null),
	log: (l, m) => console.error(`[${l}] ${m}`),
});
await t.listen((link) => {
	link.on({
		control(header, body) {
			if (header.t === 'probe.echo') link.send({ t: 'probe.echo' }, body);
			else if (header.t === 'probe.close') link.close(4030, 'replaced');
		},
		term(frame) {
			link.sendTerm(frame);
		},
		ended() {},
	});
	link.send({ t: 'probe.ready' }, { device: link.device.name });
});
const req = createRequire(import.meta.url);
const wsImpl = (() => {
	try {
		return req.resolve('ws');
	} catch {
		return 'unresolved';
	}
})();
const runtime = (process.versions as Record<string, string>).bun ? `bun-${(process.versions as Record<string, string>).bun}` : `node-${process.versions.node}`;
console.log(`ready ${port} ${runtime} ${wsImpl}`);
process.on('SIGTERM', () => void t.close().then(() => process.exit(0)));
