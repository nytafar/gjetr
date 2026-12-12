// Turns a rig/live-test recording (frames.jsonl) into a fixture: keeps thread/turn/item/realtime
// frames and their responses, drops account, MCP, hooks and remote-control frames, and replaces
// IP addresses inside SDP with 127.0.0.1. Usage: node scripts/sanitize-frames.mjs <in> <out>
import { readFileSync, writeFileSync } from 'node:fs';

const [input, output] = process.argv.slice(2);
const KEEP = /^(thread\/|turn\/|item\/|initialize$|initialized$)/;
const lines = readFileSync(input, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const keptIds = new Set();
const out = [];
for (const f of lines) {
	if (f.dir === 'note' || f.dir === 'in-raw' || typeof f.msg !== 'object') continue;
	const m = f.msg;
	if (m.method) {
		if (!KEEP.test(m.method)) continue;
		if (m.id !== undefined) keptIds.add(`${f.dir === 'out' ? 'c' : 's'}:${m.id}`);
	} else if (m.id !== undefined) {
		const key = `${f.dir === 'in' ? 'c' : 's'}:${m.id}`;
		if (!keptIds.has(key)) continue;
	}
	let text = JSON.stringify({ t: f.t, dir: f.dir, msg: m });
	text = text.replace(/(c=IN IP4 |a=candidate:[^\\]*? (?:udp|tcp|UDP|TCP) \d+ |raddr )(\d{1,3}(?:\.\d{1,3}){3})/g, '$1127.0.0.1');
	text = text.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, 'user@example.invalid');
	out.push(text);
}
writeFileSync(output, out.join('\n') + '\n');
console.log(`${out.length} of ${lines.length} frames -> ${output}`);
