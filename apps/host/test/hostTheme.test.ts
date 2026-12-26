// The host's own theme (ADR-0016): Omarchy's current colors.toml, derived and sent as host.theme.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HostTheme } from '@gjetr/protocol';
import type { FeatureLink } from '@gjetr/engine';
import { themeName } from '@gjetr/theme';
import { hostThemeFeatures, readOmarchyTheme } from '../src/theme/hostTheme.ts';

/** Omarchy's Ristretto. */
const RISTRETTO = `
accent = "#f38d70"
background = "#2c2525"
foreground = "#e6d9db"
muted = "#948a8b"
red = "#fd6883"
yellow = "#f9cc6c"
green = "#adda78"
blue = "#f38d70"
magenta = "#a8a9eb"
cyan = "#85dacc"
`;

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** An Omarchy `current` folder: theme/colors.toml and theme.name. */
function current(toml: string | null, name?: string): string {
	const dir = mkdtempSync(join(tmpdir(), 'gj-omarchy-'));
	dirs.push(dir);
	mkdirSync(join(dir, 'theme'));
	if (toml !== null) writeFileSync(join(dir, 'theme', 'colors.toml'), toml);
	if (name !== undefined) writeFileSync(join(dir, 'theme.name'), name);
	return dir;
}

function fakeLink() {
	const sent: unknown[] = [];
	const link: FeatureLink = { device: { id: 'p', kind: 'phone', name: 'p' }, send: (b) => void sent.push(b), sendBinary() {}, sub() {}, end() {}, rep() {} };
	return { link, sent };
}

describe('the host’s theme', () => {
	it('reads the current theme, derived, as a message the phone takes', () => {
		const t = readOmarchyTheme(current(RISTRETTO, 'ristretto\n'));
		expect(t?.name).toBe('Ristretto');
		expect(t?.modes.map((m) => `${m.theme}/${m.mode}/${m.oled}`)).toEqual(['omarchy/dark/false', 'omarchy/dark/true']);
		// Our own Ristretto, not the palette's ground.
		expect(t?.modes[0]?.colors.surface).toBe('#271e1b');
		expect(t?.modes[0]?.ansi).toHaveLength(16);
		expect(t?.modes[0]).not.toHaveProperty('moved');
		expect(HostTheme.safeParse({ v: 1, t: 'host.theme', ...t }).success).toBe(true);
	});

	it('a light theme has its light mode only', () => {
		const t = readOmarchyTheme(current(`mode = "light"\nbackground = "#faf9f5"\nforeground = "#141413"\naccent = "#d97757"\nred = "#b3402e"\nyellow = "#b7791f"\ngreen = "#788c5d"\nblue = "#6a9bcc"\n`, 'paper'));
		expect(t?.modes.map((m) => m.mode)).toEqual(['light']);
	});

	it('sends nothing from a host without Omarchy, or from a colors.toml it cannot use', () => {
		expect(readOmarchyTheme(join(tmpdir(), 'gj-no-such-omarchy'))).toBeNull();
		expect(readOmarchyTheme(current(null, 'x'))).toBeNull();
		const warnings: string[] = [];
		expect(readOmarchyTheme(current('background = "red"\nforeground = "#ffffff"\n', 'x'), (_, m) => warnings.push(m))).toBeNull();
		expect(warnings[0]).toMatch(/background/);
		expect(readOmarchyTheme(current(`${RISTRETTO}${'#'.repeat(70_000)}`, 'big'))).toBeNull();
		// No name: the theme is still offered, as Omarchy's.
		expect(readOmarchyTheme(current(RISTRETTO))?.name).toBe('Omarchy');
	});

	it('names a theme as the picker shows it, without control characters', () => {
		expect(themeName('tokyo-night')).toBe('Tokyo Night');
		expect(themeName('matte_black\n')).toBe('Matte Black');
		expect(themeName('a\u0007b')).toBe('Ab');
	});

	it('sends it to a link right away and again when it changes, until the link goes', () => {
		const dir = current(RISTRETTO, 'ristretto');
		const f = hostThemeFeatures({ dir, watch: false });
		try {
			const a = fakeLink();
			const sa = f.open(a.link);
			expect(a.sent).toHaveLength(1);
			expect(a.sent[0]).toMatchObject({ t: 'host.theme', name: 'Ristretto' });
			// The same theme read again is not sent again.
			f.refresh();
			expect(a.sent).toHaveLength(1);
			writeFileSync(join(dir, 'theme', 'colors.toml'), RISTRETTO.replace('#2c2525', '#202020'));
			writeFileSync(join(dir, 'theme.name'), 'other');
			f.refresh();
			expect(a.sent).toHaveLength(2);
			expect(a.sent[1]).toMatchObject({ name: 'Other' });
			// Gone (no longer Omarchy): nothing is sent; the phone keeps the last.
			rmSync(join(dir, 'theme', 'colors.toml'));
			f.refresh();
			expect(a.sent).toHaveLength(2);
			sa.close();
			writeFileSync(join(dir, 'theme', 'colors.toml'), RISTRETTO);
			f.refresh();
			expect(a.sent).toHaveLength(2);
		} finally {
			f.close();
		}
	});
});
