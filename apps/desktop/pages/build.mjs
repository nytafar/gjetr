// The pages of the Linux app, into apps/desktop/dist: apps/ui as the other apps bundle it, the theme tables the
// shell draws by, and the derivation for Omarchy's own palette.
//   node apps/desktop/pages/build.mjs [out]
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../../..');
const out = resolve(process.argv[2] ?? join(root, 'apps/desktop/dist'));
const node = (...args) => execFileSync(process.execPath, args, { cwd: root, stdio: 'inherit' });

node('apps/ui/build.mjs', '--app', '--out', out);
node('ios/scripts/gen-themes.mjs', join(out, 'themes.json'));
await build({ entryPoints: [join(import.meta.dirname, 'theme.ts')], outfile: join(out, 'theme.js'), bundle: true, format: 'iife', target: 'es2022', minify: true, logLevel: 'warning' });
