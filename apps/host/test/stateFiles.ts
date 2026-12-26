// What a host writes to its two files of prompts, write by write, as the disk has it: for tests that hold the
// files' contents and their order. A test file turns it on with
//   vi.mock('node:fs', async (real) => (await import('./stateFiles.ts')).recorded(await real()));
import type * as Fs from 'node:fs';
import { basename, dirname } from 'node:path';

const LEDGER = 'sent-prompts.json';
const QUEUE = 'prompt-queue.json';
/** A kept text longer than this is told by its start and its length; its hash is beside it. */
const SHOWN = 120;

interface Write {
	dir: string;
	file: string;
	text: string;
}
let writes: Write[] = [];

/** `node:fs`, with each of the two files noted when it is moved into place. */
export function recorded(fs: typeof Fs): typeof Fs {
	return {
		...fs,
		renameSync(from, to) {
			fs.renameSync(from, to);
			const file = basename(String(to));
			if (file === LEDGER || file === QUEUE) writes.push({ dir: dirname(String(to)), file, text: fs.readFileSync(to, 'utf8') });
		},
	};
}

export const forgetFiles = (): void => void (writes = []);

/** Both files as they were after each write, oldest first: what a host that stopped there leaves behind. */
export function moments(): Array<Record<string, string>> {
	const disk: Record<string, string> = {};
	return writes.map((w) => ({ ...Object.assign(disk, { [w.file]: w.text }) }));
}

/** The writes as text: of `sent-prompts.json` its ids in order and the entries that changed, each as it is in the file. */
export function filesWritten(): string {
	const before = new Map<string, Set<string>>();
	return writes.map(({ dir, file, text }) => {
		if (file === QUEUE) return `${file} ${text}`;
		const { v, sent, starts, ...more } = JSON.parse(text) as { v: number; sent: Array<{ promptId: string; text: string }>; starts: Array<{ startId: string }> };
		if (JSON.stringify({ v, sent, starts }) !== text || Object.keys(more).length) throw new Error(`${file} has another shape: ${text}`);
		const had = before.get(dir) ?? new Set<string>();
		const now = new Set([...sent, ...starts].map((e) => JSON.stringify(e)));
		before.set(dir, now);
		const changed = [...sent.filter((e) => !had.has(JSON.stringify(e))).map((e) => (e.text.length > SHOWN ? { ...e, text: `${e.text.slice(0, SHOWN)} (${e.text.length})` } : e)), ...starts.filter((s) => !had.has(JSON.stringify(s)))];
		return [`${file} v${v} [${sent.map((e) => e.promptId).join(' ')}]${starts.length ? ` starts [${starts.map((s) => s.startId).join(' ')}]` : ''}`, ...changed.map((e) => `  ${JSON.stringify(e)}`)].join('\n');
	}).join('\n');
}
