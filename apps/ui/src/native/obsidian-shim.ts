// Stand-in for the `obsidian` module (esbuild alias), covering only what the plugin's native view calls.
// Written from Obsidian's public typings; no Obsidian code is copied. Each export says how real it is.
/* eslint-disable @typescript-eslint/no-explicit-any */
import DOMPurify from 'dompurify';
import { createElement } from 'lucide';
import { marked } from 'marked';
// Not the package's index: that brings the wire's schemas, and with them all of zod, into the page.
import { renderMarkdownWithFileLinks, type MarkdownFileReference } from '@gjetr/conversation/markdown-files';
// Only the icons the plugin's source and ours name (build.mjs, `gjetr:icons`), not all of Lucide.
import { icons } from 'gjetr:icons';
import { addCodeCopy } from './codeCopy';

// -- Component: real (the lifecycle the plugin hangs listeners and rendered Markdown on) ----------
export class Component {
	private loaded = false;
	private readonly teardowns: (() => void)[] = [];
	private readonly children: Component[] = [];
	load(): void {
		if (this.loaded) return;
		this.loaded = true;
		this.onload();
		for (const child of [...this.children]) child.load();
	}
	onload(): void {}
	unload(): void {
		if (!this.loaded) return;
		this.loaded = false;
		for (const child of this.children.splice(0)) child.unload();
		for (const off of this.teardowns.splice(0).reverse()) off();
		this.onunload();
	}
	onunload(): void {}
	addChild<T extends Component>(child: T): T {
		this.children.push(child);
		if (this.loaded) child.load();
		return child;
	}
	removeChild<T extends Component>(child: T): T {
		const at = this.children.indexOf(child);
		if (at >= 0) this.children.splice(at, 1);
		child.unload();
		return child;
	}
	register(cb: () => void): void {
		this.teardowns.push(cb);
	}
	registerEvent(ref: { off?: () => void } | undefined): void {
		if (ref?.off) this.register(() => ref.off!());
	}
	registerDomEvent(el: EventTarget, type: string, handler: (ev: any) => void, options?: boolean | AddEventListenerOptions): void {
		el.addEventListener(type, handler, options);
		this.register(() => el.removeEventListener(type, handler, options));
	}
	registerInterval(id: number): number {
		this.register(() => clearInterval(id));
		return id;
	}
}

// -- Platform: a phone ----------------------------------------------------------------------------
export const Platform = {
	isMobile: true,
	isMobileApp: true,
	isPhone: true,
	isTablet: false,
	isDesktop: false,
	isDesktopApp: false,
	isAndroidApp: true,
	isIosApp: false,
	isMacOS: false,
	isWin: false,
	isLinux: false,
	isSafari: false,
};

export const Keymap = {
	isModEvent(ev?: { ctrlKey?: boolean; metaKey?: boolean } | null): boolean {
		return Boolean(ev?.ctrlKey || ev?.metaKey);
	},
	isModifier(ev: KeyboardEvent | MouseEvent, mod: string): boolean {
		return mod === 'Mod' ? ev.ctrlKey || ev.metaKey : mod === 'Shift' ? ev.shiftKey : mod === 'Alt' ? ev.altKey : false;
	},
};

// -- Icons: real. Obsidian's icon ids are Lucide names, drawn here from the `lucide` package -------
const customIcons = new Map<string, string>();

export function addIcon(id: string, svgContent: string): void {
	customIcons.set(id, svgContent);
}

export function setIcon(el: HTMLElement, id: string): void {
	el.replaceChildren();
	const custom = customIcons.get(id);
	if (custom !== undefined) {
		const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		svg.setAttribute('viewBox', '0 0 100 100');
		svg.setAttribute('class', 'svg-icon');
		svg.innerHTML = custom;
		el.appendChild(svg);
		return;
	}
	const node = (icons as Record<string, unknown>)[id.replace(/^lucide-/, '')];
	if (!node) {
		el.dataset.missingIcon = id;
		return;
	}
	const svg = createElement(node as any);
	svg.classList.add('svg-icon', `lucide-${id}`);
	el.appendChild(svg);
}

/** Tooltips: the label only (aria-label), no hover bubble. */
export function setTooltip(el: HTMLElement, tooltip: string): void {
	el.setAttribute('aria-label', tooltip);
}

