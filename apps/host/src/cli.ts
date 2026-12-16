// gjetr-live command line.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { DeviceKind } from '@gjetr-live/protocol';
import { formatEndpoint } from '@gjetr-live/transport';
import { loadConfig } from './config.ts';
import { DeviceRegistry } from './devices.ts';
import { resolveHosts, serve, VERSION } from './serve.ts';
import { stateDir } from './platform.ts';

const HELP = `gjetr-live ${VERSION}

  serve [--fake] [--port N] [--host ADDR]...   run the host
  pair --name NAME [--kind phone|watch] [--host ADDR] [--json]
                                               pair a device; prints its endpoint (and a QR code)
  devices ls | devices rm <id|name>            list or revoke paired devices
  cos init <folder> [--name NAME] [--language CODE] [--no-start]
                                               make a Chief of Staff harness folder, trust it in
                                               Codex and start it as a managed Codex in herdr
  ask [--line cos] <text>                      send text to a line and print the answer
  status [--json]                              host, lines and local mode
  pending [addr] [--json]                      what waits on an answer (the card the phone shows)
  answer <addr> <requestId> approve|deny [--once]
                                               answer it through the host: approve is the lasting
                                               option (Allow always) unless --once; refused (exit 3)
                                               while Require tap for approval is on
  local [--electron|--rust] [args]             run local mode (this machine's mic/speaker); the Rust client
                                               by default, or config local.client; --sim and --show run Electron
  dial [line] | hangup | toggle [line] | ptt down|up
                                               control local mode (bind toggle to a key)
  usage [--json] [--emails] [--timeout S]      read the Claude and Codex accounts on this machine (cswap,
                                               Claude and Codex logins, the statusline spool, rollouts,
                                               probes) and print them; emails hidden unless --emails
  statusline check|install|remove [--json]     the Claude statusline forwarder that feeds usage: install
                                               points statusLine in CLAUDE_CONFIG_DIR (else ~/.claude) at
                                               it and runs the statusline that was there after it; remove
                                               puts that back
`;

export async function main(argv: string[]): Promise<number> {
	const [cmd, ...rest] = argv;
	switch (cmd) {
		case 'serve': {
			const { values } = parseArgs({ args: rest, options: { fake: { type: 'boolean' }, port: { type: 'string' }, host: { type: 'string', multiple: true } } });
			const { realComposition } = await import('./real.ts').catch(() => ({ realComposition: undefined }));
			const host = await serve({
				fake: values.fake ?? false,
				...(values.port ? { port: Number(values.port) } : {}),
				...(values.host ? { hosts: values.host } : {}),
				...(realComposition ? { compose: realComposition } : {}),
			});
			for (const e of host.endpoints) console.log(`endpoint ${e}`);
			await new Promise<void>((resolve) => {
				const stop = () => void host.stop().then(resolve);
				process.once('SIGINT', stop);
				process.once('SIGTERM', stop);
			});
			return 0;
		}
		case 'pair': {
			const { values } = parseArgs({ args: rest, options: { name: { type: 'string' }, kind: { type: 'string' }, host: { type: 'string' }, json: { type: 'boolean' } } });
			if (!values.name) return usage('pair needs --name');
			const kind = (values.kind ?? 'phone') as DeviceKind;
			const cfg = loadConfig();
			const hosts = resolveHosts(values.host ? [values.host] : cfg.listen.hosts).filter((h) => h !== '127.0.0.1');
			const host = hosts[0] ?? '127.0.0.1';
			const { device, token } = new DeviceRegistry(join(stateDir(), 'devices.json')).add(values.name, kind);
			const endpoint = formatEndpoint(`ws://${host}:${cfg.listen.port}/v1`, token);
			if (values.json) console.log(JSON.stringify({ device, endpoint }));
			else {
				console.log(`paired ${device.name} (${device.kind}) as ${device.id}`);
				console.log(endpoint);
				try {
					console.log(execFileSync('qrencode', ['-t', 'ansiutf8', endpoint], { encoding: 'utf8' }));
				} catch {
					// no qrencode: the text endpoint is enough
				}
			}
			return 0;
		}
		case 'devices': {
			const reg = new DeviceRegistry(join(stateDir(), 'devices.json'));
			if (rest[0] === 'rm') {
				if (!rest[1]) return usage('devices rm needs an id or name');
				const ok = reg.remove(rest[1]);
				console.log(ok ? `revoked ${rest[1]}` : `no device ${rest[1]}`);
				return ok ? 0 : 1;
			}
			for (const d of reg.list()) console.log(`${d.id}\t${d.kind}\t${d.name}\t${d.createdAt}`);
			return 0;
		}
		case 'local': {
			// Local mode: two clients behind one control socket. Rust (apps/local-rs) by default; Electron
			// (apps/local) with --electron, config local.client = "electron", or its own --sim/--show.
			const { spawn } = await import('node:child_process');
			const { localClient } = await import('./localClient.ts');
			let pick;
			try {
				pick = localClient(rest, loadConfig().local.client);
			} catch (e) {
				return usage(e instanceof Error ? e.message : String(e));
			}
			if (pick.note) console.error(pick.note);
			const child = spawn(pick.command, pick.args, { stdio: 'inherit' });
			for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => child.kill(sig));
			return await new Promise<number>((resolve) => child.on('exit', (code) => resolve(code ?? 1)));
		}
		case 'ask':
		case 'dial':
		case 'hangup':
		case 'toggle':
		case 'ptt':
		case 'pending':
		case 'answer':
		case 'status': {
			const { runClientCommand } = await import('./clientCommands.ts');
			return runClientCommand(cmd, rest);
		}
		case 'usage': {
			const { runUsageCommand } = await import('./usage/command.ts');
			return runUsageCommand(rest);
		}
		case 'cos': {
			const { runCos } = await import('./cosCommand.ts');
			return runCos(rest);
		}
		case 'statusline': {
			const { localSettingsIo, runStatuslineCommand } = await import('./session/statusline.ts');
			return runStatuslineCommand(rest, { io: localSettingsIo(join(stateDir(), 'statusline')) });
		}
		case undefined:
		case '-h':
		case '--help':
		case 'help':
			console.log(HELP);
			return 0;
		case '--version':
			console.log(VERSION);
			return 0;
		default:
			return usage(`unknown command ${cmd}`);
	}
}

function usage(msg: string): number {
	console.error(`${msg}\n\n${HELP}`);
	return 2;
}
