// The spec pages: index, tokens, the agent row, the top bar, and the bar over the plugin's native view.
import { AGENTS, FOCUSED } from './fixture.js';
import { icon } from './icons.js';
import { counts, embedded, esc, galleryBar, pick, row, rowChoices, topBar } from './lib.js';

const find = (addr) => AGENTS.find((x) => x.addr === addr);
const cap = (title, note = '') => `<div class="gal-cap"><b>${title}</b>${note ? ` · ${note}` : ''}</div>`;

export function indexPage(stage) {
	const pages = [
		['tokens.html', '1 · Tokens', 'Farger, skrift, avstand, radier, trykkflate, bevegelse og tilstandsfarger. To temaer.', 'natt · dag'],
		['row.html', '2 · Agentrad', 'Hva en rad viser, og fire måter å vise tilstand på, i to tettheter.', 'ring · prikk · kant · merke'],
		['agents.html', '3 · Agenter (høyre panel)', 'Tre måter å sortere og gruppere 26 agenter på tre maskiner.', 'A forvalg · B gruppér + sortér · C alltid tilstand'],
		['workspace.html', '4 · Arbeidsområde (venstre panel)', 'Maskiner → rom → faner → terminaler, skall med, «Utenfor rom», ny agent.', 'tre maskiner · én maskin'],
		['topbar.html', '5 · Toppfelt', 'Ingen panelknapper, ett ikon for å bytte visning, samtalen og «N venter».', 'én linje · to linjer · kanthåndtak'],
		['native.html', '6 · Native visning', 'Pluginens visning med tokens: overskrifter som etiketter, avrundet skrivefelt.', 'ekte kode, oppdiktet økt'],
		['terminal.html', '7 · Terminal (illustrasjon)', 'Tastaturskinne på én rad og piltasten med soner. Terminalen selv er libghostty.', 'tegning, ikke kode'],
	];
	galleryBar('gjetr-live · designrunde 1', []);
	stage.innerHTML =
		'<p class="gal-note" style="padding-top:16px">Ekte HTML og CSS med oppdiktede data. Temaet byttes oppe til høyre på hver side. Valg av tilstandsvisning og tetthet på Agentrad-siden følger med til panelene.</p>' +
		`<div class="gal-cards">${pages.map(([href, title, text, variants]) => `<a class="gal-card" href="${href}"><b>${title}</b><span>${text}</span><small>${variants}</small></a>`).join('')}</div>`;
}

