// Tables (markdown) from a bench.ts run: node bench/host-runtime/summarize.ts <out dir> [> summary.md]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stats } from './lib.ts';

const dir = process.argv[2]!;
const rows = readFileSync(join(dir, 'raw.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'));
const modes: string[] = meta.config.modes.map((m: { name: string }) => m.name);
const f = (x: number, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : '–');
const mb = (kb: number) => f(kb / 1024, 1);
const table = (head: string[], body: string[][]) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...body.map((r) => `| ${r.join(' | ')} |`)].join('\n');
const out: string[] = [];
const p = (s = '') => out.push(s);

const errs = rows.filter((r) => r.error);
p(`Run ${meta.started}, client Node ${meta.node}, ${meta.cpu} (${meta.cpus} threads), ${f(meta.memGb, 0)} GB. Records ${rows.length}, errors ${errs.length}.`);
for (const e of errs) p(`- error ${e.phase} ${e.mode} round ${e.round}: ${String(e.error).slice(0, 200)}`);
// Load average: `loadavg` (later runs), or `load` when it is the array (earlier runs; a load record's `load` is its window).
const loads = rows.map((r) => (r.loadavg ?? (Array.isArray(r.load) ? r.load : null))?.[0]).filter((x: unknown) => typeof x === 'number');
p(`Load average (1 min) during the run: min ${f(Math.min(...loads), 2)}, median ${f(stats(loads).p50, 2)}, max ${f(Math.max(...loads), 2)}.`);
p();
p('Sizes on disk: ' + modes.map((m) => `${m} ${meta.sizes[m] ? f(meta.sizes[m] / 1e6, 1) + ' MB' : '(runtime + source tree)'}`).join(', ') + '.');
p();

const st = rows.filter((r) => r.phase === 'startup' && !r.error);
if (st.length) {
	for (const fresh of [false, true]) {
		const sel = (m: string) => st.filter((r) => r.mode === m && r.freshCache === fresh);
		if (!modes.some((m) => sel(m).length)) continue;
		p(`### Start, ${fresh ? 'fresh cache (executables unpack, Bun from source compiles)' : 'warm cache'}`);
		p();
		p(table(['mode', 'n', 'ready p50', 'ready p90', 'ready max', 'endpoint line p50', 'CPU to ready p50', 'RSS at ready MB', 'anon at ready MB', 'PSS at ready MB*', 'workspace snap ms', 'stop ms p50'], modes.filter((m) => sel(m).length).map((m) => {
			const s = sel(m);
			const ready = stats(s.map((r) => r.readyMs));
			return [m, String(s.length), f(ready.p50, 0), f(ready.p90, 0), f(ready.max, 0), f(stats(s.map((r) => r.endpointMs)).p50, 0), f(stats(s.map((r) => r.cpuReadyMs)).p50, 0), mb(stats(s.map((r) => r.memReady.rssKb)).p50), s[0].memReady.anonKb !== undefined ? mb(stats(s.map((r) => r.memReady.anonKb)).p50) : '–', mb(stats(s.map((r) => r.memReady.pssKb)).p50), f(stats(s.map((r) => r.workspaceMs)).p50, 1), f(stats(s.map((r) => r.stop.stopMs)).p50, 0)];
		})));
		p();
	}
	p('### Session open and terminal attach after a start (all fixture sessions pooled, ms)');
	p();
	p(table(['mode', 'cold n', 'cold p50', 'cold p90', 'cold max', 'warm n', 'warm p50', 'warm p90', 'warm p99', 'warm max', 'attach p50', 'attach max'], modes.map((m) => {
		const s = st.filter((r) => r.mode === m);
		const cold = stats(s.flatMap((r) => Object.values(r.cold) as number[]));
		const warm = stats(s.flatMap((r) => Object.values(r.warm) as number[]));
		const att = stats(s.map((r) => r.attachMs));
		return [m, String(cold.n), f(cold.p50), f(cold.p90), f(cold.max), String(warm.n), f(warm.p50, 2), f(warm.p90, 2), f(warm.p99, 2), f(warm.max, 2), f(att.p50, 1), f(att.max, 1)];
	})));
	p();
}

