// The standalone Bun executable's entry (scripts/build-bun-exe.sh): the host with its files inside.
// The pack (scripts/pack-assets.mjs) is embedded as a file and unpacked before the CLI is imported, since
// some modules read their files when they load. No plugin build here: the bundle already holds dist/.
import { readFileSync } from 'node:fs';
// @ts-ignore: Bun embeds the file and gives its path inside the executable.
import packPath from '../../../build/assets.pack' with { type: 'file' };
import { useAssetPack } from '../src/assets.ts';
import { cacheDir } from '../src/platform.ts';

useAssetPack(readFileSync(packPath as string), cacheDir());
const { main } = await import('../src/cli.ts');
process.exitCode = await main(process.argv.slice(2));
