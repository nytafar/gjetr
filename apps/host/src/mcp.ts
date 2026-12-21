// The MCP server (apps/mcp) as the host runs it: beside the host when `mcp.enabled`, or alone as `gjetr mcp`.
// Its code loads only then, and nothing it does reaches the host but as one more local client.
import { parseArgs } from 'node:util';
import type { McpRun } from '@gjetr/mcp';
import { localEndpoint } from './clientCommands.ts';
import { loadConfig, loadPrompt, type HostConfig } from './config.ts';
import { resolveHosts, stateDir } from './platform.ts';
import { VERSION } from './version.ts';

type Log = (level: 'info' | 'warn' | 'error', msg: string) => void;

/** Starts it for the host at `endpoint`. Says in the log where it listens, or why it does not; never throws. */
export async function runMcp(config: HostConfig['mcp'], endpoint: () => string, log: Log, device = 'mcp'): Promise<McpRun> {
	let run: McpRun;
	try {
		const { startMcp } = await import('@gjetr/mcp');
		run = await startMcp({ config, endpoint, stateDir: stateDir(), instructions: loadPrompt('mcp.md'), version: VERSION, device, log, resolve: (h) => resolveHosts([h])[0] ?? null });
	} catch (e) {
		run = { ok: false, why: e instanceof Error ? e.message : String(e) };
	}
	if (run.ok) log('info', `mcp: listening on ${run.url}`);
	else log('error', `mcp: not started: ${run.why}`);
	return run;
}

/** How often an address that is not on this machine yet is tried again. */
export const TRY_AGAIN_MS = 15_000;

/** Runs it beside the host until `stop`. An address that comes later (Tailscale, a Docker network) is waited for. */
export async function keepMcp(config: HostConfig['mcp'], endpoint: () => string, log: Log, everyMs = TRY_AGAIN_MS): Promise<{ url(): string | undefined; stop(): Promise<void> }> {
	let stopped = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let trying: Promise<void> | undefined;
	let run = await runMcp(config, endpoint, log);
	const again = (): void => {
		if (stopped || run.ok || !run.later) return;
		timer = setTimeout(() => {
			trying = (async () => {
				// Said once, above; from here only what is new.
				run = await runMcp(config, endpoint, (level, msg) => (msg.startsWith('mcp: not started: ') ? undefined : log(level, msg)));
				if (!run.ok && !run.later) log('error', `mcp: not started: ${run.why}`);
				again();
			})();
		}, everyMs);
		timer.unref();
	};
	if (!run.ok && run.later) log('info', 'mcp: tried again until the address is there');
	again();
	return {
		url: () => (run.ok ? run.url : undefined),
		async stop() {
			stopped = true;
			clearTimeout(timer);
			await trying;
			if (run.ok) await run.stop();
		},
	};
}

/** `gjetr mcp`: its own process, for the host running here, whatever `mcp.enabled` says. */
export async function mcpCommand(args: string[]): Promise<number> {
	const { values } = parseArgs({ args, options: { port: { type: 'string' }, host: { type: 'string' } } });
	const config = { ...loadConfig().mcp, ...(values.port ? { port: Number(values.port) } : {}), ...(values.host ? { host: values.host } : {}) };
	const run = await runMcp(config, localEndpoint, (level, msg) => console.error(`[${level}] ${msg}`), `mcp ${process.pid}`);
	if (!run.ok) return 78; // EX_CONFIG, as `serve`
	console.log(`mcp ${run.url}`);
	await new Promise<void>((resolve) => {
		const stop = () => void run.stop().then(resolve);
		process.once('SIGINT', stop);
		process.once('SIGTERM', stop);
	});
	return 0;
}
