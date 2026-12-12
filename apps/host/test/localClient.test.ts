import { describe, expect, it } from 'vitest';
import { localClient } from '../src/localClient.ts';

const built = () => '/bin/gjetr-live-local';
const missing = () => null;

describe('gjetr-live local picks a client', () => {
	it('runs the Rust client by default, with the arguments as given', () => {
		const l = localClient(['--name', 'desk'], 'rust', {}, built);
		expect(l).toMatchObject({ client: 'rust', command: '/bin/gjetr-live-local', args: ['--name', 'desk'] });
	});
	it('runs Electron with --electron or when configured', () => {
		expect(localClient(['--electron'], 'rust', {}, built).client).toBe('electron');
		expect(localClient([], 'electron', {}, built).client).toBe('electron');
		expect(localClient(['--rust'], 'electron', {}, built).client).toBe('rust');
	});
	it('runs Electron for its own flags (the simulated phone)', () => {
		const l = localClient(['--sim', '--fake-audio', 'x.wav'], 'rust', {}, built);
		expect(l.client).toBe('electron');
		expect(l.args.slice(1)).toEqual(['--sim', '--fake-audio', 'x.wav']);
	});
	it('falls back to Electron with a note when Rust is not built, unless --rust was asked for', () => {
		const l = localClient([], 'rust', {}, missing);
		expect(l.client).toBe('electron');
		expect(l.note).toMatch(/not built/);
		expect(() => localClient(['--rust'], 'rust', {}, missing)).toThrow(/not built/);
	});
});
