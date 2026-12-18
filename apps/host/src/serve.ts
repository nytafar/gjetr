// Composition root: config → provider, targets, store, transport → engine.
import type { Dictations } from './voice/dictation.ts';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createLiveEngine, promptVars, type Features, type LiveEngine, type LiveProvider, type Targets, type VoiceProvider } from '@gjetr-live/engine';
import type { LineInfo } from '@gjetr-live/protocol';
import { formatEndpoint } from '@gjetr-live/transport';
import { wsHostTransport, type HostTransport } from '@gjetr-live/transport/ws-host';
import { systemClock } from './clock.ts';
import { loadConfig, loadPrompt, type HostConfig } from './config.ts';
import { DeviceRegistry } from './devices.ts';
import { fakeComposition } from './fake.ts';
import { fileLineStore } from './fileLineStore.ts';
import { authorizeLocal, createLocalToken } from './localToken.ts';
import { hostName, runtimeDir, stateDir, tailscaleIp } from './platform.ts';
import { serveLink3 } from './v3/link3.ts';

/** Set when the release executable is built (scripts/build-bun-exe.sh --version); unset from source. */
declare const GJETR_HOST_VERSION: string | undefined;
export const VERSION: string = typeof GJETR_HOST_VERSION === 'string' ? GJETR_HOST_VERSION : '0.1.0';

export interface ServeOptions {
	fake?: boolean;
	port?: number;
	hosts?: string[];
	config?: HostConfig;
	/** Real composition (codex). Injected so tests can stub it. */
	compose?: (cfg: HostConfig, log: (level: 'info' | 'warn' | 'error', msg: string) => void) => Promise<Composed>;
	log?: (level: 'info' | 'warn' | 'error', msg: string) => void;
}

/** What a composition gives the engine. `features`: the herdr client (design 04), when herdr is there. */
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
	stop(): Promise<void>;
}

export function resolveHosts(hosts: string[]): string[] {
	const out: string[] = [];
	for (const h of hosts) {
		if (h === 'tailscale') {
			const ip = tailscaleIp();
			if (ip) out.push(ip);
		} else out.push(h);
	}
	return [...new Set(out)];
}

export async function serve(opts: ServeOptions = {}): Promise<RunningHost> {
	const cfg = opts.config ?? loadConfig();
	const log = opts.log ?? ((level, msg) => console.error(`[${level}] ${msg}`));
	const state = stateDir();
	const registry = new DeviceRegistry(join(state, 'devices.json'));
	const localToken = createLocalToken(runtimeDir());

	let composition: Composed;
	if (opts.fake) {
		const f = fakeComposition(systemClock, { hostName: hostName() });
		composition = { ...f, close: async () => f.close() };
	} else {
		if (!opts.compose) throw new Error('no real composition available yet (use --fake)');
		composition = await opts.compose(cfg, log);
	}

	const engine = createLiveEngine({
		voice: composition.voice,
		targets: composition.targets,
		...(composition.features ? { features: composition.features } : {}),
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

	return {
		endpoints,
		localToken,
		engine,
		async stop() {
			await engine.shutdown();
			await transport.close();
			await composition.close();
			rmSync(localEndpointFile, { force: true });
		},
	};
}