// -- Notice: a toast, real enough ------------------------------------------------------------------
export class Notice {
	noticeEl: HTMLElement;
	constructor(message: string | DocumentFragment, duration = 5000) {
		let host = document.querySelector<HTMLElement>('.notice-container');
		if (!host) {
			host = document.createElement('div');
			host.className = 'notice-container';
			document.body.appendChild(host);
		}
		this.noticeEl = document.createElement('div');
		this.noticeEl.className = 'notice';
		this.noticeEl.append(message);
		host.appendChild(this.noticeEl);
		if (duration > 0) setTimeout(() => this.hide(), duration);
	}
	setMessage(message: string | DocumentFragment): this {
		this.noticeEl.replaceChildren(message);
		return this;
	}
	hide(): void {
		this.noticeEl.remove();
	}
}

// -- Menu: a plain popup list; items, checks, separators and clicks work ---------------------------
export class MenuItem {
	readonly dom = document.createElement('div');
	private readonly iconEl: HTMLElement;
	private readonly titleEl: HTMLElement;
	private handler: ((ev: MouseEvent | KeyboardEvent) => unknown) | null = null;
	disabled = false;
	constructor(private readonly menu: Menu) {
		this.dom.className = 'menu-item';
		this.iconEl = this.dom.appendChild(document.createElement('div'));
		this.iconEl.className = 'menu-item-icon';
		this.titleEl = this.dom.appendChild(document.createElement('div'));
		this.titleEl.className = 'menu-item-title';
		this.dom.addEventListener('click', (ev) => {
			if (this.disabled) return;
			this.menu.hide();
			void this.handler?.(ev);
		});
	}
	setTitle(title: string | DocumentFragment): this {
		this.titleEl.replaceChildren(title);
		return this;
	}
	setIcon(icon: string | null): this {
		if (icon) setIcon(this.iconEl, icon);
		return this;
	}
	setChecked(checked: boolean | null): this {
		this.dom.classList.toggle('mod-checked', Boolean(checked));
		return this;
	}
	setDisabled(disabled: boolean): this {
		this.disabled = disabled;
		this.dom.classList.toggle('is-disabled', disabled);
		return this;
	}
	setIsLabel(isLabel: boolean): this {
		this.dom.classList.toggle('is-label', isLabel);
		return this;
	}
	setWarning(warning: boolean): this {
		this.dom.classList.toggle('is-warning', warning);
		return this;
	}
	setSection(section: string): this {
		this.dom.dataset.section = section;
		return this;
	}
	onClick(handler: (ev: MouseEvent | KeyboardEvent) => unknown): this {
		this.handler = handler;
		return this;
	}
}

/** Between the prompt box and its menu, from the menu to the window's top, and the least room a card is worth. */
const MENU_GAP = 8;
const MENU_EDGE = 12;
const MENU_LEAST = 200;

/** The prompt box's card as it is drawn now. */
const promptCard = (): DOMRect | undefined => (document.querySelector('.herdr-native-prompt-card') ?? document.querySelector('.herdr-native-prompt-box'))?.getBoundingClientRect();

export class Menu extends Component {
	readonly dom = document.createElement('div');
	private readonly hideCallbacks: (() => void)[] = [];
	private backdrop: HTMLElement | null = null;
	private place: () => void = () => {};
	constructor() {
		super();
		this.dom.className = 'menu';
	}
	addItem(cb: (item: MenuItem) => unknown): this {
		const item = new MenuItem(this);
		cb(item);
		this.dom.appendChild(item.dom);
		return this;
	}
	addSeparator(): this {
		this.dom.appendChild(document.createElement('div')).className = 'menu-separator';
		return this;
	}
	setNoIcon(): this {
		this.dom.classList.add('no-icon');
		return this;
	}
	setUseNativeMenu(_native: boolean): this {
		return this;
	}
	showAtMouseEvent(ev: MouseEvent): this {
		return this.showAtPosition({ x: ev.clientX, y: ev.clientY });
	}
	showAtPosition(position: { x: number; y: number }): this {
		this.backdrop = document.body.appendChild(document.createElement('div'));
		this.backdrop.className = 'menu-backdrop';
		this.backdrop.addEventListener('click', () => this.hide());
		// What had the focus keeps it, and with it the soft keyboard: a pick goes on where the typing was.
		for (const el of [this.backdrop, this.dom]) el.onmousedown = (ev) => ev.preventDefault();
		document.body.appendChild(this.dom);
		this.place = () => this.placeAt(position.x);
		this.place();
		window.addEventListener('resize', this.place);
		return this;
	}
	/**
	 * A narrow card right above the prompt box, whose buttons open every menu here, with its left edge at `x` as far
	 * as the box's own edges allow. With no box, or no room above it, a sheet from the bottom edge.
	 */
	private placeAt(x: number): void {
		const box = promptCard();
		const room = box ? box.top - MENU_GAP - MENU_EDGE : 0;
		const card = box !== undefined && room >= MENU_LEAST;
		this.dom.classList.toggle('is-card', card);
		if (!card) return;
		this.dom.style.setProperty('--menu-bottom', `${window.innerHeight - box.top + MENU_GAP}px`);
		this.dom.style.setProperty('--menu-room', `${room}px`);
		this.dom.style.setProperty('--menu-x', `${Math.max(box.left, Math.min(x, box.right - this.dom.offsetWidth))}px`);
	}
	hide(): this {
		window.removeEventListener('resize', this.place);
		this.dom.remove();
		this.backdrop?.remove();
		this.backdrop = null;
		for (const cb of this.hideCallbacks.splice(0)) cb();
		return this;
	}
	close(): void {
		this.hide();
	}
	onHide(cb: () => void): void {
		this.hideCallbacks.push(cb);
	}
}

