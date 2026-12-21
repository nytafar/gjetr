// Composition root: config → provider, targets, store, transport → engine.
import type { Dictations } from './voice/dictation.ts';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createLiveEngine, promptVars, type Features, type LiveEngine, type LiveProvider, type Targets, type VoiceProvider } from '@gjetr/engine';
import type { LineInfo } from '@gjetr/protocol';
import { formatEndpoint } from '@gjetr/transport';
import { wsHostTransport, type HostTransport } from '@gjetr/transport/ws-host';
import { systemClock } from './clock.ts';
import { loadConfig, loadPrompt, type HostConfig } from './config.ts';
import { DeviceRegistry } from './devices.ts';
import { fileLineStore } from './fileLineStore.ts';
import { authorizeLocal, createLocalToken } from './localToken.ts';
import { keepMcp } from './mcp.ts';
import { hostName, resolveHosts, runtimeDir, stateDir } from './platform.ts';
import { serveLink3 } from './v3/link3.ts';

import { VERSION } from './version.ts';
export { VERSION };
export { resolveHosts };

export interface ServeOptions {
	fake?: boolean;
	port?: number;
	hosts?: string[];
	config?: HostConfig;
	/** Real composition (codex). Injected so tests can stub it. */
	compose?: (cfg: HostConfig, log: (level: 'info' | 'warn' | 'error', msg: string) => void) => Promise<Composed>;
	log?: (level: 'info' | 'warn' | 'error', msg: string) => void;
}

/** What a composition gives the engine and the links. `features`: the herdr client (design 04) and the rest, which the links open. */
export interface Composed {
	voice: VoiceProvider;
	targets: Targets;
	features?: Features;
	/** parkAfterSec as stored now (design 06), in ms; 0 = never. */
	parkAfterMs?: () => number;
	/** Design 09: a line's own live provider; the mediated one (voice + targets) when undefined. */
	provider?: (line: LineInfo) => LiveProvider | undefined;
	close(): Promise<void>;
}

export interface RunningHost {
	endpoints: string[];
	localToken: string;
	engine: LiveEngine;
	/** Where the MCP server listens, when it runs. */
	readonly mcp: string | undefined;
	stop(): Promise<void>;
}

export async function serve(opts: ServeOptions = {}): Promise<RunningHost> {
	const cfg = opts.config ?? loadConfig();
	const log = opts.log ?? ((level, msg) => console.error(`[${level}] ${msg}`));
	const state = stateDir();
	const registry = new DeviceRegistry(join(state, 'devices.json'));
	const localToken = createLocalToken(runtimeDir());

	let composition: Composed;
	if (opts.fake) {
		// Loaded only for a fake host, so a real one does not carry the fixtures' composition.
		const { fakeComposition } = await import('./fake.ts');
		const f = fakeComposition(systemClock, { hostName: hostName() });
		composition = { ...f, close: async () => f.close() };
	} else {
		if (!opts.compose) throw new Error('no real composition available yet (use --fake)');
		composition = await opts.compose(cfg, log);
	}

	const engine = createLiveEngine({
		voice: composition.voice,
		targets: composition.targets,
		...(composition.parkAfterMs ? { parkAfterMs: composition.parkAfterMs } : {}),
		...(composition.provider ? { provider: composition.provider } : {}),
		// {{user}} and {{language}} in the voice prompts (the CoS and the sessions get the same in real.ts).
		promptVars: () => promptVars(cfg.user, cfg.voice.language),
		store: fileLineStore(join(state, 'log')),
		clock: systemClock,
		config: {
			host: { id: `host-${hostName()}`, name: hostName(), version: VERSION },
			prompts: { cos: loadPrompt('voice.md'), session: loadPrompt('session-voice.md') },
			policy: cfg.policy,
		},
		report: log,
	});

	const transport: HostTransport = wsHostTransport({
		hosts: resolveHosts(opts.hosts ?? cfg.listen.hosts),
		port: opts.port ?? cfg.listen.port,
		authorize: (token, hint) => authorizeLocal(localToken, token, hint) ?? registry.authorize(token),
		log: (level, msg) => log(level, msg),
	});
	const answerLine = (composition as { answerLine?: (addr: string) => Promise<string | null> }).answerLine;
	const dictation = (composition as { dictation?: Dictations }).dictation;
	// Protocol 3 (design 11): every device link, the engine behind it.
	const { endpoints } = await transport.listen((link) =>
		serveLink3(link, { engine, ...(composition.features ? { features: composition.features } : {}), ...(answerLine ? { answerLine } : {}), ...(dictation ? { dictation } : {}), clock: systemClock, log }),
	);
	log('info', `listening on ${endpoints.join(', ')}${opts.fake ? ' (fake voice + echo targets)' : ''}`);
	// Local clients (the CLI, the checks in scripts/) find the host here.
	const loopback = endpoints.find((e) => e.includes('//127.0.0.1:')) ?? endpoints[0];
	const localEndpointFile = join(runtimeDir(), 'local.endpoint');
	if (loopback) writeFileSync(localEndpointFile, formatEndpoint(loopback, localToken) + '\n', { mode: 0o600 });
	// Chats reach this host's agents through it. It is a client like the others: whatever befalls it, the host runs on.
	const mcp = cfg.mcp.enabled && loopback ? await keepMcp(cfg.mcp, () => formatEndpoint(loopback, localToken), log) : undefined;

	return {
		endpoints,
		localToken,
		engine,
		get mcp() {
			return mcp?.url();
		},
		async stop() {
			await mcp?.stop().catch(() => {});
			await engine.shutdown();
			await transport.close();
			await composition.close();
			rmSync(localEndpointFile, { force: true });
		},
	};
}
