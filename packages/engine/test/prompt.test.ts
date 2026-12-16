import { describe, expect, it } from 'vitest';
import { languageName, promptVars, renderPrompt } from '../src/prompt.ts';

describe('renderPrompt', () => {
	it('fills {{name}}, capitalises {{Name}}, and leaves unknown names as written', () => {
		const vars = { user: 'the user', language: 'English', line: 'api' };
		expect(renderPrompt('{{User}} called {{line}}; speak {{language}} to {{user}}. {{nope}}', vars)).toBe('The user called api; speak English to the user. {{nope}}');
	});
});

describe('promptVars', () => {
	it('says "the user" without a name, and names the language in English', () => {
		expect(promptVars(undefined, 'en')).toEqual({ user: 'the user', language: 'English' });
		expect(promptVars({ name: '  ' }, 'nb')).toEqual({ user: 'the user', language: 'Norwegian Bokmål' });
		expect(promptVars({ name: 'Kari' }, 'pt-BR')).toEqual({ user: 'Kari', language: 'Brazilian Portuguese' });
	});

	it('keeps a code it cannot name', () => {
		expect(languageName('not a code')).toBe('not a code');
	});
});
