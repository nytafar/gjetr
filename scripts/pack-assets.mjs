// The files a standalone host reads at run time (apps/host/src/assets.ts), as one pack for the executable.
// Same layout as the repo, so assetPath('prompts/voice.md') finds the same file either way.
//
//   node scripts/pack-assets.mjs [out]      default: build/assets.pack
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const ASSETS = [
	'prompts',
	'harness/cos',
	'apps/host/src/session/claude-session-hook.sh',
	'apps/host/src/session/claude-statusline.sh',
	// The fake host's (`serve --fake`): its recorded terminals, transcripts and Codex App Server.
	'fixtures/terminal',
	'fixtures/conversation',
];

function walk(p) {
	const st = statSync(p);
	if (!st.isDirectory()) return [p];
	return readdirSync(p).sort().flatMap((n) => walk(join(p, n)));
}

export function buildPack() {
	const files = ASSETS.flatMap((a) => walk(join(root, a)));
	const entries = files.map((f) => ({ path: relative(root, f), size: statSync(f).size, mode: statSync(f).mode & 0o777 }));
	const header = Buffer.from(JSON.stringify(entries));
	const len = Buffer.alloc(4);
	len.writeUInt32LE(header.length);
	return Buffer.concat([len, header, ...files.map((f) => readFileSync(f))]);
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const out = process.argv[2] ?? join(root, 'build/assets.pack');
	const pack = buildPack();
	mkdirSync(dirname(out), { recursive: true });
	writeFileSync(out, pack);
	console.log(`${relative(process.cwd(), out)}: ${pack.length} bytes`);
}
