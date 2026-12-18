// Platform differences in one place (design 02, 4.9).
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

const mac = process.platform === 'darwin';

export function configDir(): string {
	if (process.env.GJETR_LIVE_CONFIG_DIR) return process.env.GJETR_LIVE_CONFIG_DIR;
	if (mac) return join(homedir(), 'Library', 'Application Support', 'gjetr-live');
	return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'gjetr-live');
}

export function stateDir(): string {
	if (process.env.GJETR_LIVE_STATE_DIR) return process.env.GJETR_LIVE_STATE_DIR;
	if (mac) return join(homedir(), 'Library', 'Application Support', 'gjetr-live', 'state');
	return join(process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'), 'gjetr-live');
}

/** Where a standalone executable unpacks its files (assets.ts); safe to delete. */
export function cacheDir(): string {
	if (process.env.GJETR_LIVE_CACHE_DIR) return process.env.GJETR_LIVE_CACHE_DIR;
	if (mac) return join(homedir(), 'Library', 'Caches', 'gjetr-live');
	return join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'gjetr-live');
}

export function runtimeDir(): string {
	if (process.env.GJETR_LIVE_RUNTIME_DIR) return process.env.GJETR_LIVE_RUNTIME_DIR;
	if (!mac && process.env.XDG_RUNTIME_DIR) return join(process.env.XDG_RUNTIME_DIR, 'gjetr-live');
	return join(stateDir(), 'run');
}

/** The host's Tailscale IPv4 address, or null when Tailscale is not running. */
export function tailscaleIp(): string | null {
	const bins = mac ? ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'] : ['tailscale'];
	for (const bin of bins) {
		try {
			const out = execFileSync(bin, ['ip', '-4'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
			const ip = out.split('\n')[0];
			if (ip && /^\d+\.\d+\.\d+\.\d+$/.test(ip)) return ip;
		} catch {
			// try next
		}
	}
	return null;
}

export function hostName(): string {
	try {
		return execFileSync('hostname', [], { encoding: 'utf8' }).trim().split('.')[0] || 'host';
	} catch {
		return 'host';
	}
}

/** The listen hosts, with `tailscale` resolved to this machine's tailnet address (left out when it has none). */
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