// -- Modal: a centred box over a backdrop -----------------------------------------------------------
/** The windows open now, the topmost last, for the app's Back. `changed` hears when the first opens and the last closes. */
export const windows = {
	open: [] as Modal[],
	changed: (_open: boolean): void => {},
	/** Closes the topmost; false when none is open. */
	back(): boolean {
		const top = this.open.at(-1);
		top?.close();
		return top !== undefined;
	},
};

export class Modal {
	containerEl = document.createElement('div');
	modalEl = document.createElement('div');
	titleEl = document.createElement('div');
	contentEl = document.createElement('div');
	scope = { register: () => ({}), unregister: () => {} };
	shouldRestoreSelection = false;
	constructor(public app: unknown) {
		this.containerEl.className = 'modal-container';
		const bg = this.containerEl.appendChild(document.createElement('div'));
		bg.className = 'modal-bg';
		bg.addEventListener('click', () => this.close());
		this.modalEl.className = 'modal';
		this.titleEl.className = 'modal-title';
		this.contentEl.className = 'modal-content';
		const close = this.modalEl.appendChild(document.createElement('button'));
		close.type = 'button';
		close.className = 'modal-close-button clickable-icon';
		close.setAttribute('aria-label', 'Close');
		setIcon(close, 'x');
		close.addEventListener('click', () => this.close());
		this.modalEl.append(this.titleEl, this.contentEl);
		this.containerEl.appendChild(this.modalEl);
	}
	private readonly escape = (e: KeyboardEvent): void => {
		if (e.key !== 'Escape' || e.defaultPrevented) return;
		e.preventDefault();
		this.close();
	};
	open(): void {
		document.body.appendChild(this.containerEl);
		document.addEventListener('keydown', this.escape);
		if (windows.open.push(this) === 1) windows.changed(true);
		this.onOpen();
	}
	close(): void {
		if (!this.containerEl.isConnected) return;
		this.containerEl.remove();
		document.removeEventListener('keydown', this.escape);
		windows.open = windows.open.filter((w) => w !== this);
		if (!windows.open.length) windows.changed(false);
		this.onClose();
	}
	onOpen(): void {}
	onClose(): void {}
	setTitle(title: string): this {
		this.titleEl.textContent = title;
		return this;
	}
	setContent(content: string | DocumentFragment): this {
		this.contentEl.replaceChildren(content);
		return this;
	}
}

// -- MarkdownRenderer: `marked` (GFM), then DOMPurify. No wikilinks, callouts, embeds or highlighting ------
// What an agent writes is not trusted: the HTML `marked` makes is cleaned before it reaches the page. No
// scripts, handlers, styles, forms or frames survive; links keep http(s), mailto and in-page anchors only;
// pictures are not fetched (a remote image would tell its server what is being read) and show as a link.
marked.setOptions({ gfm: true, breaks: false });

const PURIFY = {
	ALLOWED_TAGS: [
		'a', 'p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'em', 'strong', 'del', 's', 'code', 'pre', 'kbd', 'sub', 'sup',
		'blockquote', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'input', 'span', 'img', 'details', 'summary',
	],
	ALLOWED_ATTR: ['href', 'title', 'align', 'start', 'type', 'checked', 'disabled', 'class', 'src', 'alt'],
	ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|#)/i,
	RETURN_DOM_FRAGMENT: true as const,
};

