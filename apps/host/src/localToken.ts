// A host-local token for clients on the same machine (the CLI and the checks in scripts/).
// Written to <runtimeDir>/local.token with mode 0600 at serve start.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Device } from '@gjetr/protocol';
import { runtimeDir } from './platform.ts';

export const localTokenPath = (dir = runtimeDir()) => join(dir, 'local.token');

/** The host-local token: kept across host restarts, so a running local client can reconnect. */
export function createLocalToken(dir = runtimeDir()): string {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	if (existsSync(localTokenPath(dir))) {
		const kept = readFileSync(localTokenPath(dir), 'utf8').trim();
		if (kept.length >= 24) return kept;
	}
	const token = randomBytes(24).toString('base64url');
	writeFileSync(localTokenPath(dir), token + '\n', { mode: 0o600 });
	return token;
}

export function readLocalToken(dir = runtimeDir()): string {
	return readFileSync(localTokenPath(dir), 'utf8').trim();
}

const LOCAL_KINDS = new Set(['local', 'mod', 'cli']);

/**
 * A link on the host-local token. Its kind is what the client says (local, mod or cli; never phone or
 * watch), and the session service counts every one of them as `cli` for answers and host.setting
 * while "Require a tap to approve" is on (anything running as this user can read the token).
 */
export function authorizeLocal(expected: string, token: string, hint?: { kind?: string; name?: string }): Device | null {
	const a = Buffer.from(expected);
	const b = Buffer.from(token);
	if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
	const kind = (hint?.kind && LOCAL_KINDS.has(hint.kind) ? hint.kind : 'cli') as Device['kind'];
	const name = hint?.name ?? `local ${kind}`;
	// A new link of a device takes the place of its last one. The command line and the MCP server are two devices:
	// under one id, `gjetr status` would cut a chat's request short, and a chat a `gjetr ask`.
	return { id: kind === 'cli' ? `local-cli:${name}` : `local-${kind}`, kind, name };
}
