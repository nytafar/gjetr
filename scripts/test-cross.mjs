// Cross-language test (level 4): Kotlin :core over a real WebSocket against `gjetr-live serve --fake`.
// Pairs a throwaway device in a temp state dir, starts the fake host on 127.0.0.1, runs
// `./gradlew :core:crossTest` in android/ with GJETR_LIVE_ENDPOINT set.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
if (!existsSync(join(root, 'android/gradlew'))) {
	console.log('test:cross: android/ not built yet; skipping');
	process.exit(0);
}
const port = await new Promise((r) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const state = mkdtempSync(join(tmpdir(), 'gjetr-live-cross-'));
const env = { ...process.env, GJETR_LIVE_STATE_DIR: state, GJETR_LIVE_RUNTIME_DIR: join(state, 'run'), GJETR_LIVE_CONFIG_DIR: join(state, 'config') };
const cli = join(root, 'apps/host/bin/gjetr-live.mjs');
const paired = JSON.parse(execFileSync('node', [cli, 'pair', '--name', 'cross', '--kind', 'phone', '--host', '127.0.0.1', '--json'], { env, encoding: 'utf8' }));
const endpoint = paired.endpoint.replace(':7421/', `:${port}/`);
const host = spawn('node', [cli, 'serve', '--fake', '--host', '127.0.0.1', '--port', String(port)], { env, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((resolve, reject) => {
	host.stdout.on('data', (d) => d.toString().includes('endpoint ') && resolve());
	host.once('exit', (c) => reject(new Error(`host exited ${c}`)));
});
let code = 1;
try {
	execFileSync('mise', ['exec', '--', './gradlew', ':core:crossTest', '--console=plain'], {
		cwd: join(root, 'android'), stdio: 'inherit', env: { ...process.env, GJETR_LIVE_ENDPOINT: endpoint },
	});
	code = 0;
} catch {
	code = 1;
} finally {
	host.kill('SIGTERM');
}
process.exit(code);
