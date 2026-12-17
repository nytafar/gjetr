// The host's own theme (ADR-0016, "current Omarchy theme"): feature `theme`. On a host that runs Omarchy, its
// current theme's colors.toml is read and derived by packages/theme (`fromOmarchy`, `deriveAll`), the same
// derivation the themes in the repo get, and the finished tables go to each link as `host.theme`: right after
// welcome, and again when the theme changes. A host without Omarchy (no colors.toml) sends nothing.
import { readFileSync, watch, type FSWatcher } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Features } from '@gjetr-live/engine';
import { HostTheme, type HostMessage } from '@gjetr-live/protocol';
import { HOST_THEME, deriveAll, fromOmarchy, parseColorsToml } from '@gjetr-live/theme';

/** Where Omarchy keeps what is current: `theme/colors.toml` and `theme.name`. */
export const OMARCHY_CURRENT = join(homedir(), '.local/state/omarchy/current');

/** A colors.toml past this is not one. */
const MAX_TOML_BYTES = 64 * 1024;

export type HostThemeBody = Omit<Extract<HostMessage, { t: 'host.theme' }>, 'v' | 't'>;

type Log = (level: 'info' | 'warn', msg: string) => void;

/** `ristretto` → `Ristretto`, `tokyo-night` → `Tokyo Night`: the name as the picker shows it. */
export function themeName(raw: string): string {
	const clean = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80);
	return clean
		.split(/[-_\s]+/)
		.filter(Boolean)
		.map((w) => w[0]!.toUpperCase() + w.slice(1))
		.join(' ');
}

const read = (file: string): string | null => {
	try {
		return readFileSync(file, 'utf8');
	} catch {
		return null;
	}
};

/**
 * The current Omarchy theme, derived: its name and each mode it has (and OLED black over a dark one), without
 * the derivation's `moved` list. Null when there is no colors.toml (not Omarchy) or it is not a usable one.
 */
export function readOmarchyTheme(dir: string = OMARCHY_CURRENT, log: Log = () => {}): HostThemeBody | null {
	const toml = read(join(dir, 'theme', 'colors.toml'));
	if (toml === null) return null;
	if (toml.length > MAX_TOML_BYTES) {
		log('warn', 'theme: colors.toml is too large to be one; not sent');
		return null;
	}
	const name = themeName(read(join(dir, 'theme.name')) ?? '') || 'Omarchy';
	try {
		const modes = deriveAll(fromOmarchy(HOST_THEME, name, parseColorsToml(toml))).map(({ moved: _moved, ...d }) => d);
		const body = { name, modes };
		// What goes out is what the phone checks: a table that would not pass there is not sent.
		const ok = HostTheme.safeParse({ v: 1, t: 'host.theme', ...body });
		if (!ok.success) {
			log('warn', `theme: ${name} does not make a theme the phone takes: ${ok.error.issues[0]?.message ?? 'invalid'}`);
			return null;
		}
		return body;
	} catch (e) {
		log('warn', `theme: ${name}: ${e instanceof Error ? e.message : String(e)}`);
		return null;
	}
}

/**
 * Feature `theme`. Omarchy swaps the whole `theme` folder when the theme changes, so both the folder above it and
 * the theme folder are watched (the latter armed again after a swap), with a slow look as well for a watch that
 * misses. [refresh] reads now (a test, or a signal).
 */
export function hostThemeFeatures(o: { dir?: string; log?: Log; pollMs?: number; watch?: boolean } = {}): Features & { refresh(): void; close(): void } {
	const dir = o.dir ?? OMARCHY_CURRENT;
	const log = o.log ?? (() => {});
	let current = readOmarchyTheme(dir, log);
	let sent = JSON.stringify(current);
	const sinks = new Set<(b: HostThemeBody) => void>();
	const refresh = () => {
		const next = readOmarchyTheme(dir, log);
		const json = JSON.stringify(next);
		if (json === sent) return;
		sent = json;
		current = next;
		if (next) {
			log('info', `theme: ${next.name}`);
			for (const s of sinks) s(next);
		}
	};
	let timer: ReturnType<typeof setTimeout> | null = null;
	const soon = () => {
		if (timer) clearTimeout(timer);
		timer = setTimeout(() => {
			timer = null;
			arm();
			refresh();
		}, 300);
	};
	let top: FSWatcher | null = null;
	let inner: FSWatcher | null = null;
	const tryWatch = (path: string): FSWatcher | null => {
		try {
			const w = watch(path, { persistent: false }, soon);
			w.on('error', () => w.close());
			return w;
		} catch {
			return null;
		}
	};
	function arm() {
		if (o.watch === false) return;
		top ??= tryWatch(dir);
		inner?.close();
		inner = tryWatch(join(dir, 'theme'));
	}
	arm();
	const poll = setInterval(refresh, o.pollMs ?? 60_000);
	poll.unref?.();
	return {
		offered: () => ['theme'],
		open(link) {
			if (!link.features.has('theme')) return { message() {}, binary() {}, close() {} };
			const send = (b: HostThemeBody) => link.send({ t: 'host.theme', ...b });
			if (current) send(current);
			sinks.add(send);
			return { message() {}, binary() {}, close: () => void sinks.delete(send) };
		},
		refresh,
		close() {
			clearInterval(poll);
			if (timer) clearTimeout(timer);
			top?.close();
			inner?.close();
			sinks.clear();
		},
	};
}
