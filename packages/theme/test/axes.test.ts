import { describe, expect, it } from 'vitest';
import { AXES, AXIS_DEFAULTS, INK_AXIS_DEFAULTS, type Axis } from '../src/axes.ts';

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
