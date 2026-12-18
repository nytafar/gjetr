// The standalone Bun executable's entry (scripts/build-bun-exe.sh): the host with its files inside.
// The pack (scripts/pack-assets.mjs) is embedded as a file and unpacked before the CLI is imported, since
// some modules read their files when they load. No plugin build here: the bundle already holds dist/.
import { readFileSync } from 'node:fs';
// @ts-ignore: Bun embeds the file and gives its path inside the executable.
import packPath from '../../../build/assets.pack' with { type: 'file' };
import { useAssetPack } from '../src/assets.ts';
import { cacheDir } from '../src/platform.ts';

// The CoS's hc guard runs on each of its hc calls: answer it before unpacking and loading the host.
if (process.argv[2] === '__hc-guard') {
	const { hcGuardMain } = await import('../src/session/hcGuard.ts');
	process.exit(hcGuardMain(process.argv.slice(3)));
}
useAssetPack(readFileSync(packPath as string), cacheDir());
const { main } = await import('../src/cli.ts');
process.exitCode = await main(process.argv.slice(2));