export function tokensPage(stage) {
	const groups = [
		['Flater', ['canvas', 'surface', 'surface-raised', 'surface-high', 'border', 'border-strong']],
		['Tekst og handling', ['text', 'text-muted', 'text-faint', 'accent', 'on-accent', 'link']],
		['Tilstand', ['blocked', 'done', 'working', 'idle', 'error']],
		['Tilstand, dempet', ['blocked-soft', 'done-soft', 'working-soft', 'idle-soft', 'error-soft']],
		['Samtale og terminal', ['call', 'hangup', 'call-soft', 'term-bg', 'term-fg', 'scrim']],
	];
	const sizes = ['2xs', 'xs', 'sm', 'base', 'lg', 'xl'];
	const spaces = [1, 2, 3, 4, 5, 6, 7, 8];
	const radii = ['xs', 's', 'm', 'l', 'xl', 'pill'];
	const states = [['blocked', 'Venter på deg'], ['done', 'Ferdig, ikke sett'], ['working', 'Jobber'], ['idle', 'Ledig'], ['error', 'Feil']];
	const draw = () => {
		const css = getComputedStyle(document.documentElement);
		const val = (name) => css.getPropertyValue(`--gj-${name}`).trim();
		stage.innerHTML =
			'<p class="gal-note" style="padding-top:16px">Alt i galleriet leser disse variablene. Et tema er én blokk i <code>tokens.css</code>; ingen andre filer har fargeverdier.</p>' +
			groups
				.map(
					([title, names]) =>
						`<h2 class="gal-h">${title}</h2><div class="gal-swatches">${names.map((n) => `<div class="gal-swatch"><i style="background:var(--gj-${n})"></i><span>--gj-${n}<small>${esc(val(n))}</small></span></div>`).join('')}</div>`,
				)
				.join('') +
			'<h2 class="gal-h">Tilstand i bruk</h2><div class="gal-list" data-ind="ring" data-density="tight">' +
			states.map(([s, label]) => row({ addr: s, machine: 'xl', name: label, agent: 'claude-code', state: s, min: 3, kind: 'permission', msg: s === 'blocked' ? 'Bash: npm run check' : s === 'error' ? 'API-feil 529' : s === 'working' ? 'kjører testene' : '', space: 'gjetr-live', tab: 'design' })).join('') +
			'</div>' +
			'<h2 class="gal-h">Skrift</h2>' +
			sizes.map((s) => `<div class="gal-spec"><code>--gj-text-${s}</code><span style="font-size:var(--gj-text-${s})">Agenten venter på deg</span></div>`).join('') +
			'<div class="gal-spec"><code>--gj-font-mono</code><span style="font-family:var(--gj-font-mono);font-size:var(--gj-text-sm)">mac/t7 ~/code</span></div>' +
			'<div class="gal-spec"><code>overskrifter</code><span><b style="font-size:var(--gj-h1)">h1 1,25</b> · <b style="font-size:var(--gj-h2)">h2 1,125</b> · <b style="font-size:var(--gj-h3)">h3 1</b></span></div>' +
			'<h2 class="gal-h">Avstand</h2>' +
			spaces.map((n) => `<div class="gal-spec"><code>--gj-space-${n}</code><span class="gal-bar" style="width:var(--gj-space-${n})"></span><small>${val(`space-${n}`)}</small></div>`).join('') +
			'<h2 class="gal-h">Radier</h2>' +
			radii.map((r) => `<div class="gal-spec"><code>--gj-radius-${r}</code><span class="gal-box" style="border-radius:var(--gj-radius-${r})"></span><small>${val(`radius-${r}`)}</small></div>`).join('') +
			'<h2 class="gal-h">Trykkflate og høyder</h2>' +
			[['touch', 'minste trykkflate'], ['row-tight', 'rad, tett'], ['bar', 'toppfelt'], ['row-roomy', 'rad, romslig']]
				.map(([n, t]) => `<div class="gal-spec"><code>--gj-${n}</code><span class="gal-box" style="height:var(--gj-${n});width:var(--gj-${n})"></span><small>${val(n)} · ${t}</small></div>`)
				.join('') +
			'<h2 class="gal-h">Bevegelse</h2>' +
			'<div class="gal-spec"><code>--gj-ease</code><span class="gal-mover"></span></div>' +
			`<div class="gal-spec"><code>varighet</code><small>rask ${val('dur-fast')} · vanlig ${val('dur')} · rolig ${val('dur-slow')} · puls ${val('pulse')} · omdreining ${val('spin')}</small></div>` +
			'<p class="gal-note">Med «reduser bevegelse» på i systemet står alt stille; tilstand leses da av farge, form og ord.</p>';
	};
	galleryBar('Tokens', [], draw);
	draw();
}

export function rowPage(stage) {
	const spec = [
		['blokkert · tillatelse', find('t12')],
		['blokkert · spørsmål', find('t31')],
		['ferdig, ikke sett', find('t41')],
		['jobber · med fremdrift', find('t32')],
		['jobber · uten fremdrift', find('t52')],
		['ledig', find('t21')],
		['feil', find('t34')],
		['festet', { ...find('t42'), pinned: true }],
		['utilgjengelig maskin', find('vps/t2'), { machine: true }],
		['under «alle maskiner»: maskinen vises', find('mac/t5'), { machine: true }],
		['arbeidere startet av en annen agent', find('t7'), {}, [find('t13'), find('t14')]],
	];
	const draw = () => {
		stage.innerHTML =
			'<p class="gal-note" style="padding-top:16px">Raden viser: ikon for agenttype · navn · tid siden siste endring · andre linje (statusmelding når den venter eller jobber, ellers rom · fane) · maskin bare under «alle maskiner» · nål når den er festet. Det som venter på deg, og det som ble ferdig mens du så et annet sted, har halvfet navn.</p>' +
			`<div data-ind="${pick('ind', 'ring')}" data-density="${pick('density', 'roomy')}">` +
			spec
				.map(([title, agent, opts, children]) => `${cap(title)}<div class="gal-list">${row(agent, opts ?? {})}${(children ?? []).map((c) => row(c, { child: true })).join('')}</div>`)
				.join('') +
			'</div>';
	};
	galleryBar('Agentrad', rowChoices(), draw);
	draw();
}

