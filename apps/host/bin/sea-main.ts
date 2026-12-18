// The Node single executable's entry (scripts/build-node-sea.mjs): the host's files come from the pack the
// executable carries (assets.ts), unpacked before the CLI is imported, since some modules read them as they load.
// No plugin build here: the executable carries the plugin's packages bundled.
import { getRawAsset } from 'node:sea';
import { useAssetPack } from '../src/assets.ts';
import { cacheDir } from '../src/platform.ts';

useAssetPack(new Uint8Array(getRawAsset('assets.pack')), cacheDir());
const { main } = await import('../src/cli.ts');
process.exitCode = await main(process.argv.slice(2));
