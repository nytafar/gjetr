// Real composition: one `codex app-server` child (B10), GPT-Live through it, and the CoS thread.
// The child is restarted when it dies; calls fail with provider-unavailable in between.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { combineTargets, VoiceOpenError, type Features, type Targets, type VoiceProvider } from '@gjetr-live/engine';
import { spawnHc } from '@gjetr-live/hc/node';
import { codexRealtimeProvider, connectAppServer, cosTargets, type AppServer } from '@gjetr-live/codex';
import { stdioChannel } from '@gjetr-live/codex/appserver/node';
import { hcSessionTargets, lineIdOf } from '@gjetr-live/targets-hc';
import { realHcCli } from '@gjetr-live/targets-hc/node';
import { execFileSync } from 'node:child_process';
import { systemClock } from './clock.ts';
import { loadPrompt, type HostConfig } from './config.ts';
import { herdrFeatures } from './herdr/front.ts';
import { startHerdr, type HerdrHub } from './herdr/hub.ts';
import { hostName, stateDir } from './platform.ts';

type Log = (level: 'info' | 'warn' | 'error', msg: string) => void;

export interface Composition {
	voice: VoiceProvider;
	targets: Targets;
	/** The herdr client (design 04), when hc is installed. */
	features?: Features;
	close(): Promise<void>;
	/** Current app-server, for status and CLI commands. */
	appServer(): AppServer | null;
}

export async function realComposition(cfg: HostConfig, log: Log = (l, m) => console.error(`[${l}] ${m}`)): Promise<Composition> {
	const state = stateDir();
	const scratch = join(state, 'voice-scratch');
	const cosCwd = cfg.cos.cwd ?? join(state, 'cos');
	mkdirSync(scratch, { recursive: true });
	mkdirSync(cosCwd, { recursive: true });
	const cosFile = join(state, 'cos.json');

	let current: AppServer | null = null;
	let stopped = false;
	let restartMs = 1000;
	const debug = !!process.env.GJETR_LIVE_DEBUG;

	async function start(): Promise<void> {
		const as = await connectAppServer(
			() => stdioChannel([cfg.codex.bin, ...cfg.codex.args], { cwd: scratch, ...(debug ? { stderr: (l) => log('info', `[codex] ${l}`) } : {}) }),
			{ client: { name: 'gjetr_live', title: 'gjetr-live', version: '0.1.0' }, clock: systemClock },
		);
		current = as;
		restartMs = 1000;
		as.onEnd((end) => {
			if (current === as) current = null;
			if (stopped) return;
			log('warn', `codex app-server ended (${end.reason}); restarting in ${restartMs} ms`);
			setTimeout(() => void start().catch((e: unknown) => log('error', `codex restart failed: ${String(e)}`)), restartMs);
			restartMs = Math.min(restartMs * 2, 30_000);
		});
		const acc = await as.request<{ account: { type?: string } | null }>('account/read', {}, { timeoutMs: 10_000 }).catch(() => null);
		if (acc?.account?.type !== 'chatgpt') log('warn', 'Codex is not logged in with ChatGPT; GPT-Live needs `codex login`');
	}
	await start();

	const voice = codexRealtimeProvider({
		appServer: () => {
			if (!current) throw new VoiceOpenError('provider-unavailable', 'Codex app-server is not running');
			return current;
		},
		scratchDir: scratch,
		clock: systemClock,
		log,
		trace: debug,
	});
	const cos = cosTargets({
		appServer: () => current,
		instructions: loadPrompt('cos.md'),
		cwd: cosCwd,
		approvalPolicy: cfg.cos.approvalPolicy,
		sandbox: cfg.cos.sandbox,
		...(cfg.cos.model ? { model: cfg.cos.model } : {}),
		threadStore: {
			load: () => (existsSync(cosFile) ? ((JSON.parse(readFileSync(cosFile, 'utf8')) as { threadId?: string }).threadId || null) : null),
			save: (id) => writeFileSync(cosFile, JSON.stringify({ threadId: id }) + '\n', { mode: 0o600 }),
		},
		log,
	});
	// herdr, when hc is installed: one `hc connect` for the terminals' state (lines `hc:<terminal>`,
	// the workspace, terminal streams, seen and pinned).
	let targets: Targets = cos;
	let hub: HerdrHub | null = null;
	let features: (Features & { close(): void }) | null = null;
	if (cfg.sessions.hc && hasHc()) {
		hub = startHerdr({ spawn: spawnHc, clock: systemClock, log });
		targets = combineTargets(cos, hcSessionTargets({ hc: realHcCli(), state: hub.state, clock: systemClock, machine: hostName(), log }));
		features = herdrFeatures({ hub, clock: systemClock, hostName: hostName(), lineIdOf, log });
	}
	return {
		voice,
		targets,
		...(features ? { features } : {}),
		appServer: () => current,
		async close() {
			stopped = true;
			current?.close();
			features?.close();
			hub?.close();
		},
	};
}

function hasHc(): boolean {
	try {
		execFileSync('hc', ['--version'], { stdio: 'ignore', timeout: 5000 });
		return true;
	} catch {
		return false;
	}
}