const MOCK_NATIVE =
	'<div class="gj-mock"><p class="gj-mock-prompt">Tegn agentlista i tre varianter og vis dem side om side.</p><p>Jeg begynner med raden, siden alle tre listene bruker den.</p></div>';
const MOCK_TERM =
	'<pre class="gj-term" style="min-height:96px"><span class="t-dim">●</span> Tegner agentlista i tre varianter\n  <span class="t-dim">⎿</span> <span class="t-green">Write</span> apps/ui/src/gallery/lists.js\n\n<span class="t-blue">✻</span> Tegner… <span class="t-dim">(42s · esc for å avbryte)</span></pre>';

export function topbarPage(stage) {
	const frames = [
		{ title: 'ingen samtale', call: null, view: 'native' },
		{ title: 'ingen samtale · terminalen vises', call: null, view: 'terminal', note: 'ikonet viser den andre visningen' },
		{ title: 'ringer', call: 'ringing', view: 'native' },
		{ title: 'i samtale · med teksting', call: 'live', view: 'native', caption: true },
		{ title: 'dempet', call: 'muted', view: 'native' },
		{ title: 'parkert', call: 'parked', view: 'native', note: 'stemmen er sluppet, samtalen står' },
	];
	const NOTES = {
		one: 'Én linje på 52 px. Samtalen bor i feltet: «Ring» blir en pille med linje, tid og «legg på». Trykk på pillens ikon demper, trykk på teksten åpner fullskjermsamtalen. Tekstingen får en egen linje bare mens noe blir sagt.',
		two: 'To linjer: samtalen har sin egen stripe over feltet (demp, vent, legg på). Uten samtale er stripa borte. 44 px høyere under samtale.',
		edge: 'Som «én linje», men «N venter» står på høyre skjermkant, der agentpanelet sveipes inn fra. En svak strek på venstre kant viser arbeidsområdet. Feltet får mer plass til navnet.',
	};
	const draw = () => {
		const variant = pick('v', 'one');
		const waiting = counts(AGENTS);
		stage.innerHTML =
			`<p class="gal-note" style="padding-top:16px">${NOTES[variant]}</p>` +
			frames
				.map(
					(f, i) =>
						cap(f.title, f.note) +
						`<div class="gj-frame" data-frame="${i}">${topBar({ agent: FOCUSED, variant, view: f.view, call: f.call, waiting, caption: f.caption })}` +
						(f.view === 'native' ? MOCK_NATIVE : MOCK_TERM) +
						(variant === 'edge' ? `<span class="gj-edge-quiet"></span><button class="gj-edge" aria-label="Åpne agentene">${waiting}</button>` : '') +
						'</div>',
				)
				.join('');
	};
	stage.addEventListener('click', (e) => {
		const t = e.target.closest('[data-toggle-view]');
		if (!t) return;
		const f = frames[Number(t.closest('[data-frame]').dataset.frame)];
		f.view = f.view === 'native' ? 'terminal' : 'native';
		draw();
	});
	galleryBar('Toppfelt', [{ name: 'v', label: 'variant', options: [['one', 'én linje'], ['two', 'to linjer'], ['edge', 'kanthåndtak']], value: () => pick('v', 'one') }], draw);
	draw();
}

/** The bar over the plugin's native view (native.html): the page's other script mounts the view itself. */
export function nativePage() {
	const host = document.getElementById('topbar');
	// In the phone app the frame is native, and the bar's buttons would lead nowhere: the view alone.
	if (embedded()) {
		host.remove();
		galleryBar('Native visning', []);
		return;
	}
	const draw = () => {
		const call = pick('call', '') || null;
		host.innerHTML = topBar({ agent: FOCUSED, variant: 'one', view: 'native', waiting: counts(AGENTS), call, caption: Boolean(call) });
	};
	galleryBar('Native visning', [], draw);
	draw();
}
