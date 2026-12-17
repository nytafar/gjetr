// The speech services set up on the host (design 12: keys and settings live on the host, one user's): the
// plugin's `SpeechStore` in `speech.json` and the keys by id in `speech-secrets.json`, both in the config folder.
// Read at each ask, so an edit applies without a restart. The phone calls the services itself with them.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface SpeechConfig {
	/** The plugin's `SpeechStore` (providers, profiles); null when none is set up. */
	speech: unknown;
	secrets: Record<string, string>;
}

function readJson(path: string): unknown {
	try {
		return JSON.parse(readFileSync(path, 'utf8')) as unknown;
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
		throw new Error(`${path}: ${e instanceof Error ? e.message : String(e)}`);
	}
}

export function speechConfig(dir: string): SpeechConfig {
	const speech = readJson(join(dir, 'speech.json'));
	const raw = readJson(join(dir, 'speech-secrets.json'));
	const secrets: Record<string, string> = {};
	if (raw && typeof raw === 'object') for (const [id, v] of Object.entries(raw)) if (typeof v === 'string' && v) secrets[id] = v;
	return { speech, secrets };
}