/** Markdown as a cleaned fragment: what `MarkdownRenderer.render` appends. */
export function renderMarkdownFragment(markdown: string, openFile?: (path: string) => void): DocumentFragment {
	const files = new Map<string, MarkdownFileReference>();
	const html = openFile && /\.md/i.test(markdown)
		? renderMarkdownWithFileLinks(markdown, (file) => {
				const href = `#gjetr-file-${crypto.randomUUID()}`;
				files.set(href, file);
				return href;
			})
		: marked.parse(markdown, { async: false });
	const fragment = DOMPurify.sanitize(html, PURIFY) ?? document.createDocumentFragment();
	// A task list's box is shown, never ticked by a tap; any other input is dropped.
	for (const input of fragment.querySelectorAll('input')) {
		if (input.getAttribute('type') === 'checkbox') input.setAttribute('disabled', '');
		else input.remove();
	}
	for (const img of fragment.querySelectorAll('img')) {
		const src = img.getAttribute('src') ?? '';
		const link = document.createElement('a');
		link.textContent = img.getAttribute('alt') || src;
		if (/^https?:/i.test(src)) link.setAttribute('href', src);
		img.replaceWith(link);
	}
	for (const a of fragment.querySelectorAll('a[href]')) {
		const file = files.get(a.getAttribute('href')!);
		if (file && openFile) {
			if (!a.hasAttribute('title')) a.setAttribute('title', file.path + file.location);
			a.addEventListener('click', (event) => {
				event.preventDefault();
				openFile(file.path);
			});
			continue;
		}
		a.classList.add('external-link');
		a.setAttribute('target', '_blank');
		a.setAttribute('rel', 'noopener nofollow');
	}
	addCodeCopy(fragment, setIcon);
	return fragment;
}

export const MarkdownRenderer = {
	async render(app: unknown, markdown: string, el: HTMLElement, _sourcePath: string, _component: Component): Promise<void> {
		const openFile = el.classList.contains('herdr-native-block') ? (app as { openMarkdownFile?: (path: string) => void } | null)?.openMarkdownFile : undefined;
		el.appendChild(renderMarkdownFragment(markdown, openFile));
	},
	renderMarkdown(markdown: string, el: HTMLElement, sourcePath: string, component: Component): Promise<void> {
		return this.render(null, markdown, el, sourcePath, component);
	},
};

// -- Vault files: no vault here. The classes exist so `instanceof TFile` is false for everything ----
export class TAbstractFile {}
export class TFile extends TAbstractFile {}
export class TFolder extends TAbstractFile {}

// -- AbstractInputSuggest: a list right above the prompt box, for touch and for keys ------------------
/**
 * What the text field's words offer. Up, Down, Enter and Tab pick, Escape closes, a tap picks without taking the
 * focus, so the keyboard stays. Obsidian's own places it at the field; here the field is always the prompt box.
 * Where the items are of more than one group (`groupOf`), a tab for each stands over them, and one for all: a tap or
 * Shift+Tab narrows the list. A group that what is typed has none of gives way to all, so a match is never hidden.
 */
export abstract class AbstractInputSuggest<T> {
	private readonly listEl = document.createElement('div');
	private readonly tabsEl = document.createElement('div');
	private readonly rowsEl = document.createElement('div');
	/** What was offered last, and those of it that are listed. */
	private offered: T[] = [];
	private items: T[] = [];
	/** The group picked; null for all. */
	private group: string | null = null;
	private at = 0;
	/** The newest question: an answer to an older one, or one the list was closed on, is not shown. */
	private asked = 0;
	private readonly place = (): void => {
		const box = promptCard() ?? this.field.getBoundingClientRect();
		this.listEl.style.left = `${box.left}px`;
		this.listEl.style.width = `${box.width}px`;
		this.listEl.style.bottom = `${window.innerHeight - box.top + MENU_GAP}px`;
		this.listEl.style.setProperty('--menu-room', `${box.top - MENU_GAP - MENU_EDGE}px`);
	};
	private readonly outside = (ev: Event): void => {
		if (ev.target !== this.field && !this.listEl.contains(ev.target as Node)) this.close();
	};

