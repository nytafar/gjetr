// The panels' own sheets (#34): a row's menu on a long press, and New agent. Both ask the host through the
// app (`req`, src/shell/bridge.ts) and say what failed. The rules are src/shell/actions.ts; this is the drawing.
//
// A sheet sits over the page, outside the panel's own markup (which is drawn again on every world), and says
// `depth` 1 while it is open, so the app's Back closes it before it closes the panel.
import { focusIn } from './keys.js';
import { esc } from './lib.js';
import { START_KINDS, folderLabel, menuFor, menuRequest, startFolders, startMachine, startMachines, startRequest } from '../shell/actions.ts';

let open = null;

/**
 * Opens a sheet with [html]; returns it, with `close`. One at a time: a new one closes the last. A [full]
 * sheet takes the whole page (New agent: a form, as tall as the panel); else it is a card at the foot.
 */
function sheet(live, label, html, full = false) {
	open?.close();
	const scrim = document.createElement('div');
	scrim.className = full ? 'gj-sheet-scrim gj-sheet-full' : 'gj-sheet-scrim';
	scrim.innerHTML = `<div class="gj-sheet" role="dialog" aria-modal="true" aria-label="${esc(label)}">${html}</div>`;
	const el = scrim.firstElementChild;
	const before = live.onBack;
	// Opened from the keyboard, the focus goes in, and back to where it was when the sheet closes.
	const from = document.activeElement?.matches?.('button:focus-visible, a:focus-visible') ? document.activeElement : null;
	const s = {
		el,
		close() {
			if (open !== s) return;
			open = null;
			scrim.remove();
			live.onBack = before;
			live.post({ v: 1, t: 'depth', depth: 0 });
			if (from?.isConnected) from.focus({ focusVisible: true });
		},
	};
	// A tap outside closes it; not the click that ends the long press that opened it.
	const opened = performance.now();
	scrim.addEventListener('click', (e) => {
		if (e.target === scrim && performance.now() - opened > 500) s.close();
	});
	document.body.append(scrim);
	open = s;
	live.onBack = () => s.close();
	live.post({ v: 1, t: 'depth', depth: 1 });
	if (from) focusIn(el);
	return s;
}

/**
 * Asks before something the reader should mean: resolves true for [ok], false for Cancel, Back or a tap
 * outside. While it is open it says `depth` 1, and 0 when it closes: a page with pages of its own says its
 * depth again after.
 */
export function confirmSheet(live, title, text, ok) {
	return new Promise((resolve) => {
		const s = sheet(
			live,
			title,
			`<header class="gj-sheet-head"><b>${esc(title)}</b></header><p class="gj-sheet-text">${esc(text)}</p>` +
				`<footer class="gj-sheet-foot"><button class="gj-sheet-btn" data-cancel>Cancel</button><button class="gj-sheet-btn" data-ok>${esc(ok)}</button></footer>`,
		);
		const close = s.close;
		s.close = () => {
			close();
			resolve(false);
		};
		s.el.addEventListener('click', (e) => {
			const t = e.target.closest('[data-ok], [data-cancel]');
			if (!t) return;
			close();
			resolve(t.dataset.ok !== undefined);
		});
	});
}

/** A line at the foot of the page for a moment: what did not go through. */
export function toast(text) {
	document.querySelector('.gj-toast')?.remove();
	const t = document.createElement('div');
	t.className = 'gj-toast';
	t.setAttribute('role', 'status');
	t.textContent = text;
	document.body.append(t);
	setTimeout(() => t.remove(), 4000);
}

const failed = (e) => (e && typeof e.message === 'string' && e.message ? e.message : String(e));

/** The row's menu: what it offers is actions.ts `menuFor`; pin, unread, interrupt and stop go to the host. */
export function rowMenu(live, entry) {
	const items = menuFor(entry, live.data?.link);
	const s = sheet(
		live,
		entry.name,
		`<header class="gj-sheet-head"><b>${esc(entry.name)}</b></header>` +
			items.map((i) => `<button class="gj-sheet-act" data-act="${i.act}"${i.act === 'stop' ? ' data-danger' : ''}${i.enabled ? '' : ' disabled'}>${esc(i.label)}</button>`).join('') +
			'<footer class="gj-sheet-foot"><button class="gj-sheet-btn" data-cancel>Cancel</button></footer>',
	);
	s.el.addEventListener('click', (e) => {
		const t = e.target.closest('[data-act], [data-cancel]');
		if (!t || t.disabled) return;
		if (t.dataset.cancel !== undefined) return s.close();
		const act = t.dataset.act;
		if (act === 'stop') return confirmStop(live, entry);
		s.close();
		if (act === 'open') return live.post({ v: 1, t: 'open', key: entry.key });
		if (act === 'call') return entry.lineId && live.post({ v: 1, t: 'call', lineId: entry.lineId });
		const req = entry.addr ? menuRequest(act, entry.addr) : null;
		if (req) live.request(req).catch((err) => toast(`Not saved: ${failed(err)}`));
	});
}

