// Cuts each font the settings offer down to what the app draws (SUBSET_TEXT, SUBSET_TERMINAL in src/fonts.ts)
// and writes it to packages/theme/fonts. The originals are not in the repo: put them in a folder under the
// names the table uses (each face's `from` says where it came from) and run
//   node packages/theme/scripts/subset-fonts.ts <folder of originals>
// Every original is checked against its pinned sha256 first. Prints each file's new sha256 for the table.
// Needs `uvx` (the subsetter is fonttools' pyftsubset, at the version SUBSET_TOOL pins).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { FONTS, SUBSET_TERMINAL, SUBSET_TEXT, SUBSET_TOOL } from '../src/fonts.ts';

const from = process.argv[2];
if (!from) {
	console.error('usage: subset-fonts.ts <folder of originals>');
	process.exit(1);
}
const out = new URL('../fonts/', import.meta.url).pathname;
const sha = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');
let bad = false;
for (const f of FONTS) {
	for (const face of f.faces) {
		if (!face.original) continue;
		const src = join(from, face.file);
		if (sha(src) !== face.original) {
			console.error(`${face.file}: the original's sha256 is ${sha(src)}, the table pins ${face.original}`);
			bad = true;
			continue;
		}
		const mono = f.role === 'mono';
		execFileSync('uvx', [
			'--from', SUBSET_TOOL, 'pyftsubset', src,
			`--unicodes=${mono ? `${SUBSET_TEXT},${SUBSET_TERMINAL}` : SUBSET_TEXT}`,
			...(mono ? [] : ['--layout-features=*']),
			'--no-hinting', '--notdef-outline', '--name-IDs=*',
			`--output-file=${join(out, face.file)}`,
		], { stdio: ['ignore', 'ignore', 'inherit'] });
		console.log(`${face.file}  ${statSync(src).size} → ${statSync(join(out, face.file)).size}  ${sha(join(out, face.file))}`);
	}
}
process.exit(bad ? 1 : 0);