	constructor(
		protected readonly app: unknown,
		private readonly field: HTMLElement,
	) {
		this.listEl.className = 'suggestion-container';
		this.tabsEl.className = 'suggestion-tabs';
		this.tabsEl.setAttribute('role', 'tablist');
		this.rowsEl.className = 'suggestion-rows';
		this.rowsEl.setAttribute('role', 'listbox');
		this.listEl.append(this.tabsEl, this.rowsEl);
		// The focus stays in the field, and with it the soft keyboard.
		this.listEl.addEventListener('mousedown', (ev) => ev.preventDefault());
		field.addEventListener('input', () => void this.ask());
		field.addEventListener('focus', () => void this.ask());
		field.addEventListener('blur', () => this.close());
		field.addEventListener('keydown', (ev) => this.key(ev));
		// A soft keyboard that is composing a word sends its Enter as a line break, not as a key.
		field.addEventListener('beforeinput', (ev) => {
			if (!this.shown || (ev.inputType !== 'insertLineBreak' && ev.inputType !== 'insertParagraph')) return;
			ev.preventDefault();
			this.choose(this.at);
		});
	}

	abstract getValue(): string;
	abstract setValue(value: string): void;
	protected abstract getSuggestions(query: string): T[] | Promise<T[]>;
	abstract renderSuggestion(value: T, el: HTMLElement): void;
	abstract selectSuggestion(value: T, ev: Event | null): void;
	/** The group an item is listed with, where the list has groups (the plugin's PromptSuggest). */
	groupOf?(value: T): { label: string; order: number } | null;

	private get shown(): boolean {
		return this.listEl.isConnected;
	}

	open(): void {
		if (this.shown) return;
		document.body.appendChild(this.listEl);
		window.addEventListener('resize', this.place);
		document.addEventListener('pointerdown', this.outside, true);
	}

	close(): void {
		this.asked++;
		this.group = null;
		if (!this.shown) return;
		this.listEl.remove();
		this.field.removeAttribute('aria-activedescendant');
		window.removeEventListener('resize', this.place);
		document.removeEventListener('pointerdown', this.outside, true);
	}

	private async ask(): Promise<void> {
		const asked = ++this.asked;
		const items = await this.getSuggestions(this.getValue());
		if (asked !== this.asked) return;
		if (!items.length) return this.close();
		this.offered = items;
		this.list();
		this.open();
		this.place();
		this.mark(0);
	}

	/** Draws the tabs and the rows of the group picked. */
	private list(): void {
		const groups = new Map(this.offered.flatMap((item) => this.groupOf?.(item) ?? []).map((g) => [g.label, g.order]));
		const labels = [...groups.keys()].sort((a, b) => groups.get(a)! - groups.get(b)!);
		if (this.group !== null && !groups.has(this.group)) this.group = null;
		this.items = this.group === null ? this.offered : this.offered.filter((item) => this.groupOf?.(item)?.label === this.group);
		this.tabsEl.hidden = labels.length < 2;
		this.tabsEl.replaceChildren(
			...[null, ...labels].map((label) => {
				const tab = document.createElement('div');
				tab.className = 'suggestion-tab';
				tab.setAttribute('role', 'tab');
				tab.setAttribute('aria-selected', String(label === this.group));
				tab.textContent = label ?? 'All';
				tab.addEventListener('click', () => this.narrow(label));
				return tab;
			}),
		);
		this.rowsEl.scrollTop = 0;
		this.rowsEl.replaceChildren(
			...this.items.map((item, i) => {
				const row = document.createElement('div');
				row.className = 'suggestion-item';
				row.id = `suggestion-${i}`;
				row.setAttribute('role', 'option');
				row.addEventListener('click', () => this.choose(i));
				this.renderSuggestion(item, row);
				return row;
			}),
		);
	}

	private narrow(group: string | null): void {
		const from = this.tabsEl.scrollLeft;
		this.group = group;
		this.list();
		this.mark(0);
		this.tabsEl.scrollLeft = from;
		this.tabsEl.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
	}

	private mark(at: number): void {
		this.at = (at + this.items.length) % this.items.length;
		[...this.rowsEl.children].forEach((row, i) => {
			row.classList.toggle('is-selected', i === this.at);
			row.setAttribute('aria-selected', String(i === this.at));
		});
		this.field.setAttribute('aria-activedescendant', `suggestion-${this.at}`);
		this.rowsEl.children[this.at]?.scrollIntoView({ block: 'nearest' });
	}

	private key(ev: KeyboardEvent): void {
		if (!this.shown || ev.isComposing || ev.keyCode === 229) return;
		if (ev.key === 'ArrowDown') this.mark(this.at + 1);
		else if (ev.key === 'ArrowUp') this.mark(this.at - 1);
		else if (ev.key === 'Tab' && ev.shiftKey && !this.tabsEl.hidden) {
			const tabs = [...this.tabsEl.children] as HTMLElement[];
			tabs[(tabs.findIndex((tab) => tab.ariaSelected === 'true') + 1) % tabs.length]!.click();
		} else if ((ev.key === 'Enter' || ev.key === 'Tab') && !ev.shiftKey) this.choose(this.at);
		else if (ev.key === 'Escape') this.close();
		else return;
		ev.preventDefault();
		ev.stopPropagation();
	}

