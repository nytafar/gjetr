// Real composition: one `codex app-server` child (B10), GPT-Live through it, and the CoS thread.
// The child is restarted when it dies; calls fail with provider-unavailable in between.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { combineFeatures, combineTargets, promptVars, renderPrompt, VoiceOpenError, type Features, type LiveProvider, type Targets, type VoiceProvider } from '@gjetr/engine';
import type { LineInfo } from '@gjetr/protocol';
import { spawnHc } from '@gjetr/hc/node';
import { LIVE_PROFILES, isLiveProfile, type LiveProfileName, codexFusedProvider, codexRealtimeProvider, connectAppServer, cosTargets, type AppServer, type CodexFusedProvider } from '@gjetr/codex';
import { stdioChannel } from '@gjetr/codex/appserver/node';
import { hcSessionTargets, workspaceLineIdOf } from '@gjetr/targets-hc';
import { realHcCli } from '@gjetr/targets-hc/node';
import { execFileSync } from 'node:child_process';
import { systemClock } from './clock.ts';
import { selfCommand } from './assets.ts';
import { loadPrompt, type HostConfig } from './config.ts';
import { herdrFeatures } from './herdr/front.ts';
import { startHerdr, type HerdrHub } from './herdr/hub.ts';
import { configDir, env, hostName, stateDir } from './platform.ts';
import { randomUUID } from 'node:crypto';
import { unixSocketChannel } from './session/codexSocket.ts';
import { claudeHook } from './session/hook.ts';
import { COS_STATE_FILE } from './cosCommand.ts';
import { cosLineIdOf, cosSession } from './session/cosSession.ts';
import { fusedBindingFor } from './session/liveChoice.ts';
import { ManagedCodex, readBindings, type ManagedBinding } from './session/managed.ts';
import { ownRequest } from './herdr/ownRequest.ts';
import { styledScreen } from './herdr/styledScreen.ts';
import { createSessionService } from './session/service.ts';
import { LocalTranscriptSource } from '@gjetr/plugin/transcripts-node';
import { cosHcWrapper, fileSettings } from './session/settings.ts';
import { usageFeatures } from '@gjetr/usage';
import { hostUsage } from './usage/hostUsage.ts';
import { hostThemeFeatures } from './theme/hostTheme.ts';
import { claudeTrust, dictationFolder, hostDictation, type Dictations } from './voice/dictation.ts';
import { speechConfig } from './voice/speech.ts';

type Log = (level: 'info' | 'warn' | 'error', msg: string) => void;

export interface Composition {
	voice: VoiceProvider;
	targets: Targets;
	/** The herdr client (design 04) when hc is installed, and usage (design 10) always. */
	features: Features;
	/** parkAfterSec as stored now (design 06), in ms; 0 = never. */
	parkAfterMs(): number;
	/** Design 09: the fused provider for the CoS line and local managed Codex lines. */
	provider?: (line: LineInfo) => LiveProvider | undefined;
	close(): Promise<void>;
	/** Current app-server, for status and CLI commands. */
	appServer(): AppServer | null;
	/** The first line of the last answer in a terminal's session (protocol 3's done alerts, `last`). */
	answerLine?(addr: string): Promise<string | null>;
	/** Dictation through Claude Code in hc (design 12), when hc runs here. */
	dictation?: Dictations;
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
	const debug = !!env('DEBUG');
	// The live provider per kind of line (design 09): the config says what the host starts with, the app's
	// settings what it runs now, from the next call. The CoS's own session is wired at start, so it moves
	// between the Codex session provider's profiles but not to or from mediated; Claude Code has only mediated yet.
	const liveProfiles = Object.keys(LIVE_PROFILES);
	const mediatedOnly = env('PROVIDER') === 'mediated';
	const cosMediated = mediatedOnly || cfg.live.cos === 'mediated';
	const startWith = (choice: string, options: readonly string[]) => (options.includes(choice) ? choice : options[0]!);
	const liveOptions = {
		cos: cosMediated ? ['mediated'] : liveProfiles,
		codex: mediatedOnly ? ['mediated'] : [...liveProfiles, 'mediated'],
		claude: ['mediated'],
	};
	const settings = fileSettings(state, log, {
		options: liveOptions,
		start: { cos: startWith(cfg.live.cos, liveOptions.cos), codex: startWith(cfg.live.sessions, liveOptions.codex), claude: 'mediated' },
	});
	const liveNow = (kind: 'cos' | 'codex'): string => settings.get().live?.[kind] ?? 'mediated';
	// The prompts' {{user}} and {{language}}, from the config (see HostConfig.voice: provisional).
	const vars = () => promptVars(cfg.user, cfg.voice.language);
	const withHc = cfg.sessions.hc && hasHc();
	// CoS's hc goes through a guard that honours requireTap (design 05, 04 §6).
	const realHc = withHc ? which('hc') : null;
	const cosEnv = realHc ? { ...process.env, PATH: `${join(state, 'cos-bin')}:${process.env.PATH ?? ''}` } : undefined;
	// Its check asks this host (gjetr pending) as well as hc; the CLI finds the host through the inherited runtime dir.
	if (realHc) cosHcWrapper(join(state, 'cos-bin'), realHc, settings.path, selfCommand());

