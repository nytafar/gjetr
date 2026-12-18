// `gjetr-live cos init <folder>` (design 09, ADR-0002): makes a harness folder for a Chief of Staff
// from the repo's template, trusts it in Codex, records it as this host's CoS, and starts it as a
// managed Codex in herdr. Files that are already there are left as they are: the folder is the user's.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { languageName } from '@gjetr-live/engine';
import type { AppServer } from '@gjetr-live/codex';
import type { HostConfig } from './config.ts';
import { assetPath } from './assets.ts';
import { readCosState, writeCosState } from './session/cosSession.ts';

export const cosTemplate = (): string => assetPath('harness/cos/');
/** The voice's name when none is given. */
export const DEFAULT_COS_NAME = 'Gjetr';

export interface CosInitOptions {
	folder: string;
	name?: string;
	language: string;
	cos: HostConfig['cos'];
	/** The host's CoS state file. */
	stateFile: string;
	template?: string;
}

function files(dir: string): string[] {
	const out: string[] = [];
	for (const e of readdirSync(dir)) {
		const p = join(dir, e);
		if (statSync(p).isDirectory()) out.push(...files(p));
		else out.push(p);
	}
	return out.sort();
}

/** The template's placeholders, filled; a settings line whose value is empty is left out. */
export function renderTemplate(text: string, vars: Record<string, string>): string {
	const filled = text.replace(/\{\{(\w+)\}\}/g, (m, k: string) => (k in vars ? vars[k]! : m));
	return filled
		.split('\n')
		.filter((l) => !/^\w+ = ""$/.test(l))
		.join('\n')
		.replace(/\n{3,}/g, '\n\n')
		.replace(/\s+$/, '\n');
}

/** Writes the harness folder. Returns what it wrote and what it left. */
export function writeHarness(o: CosInitOptions): { folder: string; written: string[]; kept: string[] } {
	const folder = resolve(o.folder);
	const template = o.template ?? cosTemplate();
	const vars: Record<string, string> = {
		name: o.name?.trim() || DEFAULT_COS_NAME,
		language: languageName(o.language),
		model: o.cos.model ?? '',
		effort: o.cos.effort ?? '',
		service_tier: o.cos.serviceTier ? `service_tier = "${o.cos.serviceTier}"` : '',
	};
	const written: string[] = [];
	const kept: string[] = [];
	mkdirSync(folder, { recursive: true });
	for (const src of files(template)) {
		const rel = relative(template, src);
		const dest = join(folder, rel);
		if (existsSync(dest)) {
			kept.push(rel);
			continue;
		}
		mkdirSync(dirname(dest), { recursive: true });
		writeFileSync(dest, renderTemplate(readFileSync(src, 'utf8'), vars));
		written.push(rel);
	}
	// The host's CoS is this folder now; its thread carries over only for the same folder.
	const had = readCosState(o.stateFile);
	writeCosState(o.stateFile, { cwd: folder, name: o.name?.trim() || 'cos', ...(had?.cwd === folder && had.threadId ? { threadId: had.threadId } : {}) });
	return { folder, written, kept };
}

/** The line to add to Codex's config by hand when Codex would not write it. */
export function trustLine(folder: string): string {
	return `[projects.${JSON.stringify(folder)}]\ntrust_level = "trusted"`;
}

/**
 * Trusts the folder through Codex's own config write (`config/value/write`, upsert under
 * `projects`): Codex keeps the rest of its config as it was. Returns null, or why it could not.
 */
export async function trustFolder(as: AppServer, folder: string): Promise<string | null> {
	try {
		await as.request('config/value/write', { keyPath: 'projects', mergeStrategy: 'upsert', value: { [folder]: { trust_level: 'trusted' } } }, { timeoutMs: 10_000 });
		const r = await as.request<{ config?: { projects?: Record<string, { trust_level?: string }> } }>('config/read', { cwd: folder }, { timeoutMs: 10_000 });
		return r?.config?.projects?.[folder]?.trust_level === 'trusted' ? null : 'Codex did not report the folder as trusted';
	} catch (e) {
		return e instanceof Error ? e.message : String(e);
	}
}
