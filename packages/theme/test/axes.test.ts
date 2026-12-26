import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AXES, AXIS_DEFAULTS, INK_AXIS_DEFAULTS, settingValues, type Axis } from '../src/axes.ts';

describe('the axes', () => {
	it('have a default, and an auto, that are among their values', () => {
		for (const [name, axis] of Object.entries<Axis>(AXES)) for (const v of [axis.default, ...Object.values(axis.auto ?? {})]) expect(axis.values, name).toContain(v);
	});

	it('auto is the device class’s, and an ink display’s own whatever the device (ADR-0020)', () => {
		expect(AXIS_DEFAULTS).toEqual({ phone: { density: 'standard', shape: 'soft' }, tablet: { density: 'airy', shape: 'round' } });
		expect(INK_AXIS_DEFAULTS).toEqual({ density: 'standard', shape: 'square' });
		expect(AXES.display.auto).toEqual({ phone: 'screen', tablet: 'screen', ink: 'ink' });
	});
});

// The shells keep the settings, each in its own language: a value one of them does not know is a pick it refuses.
describe("the shells' settings take the values of the table", () => {
	const source = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
	const quoted = (text: string | undefined) => [...(text ?? '').matchAll(/"([^"]+)"/g)].map((m) => m[1]);
	const kotlin = source('android/app-phone/src/main/kotlin/no/nyta/gjetrlive/phone/UiPrefs.kt');
	const swift = source('ios/Core/Sources/ShellPrefs.swift');
	// The fonts are left out: their choices are generated for both (fonts.ts).
	const settings = Object.values<Axis>(AXES).filter((a) => a.setting && !a.setting.startsWith('font'));

	it.each(settings.map((a) => [a.setting!, settingValues(a)] as const))('%s', (setting, values) => {
		const pick = new RegExp(`"${setting}" -> wire<(\\w+)>`).exec(kotlin)?.[1];
		expect(quoted(new RegExp(`enum class ${pick}\\(val wire: String\\) \\{([^}]*)\\}`).exec(kotlin)?.[1])).toEqual(values);
		expect(quoted(new RegExp(`"${setting}": \\[([^\\]]*)\\]`).exec(swift)?.[1])).toEqual(values);
	});
});