	async function start(): Promise<void> {
		const as = await connectAppServer(
			() => stdioChannel([cfg.codex.bin, ...cfg.codex.args], { cwd: scratch, ...(cosEnv ? { env: cosEnv } : {}), ...(debug ? { stderr: (l) => log('info', `[codex] ${l}`) } : {}) }),
			// Codex's client names (here and elsewhere) keep the name from before the rename on purpose: Codex
			// may record them, and the CoS's threads were started under them.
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
	// The host's own theme (ADR-0016), on a host that runs Omarchy; outside the hc branch too.
	const theme = hostThemeFeatures({ log });
	// herdr, when hc is installed: one `hc connect` for the terminals' state (lines `hc:<terminal>`,
	// the workspace, terminal streams, seen and pinned).
	let targets: Targets = cos;
	let hub: HerdrHub | null = null;
	let herdr: (Features & { close(): void }) | null = null;
	let session: ReturnType<typeof createSessionService> | null = null;
	let provider: ((line: LineInfo) => LiveProvider | undefined) | undefined;
	let dictation: Dictations | undefined;
	const fused = new Map<string, CodexFusedProvider>();
	if (withHc) {
		const h = startHerdr({ spawn: spawnHc, clock: systemClock, log });
		hub = h;
		targets = combineTargets(cos, hcSessionTargets({ hc: realHcCli(), state: h.state, clock: systemClock, machine: hostName(), log, handoff: loadPrompt('session-handoff.md'), vars }));
		const request = <T>(method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }) => h.hc.request<T>(method, params, opts);
		dictation = hostDictation({
			// Claude dictates in a folder it trusts already: where a Claude agent runs now, the newest first.
			// Claude's own check (`claude auth status`) is given 20 s in the plugin, so hc's call waits past that.
			host: () =>
				h.hc.state === 'open'
					? { id: hostName(), cwd: dictationFolder(h.state.terminals(), claudeTrust(join(process.env.CLAUDE_CONFIG_DIR?.trim() || homedir(), '.claude.json'))), request: (method, params) => h.hc.request(method, (params ?? {}) as Record<string, unknown>, { timeoutMs: 30_000 }) }
					: null,
			speech: () => speechConfig(configDir()),
			// The session service is made below; asked only once a link is up.
			answer: async (addr) => (session ? session.engine.answerText(addr) : null),
			log,
		});
		const connectCodex = (sock: string) =>
			connectAppServer(() => unixSocketChannel(sock), { client: { name: 'gjetr-live', title: 'Gjetr', version: '0.1.0' }, clock: systemClock, unhandled: 'leave' });
		const permissions = (origin: string | undefined) => (origin === 'mcp' && cfg.mcp.permissions !== 'own' ? cfg.mcp.permissions : undefined);
		const managed = new ManagedCodex({ request, connect: connectCodex, newId: () => randomUUID(), now: () => Date.now(), permissions });
		const bindings = () => readBindings(h.state.terminals());

		// Design 09 (ADR-0001..0003): the fused provider, GPT-Live on the Codex session's own thread,
		// for the CoS (a managed Codex in its harness folder) and for local managed Codex sessions.
		const fusedCos = !cosMediated;
		// The live profile a choice names (fused/profiles.ts); `mediated` or a name that is none: null.
		const profileOf = (choice: string): LiveProfileName | null => (isLiveProfile(choice) ? choice : null);
		log('info', `live: Chief of Staff ${liveNow('cos')}, Codex sessions ${liveNow('codex')}, Claude Code mediated`);
		// herdr's first snapshot: until then every binding looks gone.
		let synced!: () => void;
		const herdrReady = new Promise<void>((r) => (synced = r));
		const offReady = h.state.watch((c) => {
			if (!c.reset) return;
			synced();
			offReady();
		});
		const cosSess = cosSession({ file: join(state, COS_STATE_FILE), managed, bindings, connect: connectCodex, clock: systemClock, log, ready: () => herdrReady });
		const fusedPrompt = loadPrompt('session-fused.md');
		// A folder's own voice.md, filled in like the prompts; null when it has none.
		const folderVoice = (cwd: string, line: string): string | null => {
			const p = join(cwd, 'voice.md');
			return existsSync(p) ? renderPrompt(readFileSync(p, 'utf8').trim(), { ...vars(), line }) : null;
		};
		const fusedFor = (key: string, profile: LiveProfileName, session: (broken?: string) => Promise<{ sock: string; threadId: string; instructions: string | null }>): CodexFusedProvider => {
			// One provider per session and profile: a call that runs keeps the one it started on when the choice changes.
			let p = fused.get(`${key}:${profile}`);
			if (!p) {
				p = codexFusedProvider({ id: `codex-${profile}`, ...LIVE_PROFILES[profile], session, connect: connectCodex, clock: systemClock, log, trace: debug });
				fused.set(`${key}:${profile}`, p);
			}
			return p;
		};
		const cosProvider = (profile: LiveProfileName) => fusedFor('cos', profile, async (broken) => {
			const b = await cosSess.ensure(broken);
			return { sock: b.sock, threadId: b.thread!, instructions: folderVoice(b.cwd, 'cos') };
		});
		const sessionProvider = (b: ManagedBinding, title: string, profile: LiveProfileName) => fusedFor(b.bindingId, profile, async () => {
			const now = bindings().get(b.bindingId);
			if (!now) throw new Error('the managed Codex session is gone');
			// An empty session: the call starts its thread (design 09, ADR-0003).
			const threadId = now.thread ?? (await managed.threadForCall(now));
			return { sock: now.sock, threadId, instructions: folderVoice(now.cwd, title) ?? renderPrompt(fusedPrompt, { ...vars(), line: title }) };
		});
		provider = (line) => {
			if (line.kind === 'cos') return fusedCos && cosSess.state() ? cosProvider(profileOf(liveNow('cos')) ?? 'fused') : undefined;
			const profile = profileOf(liveNow('codex'));
			if (!profile) return undefined;
			const b = fusedBindingFor(line, (addr) => h.state.terminal(addr), bindings());
			return b ? sessionProvider(b, line.title, profile) : undefined;
		};
		if (fusedCos && cosSess.state()) void cosSess.ensure().catch((e: unknown) => log('warn', `Chief of Staff session: ${String(e)}`));

		// GJETR_SESSION_ONLY: folders the session view may open (a check against a live core keeps to its own).
		const only = (env('SESSION_ONLY') ?? '').split(':').filter(Boolean);
		const accounts = usage.accounts();
		session = createSessionService({
			herdr: h.state, request, clock: systemClock, hostId: hostName(), connectCodex, settings, log, localTranscripts: new LocalTranscriptSource(), trace: debug,
			sendCommand: (params) => ownRequest({ spawn: spawnHc, clock: systemClock, method: 'terminal.send', params, timeoutMs: 90_000 }),
			styledScreen: (addr) => styledScreen(h.hc, systemClock, addr, h.state.terminal(addr)),
			queueDir: stateDir(),
			permissions,
			managed,
			...(fusedCos ? { cosSession: () => (cosSess.state() ? cosSess.binding() : null) } : {}),
			hook: claudeHook(request, hostName()),
			focus: (device, m) => log('info', `ui.focus ${device.name}: ${m.view} ${m.addr ?? ''} ${m.turnId ?? ''}`),
			// The session view on the CoS line: CoS's own Codex thread, read on its App Server.
			cos,
			accounts: accounts.session,
			...(only.length ? { allow: (t) => only.some((dir) => t.cwd === dir || t.cwd.startsWith(`${dir}/`)) } : {}),
		});
		herdr = herdrFeatures({
			hub: h, clock: systemClock, hostName: hostName(), log, session, accounts: accounts.term,
			lineIdOf: cosLineIdOf(workspaceLineIdOf(h.state), fusedCos ? cosSess : null, cos.lineId),
		});
	}
	return {
		voice,
		targets,
		features: combineFeatures([herdr, usageFeatures(usage.usage), theme], log),
		...(provider ? { provider } : {}),
		parkAfterMs: () => settings.get().parkAfterSec * 1000,
		appServer: () => current,
		...(session ? { answerLine: (addr: string) => session!.engine.answerLine(addr) } : {}),
		...(dictation ? { dictation } : {}),
		async close() {
			stopped = true;
			for (const p of fused.values()) p.close();
			current?.close();
			herdr?.close();
			session?.close();
			hub?.close();
			theme.close();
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
