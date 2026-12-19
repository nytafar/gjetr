// Files the host reads from the repo at run time: the prompts, the CoS harness, the hook and statusline
// scripts, and the fake host's fixtures. Paths are repo-relative ('prompts/voice.md').
//
// From source they are read where they are. A standalone executable has no repo beside it: it carries the
// same files as one pack (scripts/pack-assets.mjs) and calls useAssetPack() before it imports anything that
// reads them. The pack is unpacked once into the cache, in a folder named by its hash, so a second start
// finds it there and the files stay ordinary files (the transcript readers open and tail them by path).
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
let root = SOURCE_ROOT;
/** Set by useAssetPack: this process is a standalone executable. */
let standalone = false;

/** The repo root, or where the executable's pack is unpacked. */
export function assetRoot(): string {
	return root;
}

export function assetPath(rel: string): string {
	return join(root, rel);
}

export interface PackEntry {
	path: string;
	size: number;
	mode: number;
}

/** Pack layout: u32 LE header length, the header (JSON PackEntry[]), then each file's bytes in order. */
export function readPack(pack: Uint8Array): Array<PackEntry & { data: Uint8Array }> {
	const view = new DataView(pack.buffer, pack.byteOffset, pack.byteLength);
	const headerLen = view.getUint32(0, true);
	const entries = JSON.parse(new TextDecoder().decode(pack.subarray(4, 4 + headerLen))) as PackEntry[];
	let at = 4 + headerLen;
	return entries.map((e) => {
		const data = pack.subarray(at, at + e.size);
		at += e.size;
		return { ...e, data };
	});
}

/**
 * Unpacks `pack` under `cacheDir` (once per pack content) and reads the assets from there from now on.
 * Returns the folder. A half-written folder never stands: it is written beside and renamed into place.
 */
export function useAssetPack(pack: Uint8Array, cacheDir: string): string {
	const hash = createHash('sha256').update(pack).digest('hex').slice(0, 16);
	const dir = join(cacheDir, 'assets', hash);
	if (!existsSync(join(dir, '.complete'))) {
		const tmp = `${dir}.tmp-${process.pid}`;
		rmSync(tmp, { recursive: true, force: true });
		for (const e of readPack(pack)) {
			const p = join(tmp, e.path);
			mkdirSync(dirname(p), { recursive: true });
			writeFileSync(p, e.data);
			chmodSync(p, e.mode);
		}
		writeFileSync(join(tmp, '.complete'), hash + '\n');
		try {
			renameSync(tmp, dir);
		} catch {
			// Another start unpacked the same pack first: use that one.
			rmSync(tmp, { recursive: true, force: true });
			if (!existsSync(join(dir, '.complete'))) throw new Error(`could not unpack the host's files into ${dir}`);
		}
	}
	root = dir.endsWith('/') ? dir : dir + '/';
	standalone = true;
	return root;
}

/** How to run this host's own CLI again: the executable alone, or the runtime with the bin script. */
export function selfCommand(): string[] {
	if (standalone) return [process.execPath];
	// Bun as gjetr.mjs starts it: no .env or bunfig.toml from the folder it is called in.
	const bun = typeof process.versions.bun === 'string' ? ['--no-env-file', '--config=/dev/null'] : [];
	return [process.execPath, ...bun, join(SOURCE_ROOT, 'apps/host/bin/gjetr.mjs')];
}
