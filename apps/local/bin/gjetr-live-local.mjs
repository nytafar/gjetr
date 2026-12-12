#!/usr/bin/env node
// Starts the local-mode app. --sim runs it headless with Chromium's fake audio devices.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const here = new URL('..', import.meta.url).pathname;
const require = createRequire(import.meta.url);
const electron = process.env.GJETR_LIVE_ELECTRON ?? require('electron');
if (!existsSync(`${here}dist/main.cjs`)) {
	console.error('apps/local is not built: run `npm run build -w @gjetr-live/local`');
	process.exit(2);
}
const args = process.argv.slice(2);
const headless = args.includes('--sim') && !args.includes('--show') ? ['--ozone-platform=headless', '--disable-gpu'] : [];
const child = spawn(electron, [...headless, here, ...args], { stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 1));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
