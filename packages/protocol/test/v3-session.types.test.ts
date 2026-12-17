// The session schema of protocol 3 (src/v3/session.ts) is the plugin's turn model plus `key` and `cuts`
// (ADR-0009). These checks are made by the typechecker (`npm run check`): when a pin move changes the
// plugin's `Turn` or one of its entries, they fail here, and the schema follows the plugin.
import { describe, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import type { Turn as PluginTurn, TurnEntry as PluginEntry } from '@gjetr-live/plugin/turns';
import type { Entry3, Turn3 } from '../src/v3/session.ts';

type Wire<E> = Omit<E, 'key' | 'cuts'>;
type Of<K extends PluginEntry['kind']> = Extract<PluginEntry, { kind: K }>;
type WireOf<K extends Entry3['kind']> = Wire<Extract<Entry3, { kind: K }>>;
/** The same fields with the same types, written out flat so two declarations compare as one. */
type Norm<T> = { [K in keyof T]: T[K] };

describe('protocol 3 carries the plugin turn model', () => {
	it('has every entry kind the plugin has, and no other', () => {
		expectTypeOf<Entry3['kind']>().toEqualTypeOf<PluginEntry['kind']>();
	});
	it('keeps each entry as the plugin has it', () => {
		expectTypeOf<Norm<WireOf<'text'>>>().toEqualTypeOf<Norm<Of<'text'>>>();
		expectTypeOf<Norm<WireOf<'thinking'>>>().toEqualTypeOf<Norm<Of<'thinking'>>>();
		// A subagent's latest step is the plugin's entry one level down (without its own subagent): compared apart.
		expectTypeOf<Norm<Omit<WireOf<'tool'>, 'subagent'>>>().toEqualTypeOf<Norm<Omit<Of<'tool'>, 'subagent'>>>();
		type Sub3 = NonNullable<WireOf<'tool'>['subagent']>;
		type SubPlugin = NonNullable<Of<'tool'>['subagent']>;
		expectTypeOf<keyof Sub3>().toEqualTypeOf<keyof SubPlugin>();
		expectTypeOf<Norm<Omit<NonNullable<Extract<Sub3['latest'], { kind: 'tool' }>>, never>>>().toEqualTypeOf<Norm<Omit<Extract<NonNullable<SubPlugin['latest']>, { kind: 'tool' }>, 'subagent'>>>();
		expectTypeOf<Norm<WireOf<'steer'>>>().toEqualTypeOf<Norm<Of<'steer'>>>();
		expectTypeOf<Norm<WireOf<'image'>>>().toEqualTypeOf<Norm<Of<'image'>>>();
		expectTypeOf<Norm<WireOf<'compaction'>>>().toEqualTypeOf<Norm<Of<'compaction'>>>();
		expectTypeOf<Norm<WireOf<'notice'>>>().toEqualTypeOf<Norm<Of<'notice'>>>();
		expectTypeOf<Norm<WireOf<'shell'>>>().toEqualTypeOf<Norm<Of<'shell'>>>();
		expectTypeOf<Norm<WireOf<'resume'>>>().toEqualTypeOf<Norm<Of<'resume'>>>();
	});
	it('keeps the turn as the plugin has it, with its number, whether it is live, and the cuts', () => {
		type Head3 = Omit<Turn3, 'entries' | 'n' | 'live' | 'cuts' | 'backgroundRunning' | 'promptImages' | 'failedCalls'>;
		type HeadPlugin = Omit<PluginTurn, 'entries'>;
		expectTypeOf<Norm<Head3>>().toEqualTypeOf<Norm<HeadPlugin>>();
		expectTypeOf<z.infer<typeof import('../src/v3/session.ts').Turn3>['entries'][number]>().toEqualTypeOf<Entry3>();
	});
});
