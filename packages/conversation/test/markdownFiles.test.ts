import { expect, it } from 'vitest';
import { markdownFileReferences, renderMarkdownWithFileLinks } from '../src/markdownFiles.ts';

it('recognizes the same targets for rendering and reading a Markdown file', () => {
	const source = [
		'Read docs/plan.md. Then [the spec](</tmp/Feature spec.md:12-15>).',
		'The path is `file://localhost/tmp/Notes%20%26%20plans.md`.',
		':codex-file-citation{path="/tmp/Review.md#L10-L30" purpose="output"}',
		'[web](https://example.org/elsewhere.md) [obsidian](obsidian://open?file=notes.md)',
		'```',
		'docs/example.md',
		'```',
	].join('\n\n');
	const files = markdownFileReferences(source);
	expect(files.map(({ path, location }) => [path, location])).toEqual([
		['docs/plan.md', ''],
		['/tmp/Feature spec.md', ':12-15'],
		['/tmp/Notes & plans.md', ''],
		['/tmp/Review.md', '#L10-L30'],
	]);
	const rendered: typeof files = [];
	const html = renderMarkdownWithFileLinks(source, (file) => `#preview-${rendered.push(file)}`);
	expect(rendered).toEqual(files);
	expect(html).toContain('<a href="#preview-2">the spec</a>');
	expect(html).toContain('<a href="#preview-4">Review.md</a>');
	expect(html).toContain('<a href="https://example.org/elsewhere.md">web</a>');
});
