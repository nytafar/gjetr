// The ledger's store port (design 10, 4) as one text file: mode 0600, written to a temp file and renamed.
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { UsageStore } from '@gjetr-live/usage';

let seq = 0;

export function textFile(path: string): UsageStore {
	return {
		async load() {
			try {
				return await readFile(path, 'utf8');
			} catch (e) {
				if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
				throw e;
			}
		},
		async save(text) {
			await mkdir(dirname(path), { recursive: true, mode: 0o700 });
			const tmp = `${path}.${process.pid}.${++seq}.tmp`;
			await writeFile(tmp, text, { mode: 0o600 });
			await chmod(tmp, 0o600);
			await rename(tmp, path);
		},
	};
}
