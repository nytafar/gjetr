// Records a real attach stream into fixtures/terminal/<name>.{bin,json} (design 04, 8).
// Starts a throwaway agent terminal in an empty temp folder (so nothing private is on screen),
// attaches as the active viewer at phone size, types a scripted prompt, records what hc sends for
// `--seconds`, then kills and removes the terminal.
//
//   node scripts/record-attach.ts claude-code --seconds 60
//   node scripts/record-attach.ts codex --seconds 60
//
// .bin: hc frames as received on the attach channel, `[channel u32 LE][kind u8][len u32 LE][payload]`
// (channel rewritten to 1). .json: the attach parameters, per-frame times and the keys typed.
// Strings in `--redact a=b` (same length) are replaced in DATA, for names a screen may show.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeHcFrame, HcFrameKind, hcClient } from '@gjetr-live/hc';
import { spawnHc } from '@gjetr-live/hc/node';

const args = process.argv.slice(2);
const agent = args[0];
const opt = (name: string, d: string) => {
	const i = args.indexOf(`--${name}`);
	return i >= 0 ? args[i + 1]! : d;
};
const seconds = Number(opt('seconds', '60'));
const cols = Number(opt('cols', '52'));
const rows = Number(opt('rows', '30'));
const name = opt('name', agent ?? '');
const redact = args.flatMap((a, i) => (args[i - 1] === '--redact' ? [a.split('=') as [string, string]] : []));
for (const [a, b] of redact) if (a.length !== b.length) throw new Error(`--redact ${a}=${b}: not the same length`);

const scripts: Record<string, { argv: string[]; keys: Array<[number, string]> }> = {
	// Trust the folder, then one short question.
	'claude-code': { argv: ['claude'], keys: [[6000, '\r'], [12000, 'Without tools: write eight short lines about herding sheep, one per line.'], [13500, '\r']] },
	codex: { argv: ['codex'], keys: [[6000, '\r'], [12000, 'Without tools: write eight short lines about herding sheep, one per line.'], [13500, '\r']] },
};
const script = agent ? scripts[agent] : undefined;
if (!script) throw new Error(`usage: record-attach.ts ${Object.keys(scripts).join('|')} [--seconds N] [--cols C --rows R] [--redact a=b]`);

const cwd = mkdtempSync(join(tmpdir(), 'gjetr-rec-'));
const run = JSON.parse(execFileSync('hc', ['run', '--json', '--bg', '--no-parent', '--no-notify', '--name', `gjetr-rec-${Date.now() % 100000}`, '--cwd', cwd, ...script.argv], { encoding: 'utf8' })) as { address?: string; terminal?: { address?: string } };
const address = run.address ?? run.terminal?.address;
if (!address) throw new Error(`hc run said ${JSON.stringify(run)}`);
console.error(`recording ${address} (${script.argv.join(' ')}) in ${cwd} at ${cols}x${rows} for ${seconds} s`);

const clock = { now: () => Date.now(), after: (ms: number, fn: () => void) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); } };
const hc = hcClient({ spawn: spawnHc, clock });
await new Promise<void>((r) => hc.onState((s) => s === 'open' && r()));
const stream = await hc.attach({ terminal: address, cols, rows, history: 2000 });
const t0 = Date.now();
const frames: Uint8Array[] = [];
const times: number[] = [];
let bytes = 0;
const enc = new TextEncoder();
const scrub = (b: Uint8Array) => {
	if (!redact.length) return b;
	let s = Buffer.from(b).toString('latin1');
	for (const [a, x] of redact) s = s.split(a).join(x);
	return new Uint8Array(Buffer.from(s, 'latin1'));
};
stream.listen({
	data(b) {
		frames.push(encodeHcFrame(1, HcFrameKind.Data, scrub(b)));
		times.push(Date.now() - t0);
		bytes += b.length;
		stream.credit(b.length);
	},
	resize(c, r) {
		const p = new Uint8Array(4);
		new DataView(p.buffer).setUint16(0, c, true);
		new DataView(p.buffer).setUint16(2, r, true);
		frames.push(encodeHcFrame(1, HcFrameKind.Resize, p));
		times.push(Date.now() - t0);
	},
	close(info) {
		console.error(`stream closed: ${JSON.stringify(info)}`);
	},
});
for (const [at, text] of script.keys) setTimeout(() => stream.send(HcFrameKind.Data, enc.encode(text)), at);
await new Promise((r) => setTimeout(r, seconds * 1000));
stream.close();
hc.close();
try {
	execFileSync('hc', ['kill', address], { stdio: 'ignore' });
	execFileSync('hc', ['rm', address], { stdio: 'ignore' });
} catch { /* already gone */ }

const out = join(import.meta.dirname, '../fixtures/terminal');
const total = frames.reduce((n, f) => n + f.length, 0);
const bin = new Uint8Array(total);
let at = 0;
for (const f of frames) {
	bin.set(f, at);
	at += f.length;
}
writeFileSync(join(out, `${name}.bin`), bin);
const hcVersion = execFileSync('hc', ['--version'], { encoding: 'utf8' }).trim();
writeFileSync(join(out, `${name}.json`), JSON.stringify({
	agent, argv: script.argv, cols, rows, history: 2000, observe: false, hc: hcVersion,
	recorded: new Date(t0).toISOString().slice(0, 10), frames: frames.length, dataBytes: bytes,
	keys: script.keys.map(([atMs, text]) => ({ atMs, text })), timesMs: times,
}) + '\n');
console.error(`${frames.length} frames, ${bytes} bytes of DATA -> fixtures/terminal/${name}.bin`);
process.exit(0);
