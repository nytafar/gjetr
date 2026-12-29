// The files a session's turns name, for its page to show: a Markdown file they link to, read on the agent's
// machine, and an image of the transcript (ADR-0018). Only what the turns name is read, so a request reaches no
// other file, and no other part of the transcript.
import { posix } from 'node:path';
import type { HerdrState } from '@gjetr/herdr';
import type { Turn3 } from '@gjetr/protocol/v3';
import { markdownFileReferences } from '@gjetr/conversation';
import { refused, type Refused } from './agent.ts';
import { turnsOf, type Session, type SessionSources } from './held.ts';

export const TOO_LARGE = refused('file-too-large', 'The file is too large to preview.');

/** An entry's Markdown as the page shows it: its words, or its plan (Claude's ExitPlanMode). */
const markdownOf = (e: Turn3['entries'][number]): string | null =>
	e.kind === 'text' ? e.text : e.kind === 'tool' && e.name.toLowerCase() === 'exitplanmode' && typeof e.input.plan === 'string' ? e.input.plan : null;

/** The Markdown file the session links to as `reference`. */
export async function linkedMarkdown(d: { herdr: HerdrState; request: SessionSources['request'] }, s: Session, reference: string): Promise<{ name: string; text: string } | Refused> {
	const linked = turnsOf(s).some((turn) => turn.entries.some((e) => {
		const text = markdownOf(e);
		return text !== null && /\.md/i.test(text) && markdownFileReferences(text).some((file) => file.path === reference);
	}));
	if (!linked) return refused('unlinked-file', 'This file is no longer linked from the session.');
	const cwd = s.conv?.facts.cwd || d.herdr.terminal(s.target.addr)?.cwd || '';
	if (!posix.isAbsolute(reference) && !posix.isAbsolute(cwd)) return refused('file-unavailable', 'The session’s working directory is unavailable.');
	const path = posix.isAbsolute(reference) ? reference : posix.resolve(cwd, reference);
	const machine = s.target.via === 'transcript' ? s.target.machine : null;
	let file;
	try {
		file = await d.request<{ text: string; last: number; lines: number }>('file.read', { path, offset: 1, ...(machine ? { on: machine } : {}) }, { timeoutMs: 12_000 });
	} catch (e) {
		const { kind, message } = (e ?? {}) as { kind?: string; message?: string };
		if (kind === 'not_found') return refused('file-not-found', 'The file could not be found.');
		if (kind === 'invalid_params' && / is over \d+ MB$/.test(message ?? '')) return TOO_LARGE;
		return refused('file-unavailable', 'The file could not be read from the agent’s machine.');
	}
	if (typeof file?.text !== 'string') return refused('file-unavailable', 'The file could not be read.');
	return file.last < file.lines ? TOO_LARGE : { name: posix.basename(path), text: file.text };
}

/** The most of a command's output that is read: its last lines, and of those the last characters. */
const END_LINES = 400;
const END_CHARS = 64_000;
// oxlint-disable-next-line no-control-regex -- a terminal's own colours are what is taken out
const STYLES = /\x1b\[[0-?]*[ -/]*[@-~]/g;

/** The end of a file on `machine` as text, a progress line as it reads last. */
export async function endOfFile(request: SessionSources['request'], machine: string | null, path: string): Promise<{ text: string } | { problem: string }> {
	const read = (offset: number, limit: number): Promise<{ text?: unknown; lines?: unknown }> =>
		request('file.read', { path, offset, limit, ...(machine ? { on: machine } : {}) }, { timeoutMs: 12_000 });
	try {
		const lines = Number((await read(1, 1)).lines) || 0;
		if (lines === 0) return { text: '' };
		const { text } = await read(Math.max(1, lines - END_LINES + 1), END_LINES);
		if (typeof text !== 'string') return { problem: 'The output could not be read.' };
		return { text: text.replace(STYLES, '').split('\n').map((l) => l.replace(/\r$/, '').split('\r').at(-1)!).join('\n').trimEnd().slice(-END_CHARS) };
	} catch (e) {
		const { kind, message } = (e ?? {}) as { kind?: string; message?: string };
		if (kind === 'not_found') return { problem: 'The output is no longer there.' };
		return { problem: / is over \d+ MB$/.test(message ?? '') ? 'The output is too large to show.' : 'The output could not be read from the agent’s machine.' };
	}
}

/** Image `index` of a transcript record. */
export async function namedImage(s: Session, record: string, index: number): Promise<{ mediaType: string; data: string } | Refused> {
	if (!s.conv?.readImage) return refused('unsupported', 'This session’s images cannot be read.');
	const image = await s.conv.readImage(record, index);
	if (image === 'unnamed') return refused('image-not-found', 'The session has no such image.');
	if (!image) return refused('image-not-found', 'The image could not be read from the transcript.');
	const mediaType = image.mediaType || sniffedImageType(image.data);
	return mediaType ? { mediaType, data: image.data } : refused('image-not-found', 'The image is of no known type.');
}

/** An image's type by how its base64 starts, for one the transcript gave none: the types a shell serves. */
function sniffedImageType(base64: string): string | null {
	if (base64.startsWith('iVBORw0KGgo')) return 'image/png';
	if (base64.startsWith('/9j/')) return 'image/jpeg';
	if (base64.startsWith('R0lGOD')) return 'image/gif';
	if (base64.startsWith('UklGR')) return 'image/webp';
	return null;
}
