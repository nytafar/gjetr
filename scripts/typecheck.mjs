// Typechecks every package with its own tsconfig (core packages compile without Node/DOM types).
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const tsc = join(root, 'node_modules/.bin/tsc');
let failed = false;
for (const group of ['packages', 'apps']) {
	const base = join(root, group);
	if (!existsSync(base)) continue;
	for (const name of readdirSync(base)) {
		for (const cfg of ['tsconfig.json', 'tsconfig.test.json', 'tsconfig.browser.json']) {
			const p = join(base, name, cfg);
			if (!existsSync(p)) continue;
			try {
				execFileSync(tsc, ['-p', p], { stdio: 'inherit' });
				console.log(`ok  ${group}/${name}/${cfg}`);
			} catch {
				failed = true;
				console.error(`FAIL ${group}/${name}/${cfg}`);
			}
		}
	}
}
process.exit(failed ? 1 : 0);
