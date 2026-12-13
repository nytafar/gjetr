// Stand-in for the `obsidian` module (esbuild alias), covering only what the plugin's native view calls.
// Written from Obsidian's public typings; no Obsidian code is copied. Each export says how real it is.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { createElement, icons } from 'lucide';
import { marked } from 'marked';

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
const pascal = (id: string): string => id.replace(/^lucide-/, '').replace(/(^|-)([a-z0-9])/g, (_m, _d, c: string) => c.toUpperCase());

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
	const node = (icons as Record<string, unknown>)[pascal(id)];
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
	setSection(_section: string): this {
		return this;
	}
	onClick(handler: (ev: MouseEvent | KeyboardEvent) => unknown): this {
		this.handler = handler;
		return this;
	}
}

export class Menu extends Component {
	readonly dom = document.createElement('div');
	private readonly hideCallbacks: (() => void)[] = [];
	private backdrop: HTMLElement | null = null;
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
		document.body.appendChild(this.dom);
		// A phone's menu is a sheet from the bottom edge; the position is kept for a wide screen.
		this.dom.style.setProperty('--menu-x', `${position.x}px`);
		this.dom.style.setProperty('--menu-y', `${position.y}px`);
		return this;
	}
	hide(): this {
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
		const close = this.modalEl.appendChild(document.createElement('div'));
		close.className = 'modal-close-button';
		close.addEventListener('click', () => this.close());
		this.modalEl.append(this.titleEl, this.contentEl);
		this.containerEl.appendChild(this.modalEl);
	}
	open(): void {
		document.body.appendChild(this.containerEl);
		this.onOpen();
	}
	close(): void {
		this.containerEl.remove();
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

// -- MarkdownRenderer: `marked` (GFM). No wikilinks, callouts, embeds or syntax highlighting -------
marked.setOptions({ gfm: true, breaks: false });

export const MarkdownRenderer = {
	async render(_app: unknown, markdown: string, el: HTMLElement, _sourcePath: string, _component: Component): Promise<void> {
		const html = await marked.parse(markdown);
		const template = document.createElement('template');
		// The spike renders its own fixture; a durable version sanitises here.
		template.innerHTML = html;
		for (const a of template.content.querySelectorAll('a[href]')) {
			a.classList.add('external-link');
			a.setAttribute('target', '_blank');
			a.setAttribute('rel', 'noopener nofollow');
		}
		el.appendChild(template.content);
	},
	renderMarkdown(markdown: string, el: HTMLElement, sourcePath: string, component: Component): Promise<void> {
		return this.render(null, markdown, el, sourcePath, component);
	},
};

// -- Vault files: no vault here. The classes exist so `instanceof TFile` is false for everything ----
export class TAbstractFile {}
export class TFile extends TAbstractFile {}
export class TFolder extends TAbstractFile {}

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
