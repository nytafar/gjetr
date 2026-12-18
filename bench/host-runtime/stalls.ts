// Finds stalls: one client sends term.pending back to back for --secs and prints every answer slower than
// --over ms with its time since the host started. node bench/host-runtime/stalls.ts --config c.json --mode node-src
import { parseArgs } from 'node:util';
import { loadConfig, sandbox, startHost, stopHost, waitReady } from './lib.ts';
const { values: a } = parseArgs({ options: { config: { type: 'string' }, mode: { type: 'string' }, secs: { type: 'string', default: '45' }, over: { type: 'string', default: '20' } } });
const cfg = loadConfig(a.config!);
const m = cfg.modes.find((x) => x.name === a.mode)!;
const sb = sandbox(cfg, m);
const h = startHost(cfg, m, sb);
const { link } = await waitReady(h, sb.endpoint);
const end = performance.now() + Number(a.secs) * 1000;
let n = 0;
const slow: string[] = [];
while (performance.now() < end) {
	const t = performance.now();
	await link.request({ t: 'term.pending' } as never);
	const ms = performance.now() - t;
	n++;
	if (ms > Number(a.over)) slow.push(`${((t - h.t0) / 1000).toFixed(2)}s:${ms.toFixed(0)}ms`);
}
link.close();
await stopHost(h);
console.log(JSON.stringify({ mode: m.name, requests: n, slow }));
