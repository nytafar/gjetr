import { describe, expect, it } from 'vitest';
import { codeText } from './codeCopy';

describe('the copy button on a code block', () => {
	it('copies the code as written, without the line break Markdown ends it with', () => {
		expect(codeText('npm test\n')).toBe('npm test');
		expect(codeText('  a\n\n\tb  \n\n')).toBe('  a\n\n\tb  \n');
		expect(codeText('\n')).toBe('');
	});
});