function confirmStop(live, entry) {
	const s = sheet(
		live,
		`Stop ${entry.name}?`,
		`<header class="gj-sheet-head"><b>Stop ${esc(entry.name)}?</b></header>` +
			'<p class="gj-sheet-text">The terminal is closed and removed. Whatever the agent is doing is lost.</p>' +
			'<footer class="gj-sheet-foot"><button class="gj-sheet-btn" data-cancel>Cancel</button><button class="gj-sheet-btn" data-stop data-danger>Stop</button></footer>',
	);
	s.el.addEventListener('click', (e) => {
		const t = e.target.closest('[data-stop], [data-cancel]');
		if (!t) return;
		s.close();
		if (t.dataset.stop !== undefined && entry.addr) live.request(menuRequest('stop', entry.addr)).catch((err) => toast(`Not stopped: ${failed(err)}`));
	});
}

/**
 * New agent: the machine, the folder (a space's own, or one the machine's terminals are in) and the agent, and
 * an optional name. Started, the new terminal opens in the middle. [spaceId]: opened from a space's plus.
 */
export function newAgentSheet(live, spaceId) {
	const d = live.data;
	if (!d) return;
	const space = spaceId ? d.spaces.find((x) => x.id === spaceId) : undefined;
	const machines = startMachines(d);
	const state = { machine: startMachine(d, space?.id, live.prefs?.machine), folder: space?.folder ?? '', kind: 'codex', name: '', busy: false, error: '' };
	const s = sheet(
		live,
		'New agent',
		`<header class="gj-sheet-head"><b>New agent</b>${space ? `<small>${esc(space.name)}</small>` : ''}</header>` +
			(machines.length > 1
				? `<div class="gj-sheet-label">Machine</div><div class="gj-chips gj-sheet-chips" data-machines>${machines.map((m) => `<button class="gj-chip" data-machine="${esc(m)}">${esc(m)}</button>`).join('')}</div>`
				: '') +
			'<label class="gj-sheet-label" for="gj-na-folder">Folder</label>' +
			`<input class="gj-sheet-input" id="gj-na-folder" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(state.folder)}">` +
			'<div class="gj-chips gj-sheet-chips" data-folders></div>' +
			'<div class="gj-sheet-label">Agent</div>' +
			`<div role="radiogroup" aria-label="Agent">${START_KINDS.map((k) => `<button class="gj-sheet-opt" role="radio" data-kind="${k.kind}"><i></i><span>${esc(k.label)}${k.help ? `<small>${esc(k.help)}</small>` : ''}</span></button>`).join('')}</div>` +
			'<label class="gj-sheet-label" for="gj-na-name">Name (optional)</label>' +
			'<input class="gj-sheet-input" id="gj-na-name" maxlength="32" autocomplete="off">' +
			'<p class="gj-sheet-error" data-error hidden></p>' +
			'<footer class="gj-sheet-foot"><button class="gj-sheet-btn" data-cancel>Cancel</button><button class="gj-cta" data-start>Start</button></footer>',
		true,
	);
	const $ = (q) => s.el.querySelector(q);
	const folderIn = $('#gj-na-folder');
	const nameIn = $('#gj-na-name');
	const down = () => d.machines.some((m) => m.name === state.machine && m.state === 'unreachable');
	const update = () => {
		for (const b of s.el.querySelectorAll('[data-machine]')) b.setAttribute('aria-pressed', String(b.dataset.machine === state.machine));
		for (const b of s.el.querySelectorAll('[data-kind]')) b.setAttribute('aria-checked', String(b.dataset.kind === state.kind));
		const suggestions = startFolders(d, state.machine)
			.filter((f) => f !== state.folder)
			.slice(0, 8);
		$('[data-folders]').innerHTML = suggestions.map((f) => `<button class="gj-chip" data-folder="${esc(f)}" title="${esc(f)}">${esc(folderLabel(f))}</button>`).join('');
		const why = state.error || (down() ? 'The machine isn’t answering right now.' : '');
		const err = $('[data-error]');
		err.textContent = why;
		err.hidden = !why;
		const start = $('[data-start]');
		start.disabled = state.busy || state.folder.trim() === '' || down() || (live.data?.link ?? 'up') !== 'up';
		start.textContent = state.busy ? 'Starting…' : 'Start';
	};
	folderIn.addEventListener('input', () => {
		state.folder = folderIn.value;
		state.error = '';
		update();
	});
	nameIn.addEventListener('input', () => {
		state.name = nameIn.value;
	});
	s.el.addEventListener('click', (e) => {
		const t = e.target.closest('[data-machine], [data-folder], [data-kind], [data-cancel], [data-start]');
		if (!t || t.disabled) return;
		if (t.dataset.cancel !== undefined) return state.busy ? undefined : s.close();
		if (t.dataset.machine) state.machine = t.dataset.machine;
		else if (t.dataset.folder) folderIn.value = state.folder = t.dataset.folder;
		else if (t.dataset.kind) state.kind = t.dataset.kind;
		else if (t.dataset.start !== undefined) return start();
		state.error = '';
		update();
	});
	const start = () => {
		state.busy = true;
		state.error = '';
		update();
		live
			.request(startRequest({ machine: state.machine, folder: state.folder, kind: state.kind, spaceId: space?.id, name: state.name }))
			.then((started) => {
				s.close();
				const addr = started && typeof started === 'object' ? started.addr : undefined;
				if (typeof addr === 'string') live.post({ v: 1, t: 'open', key: `term:${addr}` });
			})
			.catch((err) => {
				state.busy = false;
				state.error = failed(err);
				update();
			});
	};
	update();
}
