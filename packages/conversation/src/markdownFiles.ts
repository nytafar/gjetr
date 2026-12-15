import { Marked, type Token, type Tokens } from 'marked';

export interface MarkdownFileReference {
	reference: string;
	path: string;
	location: string;
}

const markdown = new Marked({ gfm: true, breaks: false });
const ending = /\.md((?::\d+(?::\d+)?(?:-\d+(?::\d+)?)?|#L\d+(?:-L?\d+)?)?)$/i;
const maxReferenceLength = 4096;

function destination(reference: string, decode: boolean): MarkdownFileReference | null {
	if (reference.length > maxReferenceLength || /[\x00-\x1f\x7f]/.test(reference)) return null;
	let path = reference;
	if (/^file:/i.test(path)) {
		const local = /^file:\/\/(?:localhost)?(\/[^/].*)$/i.exec(path);
		if (!local) return null;
		path = local[1]!;
		decode = true;
	}
	if (path.startsWith('//') || /^[a-z][a-z\d+.-]*:/i.test(path) && !/^[^/]+\.md:/i.test(path)) return null;
	const location = ending.exec(path)?.[1] || '';
	if (location) path = path.slice(0, -location.length);
	if (decode) {
		try { path = decodeURIComponent(path); } catch { return null; }
	}
	if (!/\.md$/i.test(path) || /[\x00-\x1f\x7f\\]/.test(path) || path.startsWith('//')) return null;
	return { reference, path, location };
}

const textToken = (text: string): Tokens.Text => ({ type: 'text', raw: text, text });
const linkToken = (href: string, label: Token[]): Tokens.Link => ({
	type: 'link', raw: '', href, title: null, text: '', tokens: label,
});

/** The same Markdown grammar supplies the links on the phone and validates reads on the host. */
function parse(markdownText: string, link?: (file: MarkdownFileReference) => string) {
	const tokens = markdown.lexer(markdownText);
	const references: MarkdownFileReference[] = [];
	const insideLink = new Set<Token>();
	const record = (file: MarkdownFileReference) => {
		references.push(file);
		return link?.(file);
	};
	const textWithFiles = (token: Tokens.Text) => {
		const pattern = /:codex-file-citation\{([^{}\r\n]*)\}|(?:^|[\s<("'«])([^\s<>()"'\x60\[\]{}]+?\.md(?::\d+(?::\d+)?(?:-\d+(?::\d+)?)?|#L\d+(?:-L?\d+)?)?)(?=$|[\s<>()"'\x60\[\]{}!?»]|[.,;:](?=$|\s))/gi;
		const parts: Token[] = [];
		let written = 0;
		for (const match of token.text.matchAll(pattern)) {
			const directive = match[1];
			const path = directive !== undefined
				? /(?:^|\s)path=(?:"((?:[^"\\]|\\.)*)"|([^\s"]+))/.exec(directive)
				: null;
			const reference = path?.[1]?.replace(/\\(["\\])/g, '$1') ?? path?.[2] ?? match[2];
			const file = reference === undefined ? null : destination(reference, directive !== undefined);
			if (!file) continue;
			const href = record(file);
			if (href === undefined) continue;
			const start = match.index + (directive === undefined ? match[0].length - reference!.length : 0);
			parts.push(textToken(token.text.slice(written, start)), linkToken(href, [textToken(directive === undefined ? reference! : file.path.split('/').at(-1)!)]));
			written = match.index + match[0].length;
		}
		if (parts.length) token.tokens = [...parts, textToken(token.text.slice(written))];
	};
	// Gather before editing: the walk must never revisit labels we just inserted.
	const inline: Token[] = [];
	markdown.walkTokens(tokens, (token) => {
		if (insideLink.has(token)) return;
		if (token.type === 'link') markdown.walkTokens((token as Tokens.Link).tokens, (child) => { insideLink.add(child); });
		inline.push(token);
	});
	for (const token of inline) {
		if (token.type === 'link' || token.type === 'codespan') {
			const isLink = token.type === 'link';
			const reference = isLink ? (token as Tokens.Link).href : (token as Tokens.Codespan).text;
			const file = destination(reference, isLink);
			if (!file) continue;
			const href = record(file);
			if (href === undefined) continue;
			if (isLink) (token as Tokens.Link).href = href;
			else {
				const code = { ...token } as Tokens.Codespan;
				Object.assign(token, linkToken(href, [code]));
			}
		} else if (token.type === 'text') {
			const text = token as Tokens.Text;
			if (!text.tokens && !text.escaped) textWithFiles(text);
		}
	}
	return { tokens, references };
}

export function markdownFileReferences(text: string): MarkdownFileReference[] {
	return parse(text).references;
}

export function renderMarkdownWithFileLinks(text: string, link: (file: MarkdownFileReference) => string): string {
	return markdown.parser(parse(text, link).tokens);
}
