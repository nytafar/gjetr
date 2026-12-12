// Local-mode commands (core): toggle, dial, hangup, push-to-talk, status.
import type { CallClient, ClientState } from './callClient.ts';

export type LocalCommand =
	| { cmd: 'toggle' | 'dial'; line?: string }
	| { cmd: 'hangup' | 'status' }
	| { cmd: 'ptt'; down: boolean };
export type LocalReply = { ok: true; state: ClientState } | { ok: false; error: string; state?: ClientState };

const DEFAULT_LINE = 'cos';

export async function handleLocalCommand(client: CallClient, c: LocalCommand): Promise<LocalReply> {
	try {
		switch (c.cmd) {
			case 'status':
				break;
			case 'dial':
				await client.dial(c.line ?? DEFAULT_LINE);
				break;
			case 'hangup':
				await client.hangUp();
				break;
			case 'toggle':
				if (client.state.call) await client.hangUp();
				else await client.dial(c.line ?? DEFAULT_LINE);
				break;
			case 'ptt':
				if (c.down) {
					if (!client.state.call) await client.dial(DEFAULT_LINE);
					else client.setMuted(false);
				} else if (client.state.call) client.setMuted(true);
				break;
			default:
				return { ok: false, error: `unknown command` };
		}
		return { ok: true, state: client.state };
	} catch (e) {
		return { ok: false, error: e instanceof Error ? e.message : String(e), state: client.state };
	}
}

