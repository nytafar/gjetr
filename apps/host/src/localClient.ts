// Which local-mode client `gjetr-live local` starts, and how. Both serve the same control socket.
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const REPO = new URL('../../../', import.meta.url).pathname;
const ELECTRON_ONLY = ['--sim', '--show', '--as-local'];

export interface LocalLaunch {
	client: 'rust' | 'electron';
	command: string;
	args: string[];
	/** Said on stderr, e.g. why Electron runs instead of Rust. */
	note?: string;
}

/** The Rust client binary: $GJETR_LIVE_LOCAL_BIN, else this checkout's release build. */
export function rustBinary(env: NodeJS.ProcessEnv = process.env): string | null {
	const candidates = [env.GJETR_LIVE_LOCAL_BIN, join(REPO, 'apps/local-rs/target/release/gjetr-live-local')];
	return candidates.find((c): c is string => !!c && existsSync(c)) ?? null;
}

export function localClient(argv: string[], configured: 'rust' | 'electron', env: NodeJS.ProcessEnv = process.env, findRust = rustBinary): LocalLaunch {
	let args = argv.filter((a) => a !== '--electron' && a !== '--rust');
	let client: 'rust' | 'electron' = argv.includes('--electron') ? 'electron' : argv.includes('--rust') ? 'rust' : configured;
	let note: string | undefined;
	if (client === 'rust' && args.some((a) => ELECTRON_ONLY.includes(a))) {
		if (argv.includes('--rust')) throw new Error(`${args.find((a) => ELECTRON_ONLY.includes(a))} is for the Electron client`);
		client = 'electron';
	}
	if (client === 'rust') {
		const bin = findRust(env);
		if (bin) return { client, command: bin, args };
		if (argv.includes('--rust')) throw new Error('the Rust client is not built: cargo build --release --manifest-path apps/local-rs/Cargo.toml');
		client = 'electron';
		note = 'the Rust local client is not built (cargo build --release --manifest-path apps/local-rs/Cargo.toml); running the Electron client';
	}
	args = args.filter((a) => a !== '--electron');
	return { client, command: process.execPath, args: [join(REPO, 'apps/local/bin/gjetr-live-local.mjs'), ...args], ...(note ? { note } : {}) };
}