const sd = rows.filter((r) => r.phase === 'steady' && !r.error);
if (sd.length) {
	p('### Idle (20 s, no client, after 5 s settle)');
	p();
	p(table(['mode', 'rounds', 'RSS MB', 'anon MB', 'USS MB*', 'PSS MB*', 'threads', 'CPU %'], modes.map((m) => {
		const s = sd.filter((r) => r.mode === m);
		const opt = (k: string) => (s[0]?.idle[k] ? mb(stats(s.map((r) => r.idle[k].p50)).p50) : '–');
		return [m, String(s.length), mb(stats(s.map((r) => r.idle.rssKb.p50)).p50), opt('anonKb'), opt('ussKb'), mb(stats(s.map((r) => r.idle.pssKb.p50)).p50), String(s.map((r) => r.idle.threads).join('/')), f(stats(s.map((r) => r.idle.cpuPct)).p50, 2)];
	})));
	p();
	p('### One client, sequential requests (ms; rounds pooled)');
	p();
	const ops = Object.keys(sd[0].lat);
	p(table(['op', ...modes.flatMap((m) => [`${m} p50`, 'p99', 'p99.9', 'max'])], ops.map((op) => [op + ` (n ${sd.filter((r) => r.mode === modes[0]).reduce((n, r) => n + r.lat[op].length, 0)})`, ...modes.flatMap((m) => {
		const s = stats(sd.filter((r) => r.mode === m).flatMap((r) => r.lat[op]));
		return [f(s.p50, 3), f(s.p99, 3), f(s.p999, 3), f(s.max, 2)];
	})])));
	p();
}

const ld = rows.filter((r) => r.phase === 'load' && !r.error);
if (ld.length) {
	p(`### Load (${ld[0].clients} clients in 2 processes, closed loop, ${ld[0].secs} s; each holds 2 sessions and one terminal stream)`);
	p();
	p(table(['mode', 'rounds', 'ops/s mean (per round; * host CPU < 90 %)', 'uncontended mean', 'errors', 'CPU %', 'RSS mean MB', 'RSS max MB', 'RSS drift MB/min', 'anon max MB', 'threads', 'RSS 15 s after MB', 'anon 15 s after MB'], modes.map((m) => {
		const s = ld.filter((r) => r.mode === m);
		// Few rounds: the mean, and each round's throughput as it was.
		const med = (g: (r: (typeof s)[0]) => number) => stats(s.map(g)).mean;
		// A closed loop keeps the host's one JS thread busy (95–98 % CPU) unless something else takes its core: a round
		// under 90 % was contended (marked *), and the uncontended mean leaves it out.
		const ok = s.filter((r) => r.load.cpuPct >= 90);
		const per = s.map((r) => f(r.opsPerSec, 0) + (r.load.cpuPct < 90 ? '*' : '')).join(' / ');
		return [m, String(s.length), `${f(med((r) => r.opsPerSec), 0)} (${per})`, ok.length ? `${f(stats(ok.map((r) => r.opsPerSec)).mean, 0)} (n ${ok.length})` : '–', String(s.reduce((n, r) => n + r.errors, 0)), f(med((r) => r.load.cpuPct), 0), mb(med((r) => r.load.rssKb.mean)), mb(med((r) => r.load.rssKb.max)), f(med((r) => r.load.rssSlopeKbPerMin ?? NaN) / 1024, 1), s[0]?.load.anonKb ? mb(med((r) => r.load.anonKb.max)) : '–', String(s.map((r) => r.load.threads).join('/')), mb(med((r) => r.after.rssKb.p50)), s[0]?.after.anonKb ? mb(med((r) => r.after.anonKb.p50)) : '–'];
	})));
	p();
	const ops = Object.keys(ld[0].lat);
	p('Latency under load from a uniform sample of at most 20,000 answers per op and process; n is every answer, max is exact.');
	p();
	p(table(['op under load', ...modes.flatMap((m) => [`${m} n`, 'p50', 'p99', 'p99.9', 'max'])], ops.map((op) => [op, ...modes.flatMap((m) => {
		const rs = ld.filter((r) => r.mode === m);
		const s = stats(rs.flatMap((r) => r.lat[op] ?? []));
		return [String(rs.reduce((n, r) => n + (r.count?.[op] ?? 0), 0)), f(s.p50, 2), f(s.p99, 2), f(s.p999, 2), f(Math.max(...rs.map((r) => r.max?.[op] ?? NaN)), 1)];
	})])));
	p();
}
p('*PSS and USS depend on what else maps the same files: a binary\'s pages are shared with every other process running it (the production node, the client, other test hosts), so they move with the machine. RSS (every page touched) and anon (heaps, stacks) do not.');
console.log(out.join('\n'));
