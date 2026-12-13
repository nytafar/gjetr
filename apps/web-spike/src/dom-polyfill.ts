// Obsidian's additions to the DOM prototypes and globals, as far as the plugin's native view calls them.
// Written from Obsidian's public typings (obsidian.d.ts); no Obsidian code is copied.
/* eslint-disable @typescript-eslint/no-explicit-any */

interface ElInfo {
	cls?: string | string[];
	text?: string | DocumentFragment;
	attr?: Record<string, string | number | boolean | null>;
	title?: string;
	parent?: Node;
	value?: string;
	type?: string;
	prepend?: boolean;
	placeholder?: string;
	href?: string;
}

function fill(el: Element, info: ElInfo | string | undefined, parent: Node | null): void {
	const o: ElInfo = typeof info === 'string' ? { cls: info } : (info ?? {});
	if (o.cls) el.classList.add(...[o.cls].flat().flatMap((c) => c.split(/\s+/)).filter(Boolean));
	if (o.text !== undefined) el.append(o.text);
	for (const [k, v] of Object.entries(o.attr ?? {})) if (v !== null) el.setAttribute(k, String(v));
	if (o.title !== undefined) el.setAttribute('title', o.title);
	if (o.type !== undefined) el.setAttribute('type', o.type);
	if (o.placeholder !== undefined) el.setAttribute('placeholder', o.placeholder);
	if (o.href !== undefined) el.setAttribute('href', o.href);
	if (o.value !== undefined) (el as HTMLInputElement).value = o.value;
	const target = o.parent ?? parent;
	if (target) {
		if (o.prepend) target.insertBefore(el, target.firstChild);
		else target.appendChild(el);
	}
}

function make(tag: string, info: ElInfo | string | undefined, parent: Node | null, cb?: (el: any) => void): HTMLElement {
	const el = document.createElement(tag);
	fill(el, info, parent);
	cb?.(el);
	return el;
}

function makeSvg(tag: string, info: ElInfo | string | undefined, parent: Node | null, cb?: (el: any) => void): SVGElement {
	const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
	fill(el, info, parent);
	cb?.(el);
	return el;
}

const delegated = new WeakMap<Element, Map<unknown, EventListener>>();

const nodeHelpers: Record<string, (this: any, ...args: any[]) => unknown> = {
	createEl(tag: string, info?: ElInfo | string, cb?: (el: any) => void) {
		return make(tag, info, this, cb);
	},
	createDiv(info?: ElInfo | string, cb?: (el: any) => void) {
		return make('div', info, this, cb);
	},
	createSpan(info?: ElInfo | string, cb?: (el: any) => void) {
		return make('span', info, this, cb);
	},
	createSvg(tag: string, info?: ElInfo | string, cb?: (el: any) => void) {
		return makeSvg(tag, info, this, cb);
	},
	empty() {
		while (this.lastChild) this.removeChild(this.lastChild);
	},
	appendText(text: string) {
		this.appendChild(document.createTextNode(text));
	},
	detach() {
		this.parentNode?.removeChild(this);
	},
	insertAfter(node: Node, child: Node | null) {
		this.insertBefore(node, child ? child.nextSibling : this.firstChild);
		return node;
	},
	instanceOf(type: any) {
		return this instanceof type;
	},
};

