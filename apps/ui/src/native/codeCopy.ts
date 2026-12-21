// The copy button on a code block. In Obsidian the renderer adds one itself; here the page does, for every
// block of code its Markdown draws (a reply, a diff, a plan, a Markdown file). Tables have none: a reply's own
// copy button takes them along (Lasse, 2026-12-21).

/** How long the button says that it copied, or that it could not. */
const FEEDBACK_MS = 1500;

/** Draws one of the page's icons in an element. */
type DrawIcon = (el: HTMLElement, icon: string) => void;

/** What a block's button copies: the code as written, without the line break that ends its last line. */
export function codeText(shown: string): string {
	return shown.replace(/\n$/, '');
}

/** Gives each code block under `root` a box that holds still while the code scrolls sideways, and in it the button. */
export function addCodeCopy(root: ParentNode, icon: DrawIcon): void {
	for (const pre of root.querySelectorAll('pre')) {
		if (!codeText(pre.textContent ?? '')) continue;
		const box = document.createElement('div');
		box.className = 'gj-code';
		pre.replaceWith(box);
		box.append(pre, copyButton(pre, icon));
	}
}

function copyButton(pre: HTMLElement, icon: DrawIcon): HTMLElement {
	const button = document.createElement('button');
	button.type = 'button';
	button.className = 'gj-code-copy clickable-icon';
	const show = (name: string, label: string, state = ''): void => {
		icon(button, name);
		button.setAttribute('aria-label', label);
		button.dataset.state = state;
	};
	let timer = 0;
	const say = (name: string, label: string, state: string): void => {
		window.clearTimeout(timer);
		show(name, label, state);
		timer = window.setTimeout(() => show('copy', 'Copy code'), FEEDBACK_MS);
	};
	show('copy', 'Copy code');
	button.addEventListener('click', () => {
		navigator.clipboard.writeText(codeText(pre.textContent ?? '')).then(
			() => say('check', 'Copied', 'copied'),
			() => say('x', "Couldn't copy", 'failed'),
		);
	});
	return button;
}
