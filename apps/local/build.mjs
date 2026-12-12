// Bundles main (Node/CJS) and renderer (Electron renderer with Node integration) into dist/.
import { build } from 'esbuild';

const here = new URL('.', import.meta.url).pathname;
const common = { bundle: true, sourcemap: 'inline', logLevel: 'warning', absWorkingDir: here, conditions: ['node'] };
await build({ ...common, entryPoints: ['src/main.ts'], outfile: 'dist/main.cjs', platform: 'node', format: 'cjs', external: ['electron'] });
await build({ ...common, entryPoints: ['src/renderer.ts'], outfile: 'dist/renderer.js', platform: 'node', format: 'iife', external: ['electron'] });
