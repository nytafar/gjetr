// Real composition: one `codex app-server` child (B10), GPT-Live through it, and the CoS thread.
// The child is restarted when it dies; calls fail with provider-unavailable in between.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { combineFeatures, combineTargets, promptVars, VoiceOpenError, type Features, type Targets, type VoiceProvider } from '@gjetr-live/engine';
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
import { randomUUID } from 'node:crypto';
import { unixSocketChannel } from './session/codexSocket.ts';
import { claudeHook } from './session/hook.ts';
import { ManagedCodex } from './session/managed.ts';
import { createSessionService } from './session/service.ts';
import { cosHcWrapper, fileSettings } from './session/settings.ts';
import { usageFeatures } from '@gjetr-live/usage';
import { hostUsage } from './usage/hostUsage.ts';

type Log = (level: 'info' | 'warn' | 'error', msg: string) => void;

export interface Composition {
	voice: VoiceProvider;
	targets: Targets;
	/** The herdr client (design 04) when hc is installed, and usage (design 10) always. */
	features: Features;
	/** parkAfterSec as stored now (design 06), in ms; 0 = never. */
	parkAfterMs(): number;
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
	const settings = fileSettings(state, log);
	// The prompts' {{user}} and {{language}}, from the config (see HostConfig.voice: provisional).
	const vars = () => promptVars(cfg.user, cfg.voice.language);
	const withHc = cfg.sessions.hc && hasHc();
	// CoS's hc goes through a guard that honours requireTap (design 05, 04 §6).
	const realHc = withHc ? which('hc') : null;
	const cosEnv = realHc ? { ...process.env, PATH: `${join(state, 'cos-bin')}:${process.env.PATH ?? ''}` } : undefined;
	// Its check asks this host (gjetr-live pending) as well as hc; the CLI finds the host through the inherited runtime dir.
	if (realHc) cosHcWrapper(join(state, 'cos-bin'), realHc, settings.path, [process.execPath, join(import.meta.dirname, '../bin/gjetr-live.mjs')]);

	async function start(): Promise<void> {
		const as = await connectAppServer(
			() => stdioChannel([cfg.codex.bin, ...cfg.codex.args], { cwd: scratch, ...(cosEnv ? { env: cosEnv } : {}), ...(debug ? { stderr: (l) => log('info', `[codex] ${l}`) } : {}) }),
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
		vars,
		cwd: cosCwd,
		approvalPolicy: cfg.cos.approvalPolicy,
		sandbox: cfg.cos.sandbox,
		...(cfg.cos.model ? { model: cfg.cos.model } : {}),
		...(cfg.cos.effort ? { effort: cfg.cos.effort } : {}),
		...(cfg.cos.serviceTier ? { serviceTier: cfg.cos.serviceTier } : {}),
		threadStore: {
			load: () => (existsSync(cosFile) ? ((JSON.parse(readFileSync(cosFile, 'utf8')) as { threadId?: string }).threadId || null) : null),
			save: (id) => writeFileSync(cosFile, JSON.stringify({ threadId: id }) + '\n', { mode: 0o600 }),
		},
		log,
	});
	// Usage (design 10): outside the hc branch, since it needs none of it.
	const usage = await hostUsage({ state, clock: systemClock, codexBin: cfg.codex.bin, server: () => current, log });
	// herdr, when hc is installed: one `hc connect` for the terminals' state (lines `hc:<terminal>`,
	// the workspace, terminal streams, seen and pinned).
	let targets: Targets = cos;
	let hub: HerdrHub | null = null;
	let herdr: (Features & { close(): void }) | null = null;
	let session: ReturnType<typeof createSessionService> | null = null;
	if (withHc) {
		const h = startHerdr({ spawn: spawnHc, clock: systemClock, log });
		hub = h;
		targets = combineTargets(cos, hcSessionTargets({ hc: realHcCli(), state: h.state, clock: systemClock, machine: hostName(), log, handoff: loadPrompt('session-handoff.md'), vars }));
		const request = <T>(method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }) => h.hc.request<T>(method, params, opts);
		const connectCodex = (sock: string) =>
			connectAppServer(() => unixSocketChannel(sock), { client: { name: 'gjetr-live', title: 'Gjetr', version: '0.1.0' }, clock: systemClock, unhandled: 'leave' });
		// GJETR_LIVE_SESSION_ONLY: folders the session view may open (a check against a live core keeps to its own).
		const only = (process.env.GJETR_LIVE_SESSION_ONLY ?? '').split(':').filter(Boolean);
		const accounts = usage.accounts();
		session = createSessionService({
			herdr: h.state, request, clock: systemClock, hostId: hostName(), connectCodex, settings, log,
			managed: new ManagedCodex({ request, connect: connectCodex, newId: () => randomUUID(), now: () => Date.now() }),
			hook: claudeHook(request, hostName()),
			focus: (device, m) => log('info', `ui.focus ${device.name}: ${m.view} ${m.addr ?? ''} ${m.turnId ?? ''}`),
			// The session view on the CoS line: CoS's own Codex thread, read on its App Server.
			cos,
			accounts: accounts.session,
			...(only.length ? { allow: (t) => only.some((dir) => t.cwd === dir || t.cwd.startsWith(`${dir}/`)) } : {}),
		});
		herdr = herdrFeatures({ hub: h, clock: systemClock, hostName: hostName(), lineIdOf, log, session, accounts: accounts.term });
	}
	return {
		voice,
		targets,
		features: combineFeatures([herdr, usageFeatures(usage.usage)], log),
		parkAfterMs: () => settings.get().parkAfterSec * 1000,
		appServer: () => current,
		async close() {
			stopped = true;
			current?.close();
			herdr?.close();
			session?.close();
			hub?.close();
			await usage.close();
		},
	};
}

function which(cmd: string): string | null {
	try {
		return execFileSync('sh', ['-c', `command -v ${cmd}`], { encoding: 'utf8', timeout: 5000 }).trim() || null;
	} catch {
		return null;
	}
}

function hasHc(): boolean {
	try {
		execFileSync('hc', ['--version'], { stdio: 'ignore', timeout: 5000 });
		return true;
	} catch {
		return false;
	}
}