const elementHelpers: Record<string, (this: any, ...args: any[]) => unknown> = {
	setText(text: string | DocumentFragment) {
		this.replaceChildren(text);
	},
	getText() {
		return this.textContent ?? '';
	},
	addClass(...cls: string[]) {
		this.classList.add(...cls);
	},
	addClasses(cls: string[]) {
		this.classList.add(...cls);
	},
	removeClass(...cls: string[]) {
		this.classList.remove(...cls);
	},
	removeClasses(cls: string[]) {
		this.classList.remove(...cls);
	},
	toggleClass(cls: string | string[], value: boolean) {
		for (const c of [cls].flat()) this.classList.toggle(c, Boolean(value));
	},
	hasClass(cls: string) {
		return this.classList.contains(cls);
	},
	setAttr(name: string, value: string | number | boolean | null) {
		if (value === null) this.removeAttribute(name);
		else this.setAttribute(name, String(value));
	},
	setAttrs(attrs: Record<string, string | number | boolean | null>) {
		for (const [k, v] of Object.entries(attrs)) elementHelpers.setAttr!.call(this, k, v);
	},
	getAttr(name: string) {
		return this.getAttribute(name);
	},
	matchParent(selector: string, last?: Element) {
		for (let el: Element | null = this; el && el !== last; el = el.parentElement) if (el.matches(selector)) return el;
		return null;
	},
	find(selector: string) {
		return this.querySelector(selector);
	},
	findAll(selector: string) {
		return [...this.querySelectorAll(selector)];
	},
	show() {
		this.style.removeProperty('display');
	},
	hide() {
		this.style.display = 'none';
	},
	toggle(show: boolean) {
		if (show) this.style.removeProperty('display');
		else this.style.display = 'none';
	},
	isShown() {
		return !!this.offsetParent;
	},
	setCssProps(props: Record<string, string>) {
		for (const [k, v] of Object.entries(props)) this.style.setProperty(k, v);
	},
	setCssStyles(styles: Record<string, string>) {
		Object.assign(this.style, styles);
	},
	on(type: string, selector: string, listener: (ev: Event, target: HTMLElement) => void, options?: AddEventListenerOptions) {
		const wrapped: EventListener = (ev) => {
			const hit = (ev.target as Element | null)?.closest?.(selector);
			if (hit && this.contains(hit)) listener.call(this, ev, hit as HTMLElement);
		};
		let map = delegated.get(this);
		if (!map) delegated.set(this, (map = new Map()));
		map.set(listener, wrapped);
		this.addEventListener(type, wrapped, options);
	},
	off(type: string, _selector: string, listener: unknown, options?: EventListenerOptions) {
		const wrapped = delegated.get(this)?.get(listener);
		if (wrapped) this.removeEventListener(type, wrapped, options);
	},
	onClickEvent(listener: EventListener, options?: AddEventListenerOptions) {
		this.addEventListener('click', listener, options);
		this.addEventListener('auxclick', listener, options);
	},
	trigger(type: string) {
		this.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
	},
};

function install(proto: object, helpers: Record<string, unknown>): void {
	for (const [name, fn] of Object.entries(helpers)) {
		if (name in proto) continue;
		Object.defineProperty(proto, name, { value: fn, writable: true, configurable: true });
	}
}

install(Node.prototype, nodeHelpers);
install(Element.prototype, elementHelpers);
for (const proto of [Node.prototype]) {
	Object.defineProperty(proto, 'doc', { get(this: Node) { return this.ownerDocument ?? document; }, configurable: true });
	Object.defineProperty(proto, 'win', { get(this: Node) { return (this.ownerDocument ?? document).defaultView ?? window; }, configurable: true });
}
install(Array.prototype, {
	contains(this: unknown[], v: unknown) { return this.includes(v); },
	first(this: unknown[]) { return this[0]; },
	last(this: unknown[]) { return this[this.length - 1]; },
});
install(String.prototype, {
	contains(this: string, v: string) { return this.includes(v); },
});

const g = globalThis as any;
g.createEl = (tag: string, info?: ElInfo | string, cb?: (el: any) => void) => make(tag, info, null, cb);
g.createDiv = (info?: ElInfo | string, cb?: (el: any) => void) => make('div', info, null, cb);
g.createSpan = (info?: ElInfo | string, cb?: (el: any) => void) => make('span', info, null, cb);
g.createSvg = (tag: string, info?: ElInfo | string, cb?: (el: any) => void) => makeSvg(tag, info, null, cb);
g.createFragment = (cb?: (el: DocumentFragment) => void) => {
	const f = document.createDocumentFragment();
	cb?.(f);
	return f;
};
g.activeDocument = document;
g.activeWindow = window;
g.sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
