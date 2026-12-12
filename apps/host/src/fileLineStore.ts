// LineStore adapter: one JSONL file per line per day, mode 0600 (design 02, 4.5).
import { appendFile, mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LineStore, LogEntry } from '@gjetr-live/engine';

const safe = (lineId: string) => lineId.replace(/[^A-Za-z0-9._-]/g, '_');

export function fileLineStore(dir: string): LineStore {
	return {
		async append(entry: LogEntry) {
			const d = join(dir, safe(entry.lineId));
			await mkdir(d, { recursive: true, mode: 0o700 });
			await appendFile(join(d, `${entry.at.slice(0, 10)}.jsonl`), JSON.stringify(entry) + '\n', { mode: 0o600 });
		},
		async read(lineId, opts) {
			const d = join(dir, safe(lineId));
			let files: string[];
			try {
				files = (await readdir(d)).filter((f) => f.endsWith('.jsonl')).sort();
			} catch {
				return [];
			}
			const out: LogEntry[] = [];
			for (let i = files.length - 1; i >= 0; i--) {
				const lines = (await readFile(join(d, files[i]!), 'utf8')).split('\n').filter(Boolean);
				const parsed = lines.flatMap((l) => {
					try {
						return [JSON.parse(l) as LogEntry];
					} catch {
						return [];
					}
				});
				out.unshift(...parsed);
				if (opts?.last && out.length >= opts.last) return out.slice(-opts.last);
			}
			return opts?.last ? out.slice(-opts.last) : out;
		},
	};
}
