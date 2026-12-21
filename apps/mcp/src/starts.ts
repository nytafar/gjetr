// The starts asked for lately, by what was asked: a chat that asks again, or a client that repeats a slow call,
// gets the same `startId`, and the host starts nothing twice for one id. On disk, so it holds across a restart
// of this server. No message is written down, only a hash of what was asked.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Clock } from '@gjetr/protocol';

/** The same start asked for within this long is one start. */
export const SAME_START_MS = 10 * 60_000;
/** One the host never said the end of is still that start for this long. */
export const UNSETTLED_MS = 24 * 60 * 60_000;

/** Where it went, so a repeat asks the host for exactly what was asked the first time. */
export interface StartTarget {
	machine: string;
	cwd: string;
	agent: 'claude' | 'codex';
}
export interface KnownStart extends StartTarget {
	startId: string;
	/** ISO. */
	at: string;
	/** The host said what became of it. */
	settled: boolean;
}

export const askedHash = (asked: unknown): string => createHash('sha256').update(JSON.stringify(asked)).digest('hex');

export class Starts {
	readonly #path: string;
	readonly #clock: Clock;

	readonly #warn: (msg: string) => void;

	constructor(path: string, clock: Clock, warn: (msg: string) => void = () => {}) {
		this.#path = path;
		this.#clock = clock;
		this.#warn = warn;
	}

	/** The start any of these hashes was for. */
	find(...hashes: string[]): KnownStart | undefined {
		const all = this.#read();
		for (const h of hashes) if (all[h]) return all[h];
		return undefined;
	}

	/** On disk when it returns; throws when it cannot be. */
	put(hashes: string[], s: KnownStart): void {
		this.#write({ ...this.#read(), ...Object.fromEntries(hashes.map((h) => [h, s])) });
	}

	/** Nothing was started for it, or what was has ended: the next one like it is another start. */
	forget(startId: string): void {
		this.#write(Object.fromEntries(Object.entries(this.#read()).filter(([, s]) => s.startId !== startId)));
	}

	settle(startId: string): void {
		this.#write(Object.fromEntries(Object.entries(this.#read()).map(([h, s]) => [h, s.startId === startId ? { ...s, settled: true } : s])));
	}

	/**
	 * Read each time: the host's server and `gjetr mcp` beside it share the file. One that cannot be read throws.
	 * One that holds something else (cut short by a power failure) is set aside: kept, it would refuse every start.
	 */
	#read(): Record<string, KnownStart> {
		let text: string;
		try {
			text = readFileSync(this.#path, 'utf8');
		} catch (e) {
			if ((e as { code?: unknown }).code === 'ENOENT') return {};
			throw e;
		}
		let starts: Record<string, KnownStart> | undefined;
		try {
			const file = JSON.parse(text) as { v?: unknown; starts?: Record<string, KnownStart> } | null;
			if (file?.v === 1 && typeof file.starts === 'object' && file.starts) starts = file.starts;
		} catch {
			/* set aside below */
		}
		if (!starts) {
			renameSync(this.#path, `${this.#path}.bad`);
			this.#warn(`${this.#path} is not a list of starts; kept as ${this.#path}.bad, and a new one is begun`);
			return {};
		}
		const now = this.#clock.now();
		return Object.fromEntries(Object.entries(starts).filter(([, s]) => now - Date.parse(s.at) < (s.settled ? SAME_START_MS : UNSETTLED_MS)));
	}

	#write(starts: Record<string, KnownStart>): void {
		mkdirSync(dirname(this.#path), { recursive: true, mode: 0o700 });
		const tmp = `${this.#path}.${process.pid}.tmp`;
		writeFileSync(tmp, JSON.stringify({ v: 1, starts }), { mode: 0o600 });
		renameSync(tmp, this.#path);
	}
}