	private choose(at: number): void {
		const item = this.items[at];
		if (item === undefined) return;
		this.selectSuggestion(item, null);
		// The box and the draft hear of the new text as of any other.
		this.field.dispatchEvent(new Event('input', { bubbles: true }));
	}
}

export function parseLinktext(linktext: string): { path: string; subpath: string } {
	const at = linktext.indexOf('#');
	return at < 0 ? { path: linktext, subpath: '' } : { path: linktext.slice(0, at), subpath: linktext.slice(at) };
}

// -- Suggest modals: faked. They open as an empty modal with an input; no suggestions are drawn -----
export class SuggestModal<T> extends Modal {
	inputEl = document.createElement('input');
	resultContainerEl = document.createElement('div');
	emptyStateText = '';
	limit = 100;
	constructor(app: unknown) {
		super(app);
		this.modalEl.classList.add('prompt');
		this.inputEl.className = 'prompt-input';
		this.resultContainerEl.className = 'prompt-results';
		this.contentEl.append(this.inputEl, this.resultContainerEl);
	}
	setPlaceholder(placeholder: string): void {
		this.inputEl.placeholder = placeholder;
	}
	setInstructions(_instructions: unknown[]): void {}
	getSuggestions(_query: string): T[] | Promise<T[]> {
		return [];
	}
}
export class FuzzySuggestModal<T> extends SuggestModal<T> {}

// -- Setting: a row with a name, a description and buttons (what the plugin's confirm modal uses) ----
class ButtonComponent {
	buttonEl = document.createElement('button');
	constructor(parent: HTMLElement) {
		parent.appendChild(this.buttonEl);
	}
	setButtonText(text: string): this {
		this.buttonEl.textContent = text;
		return this;
	}
	setIcon(icon: string): this {
		setIcon(this.buttonEl, icon);
		return this;
	}
	setTooltip(tooltip: string): this {
		setTooltip(this.buttonEl, tooltip);
		return this;
	}
	setCta(): this {
		this.buttonEl.classList.add('mod-cta');
		return this;
	}
	setWarning(): this {
		this.buttonEl.classList.add('mod-warning');
		return this;
	}
	setDisabled(disabled: boolean): this {
		this.buttonEl.disabled = disabled;
		return this;
	}
	setClass(cls: string): this {
		this.buttonEl.classList.add(cls);
		return this;
	}
	onClick(cb: (ev: MouseEvent) => unknown): this {
		this.buttonEl.addEventListener('click', (ev) => void cb(ev));
		return this;
	}
}

export class Setting {
	settingEl = document.createElement('div');
	infoEl = document.createElement('div');
	nameEl = document.createElement('div');
	descEl = document.createElement('div');
	controlEl = document.createElement('div');
	constructor(containerEl: HTMLElement) {
		this.settingEl.className = 'setting-item';
		this.infoEl.className = 'setting-item-info';
		this.nameEl.className = 'setting-item-name';
		this.descEl.className = 'setting-item-description';
		this.controlEl.className = 'setting-item-control';
		this.infoEl.append(this.nameEl, this.descEl);
		this.settingEl.append(this.infoEl, this.controlEl);
		containerEl.appendChild(this.settingEl);
	}
	setName(name: string | DocumentFragment): this {
		this.nameEl.replaceChildren(name);
		return this;
	}
	setDesc(desc: string | DocumentFragment): this {
		this.descEl.replaceChildren(desc);
		return this;
	}
	setClass(cls: string): this {
		this.settingEl.classList.add(cls);
		return this;
	}
	setHeading(): this {
		this.settingEl.classList.add('setting-item-heading');
		return this;
	}
	addButton(cb: (button: ButtonComponent) => unknown): this {
		cb(new ButtonComponent(this.controlEl));
		return this;
	}
	addExtraButton(cb: (button: ButtonComponent) => unknown): this {
		return this.addButton(cb);
	}
}

/** Obsidian's CORS-free fetch. Only the plugin's cloud speech providers call it; not available here. */
export function requestUrl(): Promise<never> {
	return Promise.reject(new Error('requestUrl is not available outside Obsidian'));
}
