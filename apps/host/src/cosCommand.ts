// `gjetr-live cos init <folder> [--name NAME] [--language CODE] [--no-start]`.
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { connectAppServer } from '@gjetr-live/codex';
import { stdioChannel } from '@gjetr-live/codex/appserver/node';
import { hcClient } from '@gjetr-live/hc';
import { spawnHc } from '@gjetr-live/hc/node';
import { HerdrState } from '@gjetr-live/herdr';
import { systemClock } from './clock.ts';
import { loadConfig } from './config.ts';
import { trustFolder, trustLine, writeHarness } from './cosInit.ts';
import { stateDir } from './platform.ts';
import { unixSocketChannel } from './session/codexSocket.ts';
import { cosSession } from './session/cosSession.ts';
import { ManagedCodex, readBindings } from './session/managed.ts';

export const COS_STATE_FILE = 'cos-session.json';

export async function runCos(args: string[]): Promise<number> {
	const [sub, ...rest] = args;
	if (sub !== 'init') {
		console.error('usage: gjetr-live cos init <folder> [--name NAME] [--language CODE] [--no-start]');
		return 2;
	}
	const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { name: { type: 'string' }, language: { type: 'string' }, 'no-start': { type: 'boolean' } } });
	const folderArg = positionals[0];
	if (!folderArg) {
		console.error('cos init needs a folder');
		return 2;
	}
	const cfg = loadConfig();
	const stateFile = join(stateDir(), COS_STATE_FILE);
	const r = writeHarness({ folder: folderArg, ...(values.name ? { name: values.name } : {}), language: values.language ?? cfg.voice.language, cos: cfg.cos, stateFile });
	console.log(`Chief of Staff harness in ${r.folder}`);
	for (const f of r.written) console.log(`  wrote ${f}`);
	for (const f of r.kept) console.log(`  kept  ${f} (already there)`);

	// Trust, through Codex's own config write.
	let why: string | null;
	try {
		const as = await connectAppServer(() => stdioChannel([cfg.codex.bin, ...cfg.codex.args], { cwd: r.folder }), { client: { name: 'gjetr_live', title: 'gjetr-live', version: '0.1.0' }, clock: systemClock });
		why = await trustFolder(as, r.folder);
		as.close();
	} catch (e) {
		why = e instanceof Error ? e.message : String(e);
	}
	if (why) {
		console.log(`Could not trust the folder in Codex (${why}). Add this to Codex's config.toml:\n\n${trustLine(r.folder)}\n`);
	} else console.log('Trusted the folder in Codex.');

	if (values['no-start']) {
		console.log('Not started: the host starts it at the first call to the Chief of Staff.');
		return 0;
	}
	// Start it as a managed Codex in herdr, with keep on.
	const hc = hcClient({ spawn: spawnHc, clock: systemClock });
	const state = new HerdrState();
	try {
		await new Promise<void>((resolve, reject) => {
			const cancel = systemClock.after(15_000, () => reject(new Error('hc did not answer')));
			hc.subscribe({}, {
				snapshot(seq, terminals) {
					state.apply({ kind: 'snapshot', seq, terminals });
					cancel();
					resolve();
				},
				missed(seq, terminals) {
					state.apply({ kind: 'missed', seq, terminals });
				},
				event(ev) {
					if (ev.type !== 'doc') state.apply({ kind: 'event', event: ev });
				},
			});
		});
		const request = <T>(method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }) => hc.request<T>(method, params, opts);
		const connect = (sock: string) => connectAppServer(() => unixSocketChannel(sock), { client: { name: 'gjetr-live', title: 'Gjetr', version: '0.1.0' }, clock: systemClock, unhandled: 'leave' });
		const cos = cosSession({
			file: stateFile,
			managed: new ManagedCodex({ request, connect, newId: () => randomUUID(), now: () => Date.now() }),
			bindings: () => readBindings(state.terminals()),
			connect,
			clock: systemClock,
			log: (l, m) => console.log(`${l}: ${m}`),
		});
		const b = await cos.ensure();
		console.log(`Started: ${b.tui ?? b.server} (thread ${b.thread}). Call the Chief of Staff line in Gjetr.`);
		return 0;
	} catch (e) {
		console.error(`Could not start it in herdr: ${e instanceof Error ? e.message : String(e)}. The host starts it at the first call.`);
		return 1;
	} finally {
		hc.close();
	}
}
