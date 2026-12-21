// gjetr command line.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { DeviceKind } from '@gjetr/protocol';
import { formatEndpoint } from '@gjetr/transport';
import { loadConfig } from './config.ts';
import { DeviceRegistry } from './devices.ts';
import { resolveHosts, stateDir, takeOverOldDirs } from './platform.ts';
import { VERSION } from './version.ts';

const HELP = `gjetr ${VERSION}

  serve [--fake] [--port N] [--host ADDR]...   run the host
  pair --name NAME [--kind phone|watch] [--host ADDR] [--json]
                                               pair a device; prints its endpoint (and a QR code)
  devices ls | devices rm <id|name>            list or revoke paired devices
  cos init <folder> [--name NAME] [--language CODE] [--no-start]
                                               make a Chief of Staff harness folder, trust it in
                                               Codex and start it as a managed Codex in herdr
  ask [--line cos] <text>                      send text to a line and print the answer
  status [--json]                              the host and its lines
  pending [addr] [--json]                      what waits on an answer (the card the phone shows)
  answer <addr> <requestId> approve|deny [--once]
                                               answer it through the host: approve is the lasting
                                               option (Allow always) unless --once; refused (exit 3)
                                               while Require tap for approval is on
  mcp [--port N] [--host ADDR]                 run the MCP server as its own process, for the host running
                                               here (with mcp.enabled in config.json the host runs it)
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
			// The folders from before the rename (gjetr-live) become this host's, before anything reads them.
			// Anything unclear stops here: a host that started empty would look like lost pairings.
			const taken = await takeOverOldDirs();
			if (!taken.ok) {
				console.error(`gjetr: not started: ${taken.why}`);
				return 78; // EX_CONFIG: the unit's RestartPreventExitStatus keeps systemd from retrying it
			}
			for (const m of taken.moved) console.error(`gjetr: moved ${m.from} → ${m.to}${m.linked ? ' (a link stays at the old path)' : '; no link could be made at the old path, so a host from before the rename would not find these files'}`);
			// The host's modules load only here, and real.ts only for a real host: the other commands start quicker.
			const { serve } = await import('./serve.ts');
			const { realComposition } = values.fake ? { realComposition: undefined } : await import('./real.ts').catch(() => ({ realComposition: undefined }));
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
		case 'ask':
		case 'pending':
		case 'answer':
		case 'status': {
			const { runClientCommand } = await import('./clientCommands.ts');
			return runClientCommand(cmd, rest);
		}
		case 'mcp': {
			const { mcpCommand } = await import('./mcp.ts');
			return mcpCommand(rest);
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
		case '__hc-guard':
			// The CoS's hc guard (session/hcGuard.ts). The entry points answer it before loading the rest; this is
			// for a caller that comes in through main(). Not in the help.
			return (await import('./session/hcGuard.ts')).hcGuardMain(rest);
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
