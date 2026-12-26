// One version for the whole of Gjetr: the iPad, iPhone and Mac app names it in ios/project.yml, by hand, and
// said 0.1.0 for as long as nobody looked. It is the host's. The Linux app names it in its Cargo.toml.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { VERSION } from '../apps/host/src/version.ts';

it('the iPad, iPhone and Mac app has the host’s version', () => {
	const project = readFileSync(new URL('../ios/project.yml', import.meta.url), 'utf8');
	expect(/^ +MARKETING_VERSION: "([^"]+)"$/m.exec(project)?.[1]).toBe(VERSION);
});

it('the Linux app has the host’s version', () => {
	const cargo = readFileSync(new URL('../apps/desktop/Cargo.toml', import.meta.url), 'utf8');
	expect(/^version = "([^"]+)"$/m.exec(cargo)?.[1]).toBe(VERSION);
});
