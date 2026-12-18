// The font candidates for the design lab (issue #44): downloads each family, whole (not a Latin subset), from
// its upstream project into files/ (git-ignored), with its licence, and writes files/fonts.css (the
// @font-face rules) and files/fonts.json (what was fetched, for the fonts page). Not in the app's bundle.
//   node apps/ui/fonts/fetch.mjs
// Every version is pinned and every file's sha256 is recorded here: a file already in files/ with the right
// hash is not fetched again, and a download with the wrong hash is an error. A source is a raw file (`url`),
// a file inside an npm tarball (`tgz`), or one entry of a zip read with HTTP range requests (`zip`), so a large
// release archive is never downloaded whole. No dependencies; requests carry a generic User-Agent only.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { brotliDecompressSync, gunzipSync, inflateRawSync } from 'node:zlib';

const here = new URL('.', import.meta.url).pathname;
const out = join(here, 'files');
const UA = 'font-fetch/1.0';

const GH = (repo, ref, path) => `https://raw.githubusercontent.com/${repo}/${ref}/${path}`;
const GNOME = (ref, path) => `https://gitlab.gnome.org/GNOME/adwaita-fonts/-/raw/${ref}/${path}`;
const REL = (repo, tag, asset) => `https://github.com/${repo}/releases/download/${tag}/${asset}`;
const NPM = (name, version) => `https://registry.npmjs.org/${name}/-/${name.split('/').pop()}-${version}.tgz`;

// kind: ui | read | mono | helper (read: a serif for the native view's prose). A face may be `style: 'italic'`.
// A face's `weight` is the range a variable file covers, or the one weight of a
// static file (checked against the files' own fvar and OS/2 weight).
const INTER_SRC = 'rsms/inter';
const ATK = { repo: 'googlefonts/atkinson-hyperlegible-next', ref: '7925f50f649b3813257faf2f4c0b381011f434f1' };
const ATK_MONO = { repo: 'googlefonts/atkinson-hyperlegible-next-mono', ref: '154d50362016cc3e873eb21d242cd0772384c8f9' };
const IOSEVKA = REL('be5invis/Iosevka', 'v34.9.2', 'PkgWebFont-Unhinted-Iosevka-34.9.2.zip');
// Google's collection, at one commit: whole variable files, each family's own licence beside them.
const GF_REF = 'ff5f6bca9517e1875f133deba6cc680c1212a936';
const GF = (dir, file) => GH('google/fonts', GF_REF, `ofl/${dir}/${encodeURIComponent(file)}`);
const gf = (kind, id, family, dir, stem, axes, weight, italic) => ({
	id, kind, family, version: `google/fonts ${GF_REF.slice(0, 7)}`, source: `github google/fonts, commit ${GF_REF.slice(0, 12)}, ofl/${dir}`, home: `https://fonts.google.com/specimen/${family.replace(/ /g, '+')}`,
	faces: [
		{ file: `${stem}-Roman.ttf`, src: { url: GF(dir, `${stem}[${axes}].ttf`) }, weight },
		...(italic ? [{ file: `${stem}-Italic.ttf`, src: { url: GF(dir, `${stem}-Italic[${axes}].ttf`) }, weight, style: 'italic' }] : []),
	],
	licence: { src: { url: GF(dir, 'OFL.txt') } },
});
const COMMIT = REL('eigilnikolajsen/commit-mono', 'v1.143', 'CommitMono-1.143.zip');

export const FAMILIES = [
	{
		id: 'geist', kind: 'ui', family: 'Geist', version: '1.10.0', source: 'npm: geist@1.10.0 (vercel/geist-font)', home: 'https://github.com/vercel/geist-font',
		faces: [{ file: 'Geist-Variable.woff2', src: { tgz: NPM('geist', '1.10.0'), path: 'package/dist/fonts/geist-sans/Geist-Variable.woff2' }, weight: '100 900' }],
		licence: { src: { tgz: NPM('geist', '1.10.0'), path: 'package/LICENSE.txt' } },
	},
	{
		id: 'adwaita', kind: 'ui', family: 'Adwaita Sans', version: '51.0', source: 'gitlab.gnome.org GNOME/adwaita-fonts, tag 51.0', home: 'https://gitlab.gnome.org/GNOME/adwaita-fonts',
		faces: [{ file: 'AdwaitaSans-Regular.ttf', src: { url: GNOME('51.0', 'sans/AdwaitaSans-Regular.ttf') }, weight: '100 900' }],
		licence: { src: { url: GNOME('51.0', 'LICENSE') } },
	},
	{
		id: 'inter', kind: 'ui', family: 'Inter', version: '4.1', source: 'github rsms/inter, tag v4.1', home: 'https://github.com/rsms/inter',
		faces: [{ file: 'InterVariable.woff2', src: { url: GH(INTER_SRC, 'v4.1', 'docs/font-files/InterVariable.woff2') }, weight: '100 900' }],
		licence: { src: { url: GH(INTER_SRC, 'v4.1', 'LICENSE.txt') } },
	},
	{
		id: 'plex', kind: 'ui', family: 'IBM Plex Sans', version: '1.0.0 (variable)', source: 'npm: @ibm/plex-sans-variable@1.0.0 (IBM/plex)', home: 'https://github.com/IBM/plex',
		faces: [{ file: 'IBMPlexSansVar-Roman.woff2', src: { tgz: NPM('@ibm/plex-sans-variable', '1.0.0'), path: 'package/fonts/complete/woff2/IBM Plex Sans Var-Roman.woff2' }, weight: '100 700' }],
		licence: { src: { tgz: NPM('@ibm/plex-sans-variable', '1.0.0'), path: 'package/LICENSE.txt' } },
	},
	{
		id: 'atkinson', kind: 'ui', family: 'Atkinson Hyperlegible Next', version: `git ${ATK.ref.slice(0, 7)}`, source: `github ${ATK.repo}, commit ${ATK.ref.slice(0, 12)}`, home: `https://github.com/${ATK.repo}`,
		faces: [{ file: 'AtkinsonHyperlegibleNext-wght.woff2', src: { url: GH(ATK.repo, ATK.ref, 'fonts/webfonts/AtkinsonHyperlegibleNext%5Bwght%5D.woff2') }, weight: '200 800' }],
		licence: { src: { url: GH(ATK.repo, ATK.ref, 'OFL.txt') } },
	},
	// The geometric sans track (the wide, squarish look of Styrene), and serifs for reading.
	gf('ui', 'dm', 'DM Sans', 'dmsans', 'DMSans', 'opsz,wght', '100 1000', false),
	gf('ui', 'work', 'Work Sans', 'worksans', 'WorkSans', 'wght', '100 900', false),
	gf('ui', 'space', 'Space Grotesk', 'spacegrotesk', 'SpaceGrotesk', 'wght', '300 700', false),
	gf('read', 'source', 'Source Serif 4', 'sourceserif4', 'SourceSerif4', 'opsz,wght', '200 900', true),
	gf('read', 'literata', 'Literata', 'literata', 'Literata', 'opsz,wght', '200 900', true),
	gf('read', 'newsreader', 'Newsreader', 'newsreader', 'Newsreader', 'opsz,wght', '200 800', true),
	{
		id: 'geist', kind: 'mono', family: 'Geist Mono', version: '1.10.0', source: 'npm: geist@1.10.0 (vercel/geist-font)', home: 'https://github.com/vercel/geist-font',
		faces: [{ file: 'GeistMono-Variable.woff2', src: { tgz: NPM('geist', '1.10.0'), path: 'package/dist/fonts/geist-mono/GeistMono-Variable.woff2' }, weight: '100 900' }],
		licence: { src: { tgz: NPM('geist', '1.10.0'), path: 'package/LICENSE.txt' } },
	},
	{
		id: 'jetbrains', kind: 'mono', family: 'JetBrains Mono', version: '2.304', source: 'github JetBrains/JetBrainsMono, tag v2.304', home: 'https://github.com/JetBrains/JetBrainsMono',
		faces: [{ file: 'JetBrainsMono-wght.ttf', src: { url: GH('JetBrains/JetBrainsMono', 'v2.304', 'fonts/variable/JetBrainsMono%5Bwght%5D.ttf') }, weight: '100 800' }],
		licence: { src: { url: GH('JetBrains/JetBrainsMono', 'v2.304', 'OFL.txt') } },
	},
	{
		id: 'adwaita', kind: 'mono', family: 'Adwaita Mono', version: '51.0', source: 'gitlab.gnome.org GNOME/adwaita-fonts, tag 51.0', home: 'https://gitlab.gnome.org/GNOME/adwaita-fonts',
		faces: [
			{ file: 'AdwaitaMono-Regular.ttf', src: { url: GNOME('51.0', 'mono/AdwaitaMono-Regular.ttf') }, weight: '400' },
			{ file: 'AdwaitaMono-Bold.ttf', src: { url: GNOME('51.0', 'mono/AdwaitaMono-Bold.ttf') }, weight: '700' },
		],
		licence: { src: { url: GNOME('51.0', 'LICENSE') } },
	},
	{
		id: 'plex', kind: 'mono', family: 'IBM Plex Mono', version: '2.5.0', source: 'npm: @ibm/plex-mono@2.5.0 (IBM/plex)', home: 'https://github.com/IBM/plex',
		faces: ['Regular:400', 'Medium:500', 'SemiBold:600', 'Bold:700'].map((s) => {
			const [name, weight] = s.split(':');
			return { file: `IBMPlexMono-${name}.woff2`, src: { tgz: NPM('@ibm/plex-mono', '2.5.0'), path: `package/fonts/complete/woff2/IBMPlexMono-${name}.woff2` }, weight };
		}),
		licence: { src: { tgz: NPM('@ibm/plex-mono', '2.5.0'), path: 'package/LICENSE.txt' } },
	},
	{
		id: 'atkinson', kind: 'mono', family: 'Atkinson Hyperlegible Mono', version: `git ${ATK_MONO.ref.slice(0, 7)}`, source: `github ${ATK_MONO.repo}, commit ${ATK_MONO.ref.slice(0, 12)}`, home: `https://github.com/${ATK_MONO.repo}`,
		faces: [{ file: 'AtkinsonHyperlegibleMono-wght.woff2', src: { url: GH(ATK_MONO.repo, ATK_MONO.ref, 'fonts/webfonts/AtkinsonHyperlegibleMono%5Bwght%5D.woff2') }, weight: '200 800' }],
		licence: { src: { url: GH(ATK_MONO.repo, ATK_MONO.ref, 'OFL.txt') } },
	},
	{
		id: 'iosevka', kind: 'mono', family: 'Iosevka', version: '34.9.2', source: 'github be5invis/Iosevka, release v34.9.2, PkgWebFont-Unhinted-Iosevka (three entries, by range)', home: 'https://github.com/be5invis/Iosevka',
		faces: ['Regular:400', 'Medium:500', 'Bold:700'].map((s) => {
			const [name, weight] = s.split(':');
			return { file: `Iosevka-${name}.woff2`, src: { zip: IOSEVKA, path: `WOFF2-Unhinted/Iosevka-${name}.woff2` }, weight };
		}),
		licence: { src: { url: GH('be5invis/Iosevka', 'v34.9.2', 'LICENSE.md') } },
	},
	{
		id: 'commit', kind: 'mono', family: 'Commit Mono', version: '1.143', source: 'github eigilnikolajsen/commit-mono, release v1.143', home: 'https://github.com/eigilnikolajsen/commit-mono',
		faces: [
			{ file: 'CommitMono-400-Regular.otf', src: { zip: COMMIT, path: 'CommitMono-1.143/CommitMono-400-Regular.otf' }, weight: '400' },
			{ file: 'CommitMono-700-Regular.otf', src: { zip: COMMIT, path: 'CommitMono-1.143/CommitMono-700-Regular.otf' }, weight: '700' },
		],
		licence: { src: { zip: COMMIT, path: 'CommitMono-1.143/license.txt' } },
	},
	// Not a candidate: every code point as an empty, zero-width glyph. The fonts page measures a character in
	// "<candidate>, Adobe Blank": wider than zero means the candidate has it.
	{
		id: 'blank', kind: 'helper', family: 'Adobe Blank', version: '1.045', source: 'github adobe-fonts/adobe-blank, tag 1.045', home: 'https://github.com/adobe-fonts/adobe-blank',
		faces: [{ file: 'AdobeBlank.otf.woff', src: { url: GH('adobe-fonts/adobe-blank', '1.045', 'AdobeBlank.otf.woff') }, weight: '400' }],
		licence: { src: { url: GH('adobe-fonts/adobe-blank', '1.045', 'LICENSE.txt') } },
	},
];

// sha256 of every file in files/, recorded after the first fetch (a new or changed source starts without one:
// the run prints its hash to put here).
const SHA256 = {
	'DMSans-Roman.ttf': '8cd08d97e89c24d0aa92edd2f0f4c8ee6195eee9b7c9f154865a58b02f0c1c0d',
	'DM-Sans-OFL.txt': '9af36190332437f5ecd09974de43c1f7c77a310a996cdd8ceb25628b458840e1',
	'WorkSans-Roman.ttf': 'f50f61f2ba738e239442d40bf1069adb195c224b6a5a73a581fc2f3ed62a9f63',
	'Work-Sans-OFL.txt': '749aca05078664ce682dce1b1b10096ac397cb088c1a6df4e1bb56f0092a9272',
	'SpaceGrotesk-Roman.ttf': 'acad6de1fc93436f5c0f1f4137751ef04f1aea3063e7036535970ffcfbd79f72',
	'Space-Grotesk-OFL.txt': '564ce565c371c5e5bbf286006565a7c9aa55a9f56e7ca58d56e05d649dd61a72',
	'SourceSerif4-Roman.ttf': '97b2d4da6e3cb494b5a1e66ae176914d852ccabef49e0c02c0df25f3e39aca0b',
	'SourceSerif4-Italic.ttf': '15fbc7e4679489a501998c3669272637a6646388ef7e4bd77eebb5bf967a1f42',
	'Source-Serif-4-OFL.txt': '5f94c3fd3a23131a417ab5a0c8452de57e70c3cfb9f604d88241f7065ebf9fd9',
	'Literata-Roman.ttf': 'b41138c9373112f32abb589cc22e8674b06ed4048b0c513be922bdd26f274440',
	'Literata-Italic.ttf': 'd483dfaeba9cbf4ce71d32a52ee65df82f7e35b15fff8d1011cdb242d1fcd465',
	'Literata-OFL.txt': '8742963604cd89dc81437811a850018fc03b2bfad686d7422c8235967c87614e',
	'Newsreader-Roman.ttf': '8a08d13f8a6c0d51be379a60af84f945f65369a67e509ee3c3bdcc421254d7c1',
	'Newsreader-Italic.ttf': '796668611f80b64d5adf182fde3b6f29ed83b4e7cbec7b96937e84ac01364792',
	'Newsreader-OFL.txt': 'fdfad38143ec470553cae82a1e45320bdd1b9ec70415d37bd0171051d8a4ded8',
	'Adobe-Blank-OFL.txt': '6a73f9541c2de74158c0e7cf6b0a58ef774f5a780bf191f2d7ec9cc53efe2bf2',
	'AdobeBlank.otf.woff': '3391754cf8bacb6e6bb60f8cdef29fc21fdcde9fb52826806ecb5453426bf8c9',
	'Adwaita-Mono-OFL.txt': '459687971d21c53923c1d1c9c062ec273a7ea03226b36195b79ec6af7d98dc81',
	'Adwaita-Sans-OFL.txt': '459687971d21c53923c1d1c9c062ec273a7ea03226b36195b79ec6af7d98dc81',
	'AdwaitaMono-Bold.ttf': '9963c9a54805dd29cd803aa5f816c9f7c74c7bdae015467a485ae729868d2325',
	'AdwaitaMono-Regular.ttf': 'ffc549b7fc28057d624086111f1ba0b1f752d2d7ff7c5363dfa064e4dca17d47',
	'AdwaitaSans-Regular.ttf': '8381c33b9a44f066f2b99dba3d416a2342891e28c956a35dfd8d16ee2987e6d4',
	'Atkinson-Hyperlegible-Mono-OFL.txt': '1ebb31cf7393164f20d10c1d48406cddb5314feff8465531cf1e4ba37e9dd740',
	'Atkinson-Hyperlegible-Next-OFL.txt': 'aca6a428580965d2297d1b718042dd427c2a9443ece3b0d02d758e161e0c4030',
	'AtkinsonHyperlegibleMono-wght.woff2': '4cf41c5cacdb2e98311929f3a482e95b2299ca34e6f389e8968a9075e355d58a',
	'AtkinsonHyperlegibleNext-wght.woff2': 'abde1ad5cf78b9ac575ef90d991f2e9101eb0b3b6668bde9a00e2e1e27d99afd',
	'Commit-Mono-OFL.txt': '2e2dc937707819086e7631d02e6183fbe52316a89da0a611d9b09d3be7d4bd72',
	'CommitMono-400-Regular.otf': 'a0031e19949b928b6ef749775fbd229adb43f4b96a30175d3098fa1fd92e58ee',
	'CommitMono-700-Regular.otf': '658d3920e788196d6be9c4f444bb7c305acfbe3b247a527be1424af5ddc3ee6d',
	'Geist-Mono-OFL.txt': '930853ee1daa68554d9e35c8a9175affb74f699fad9a5da6ee5ebe76379d9137',
	'Geist-OFL.txt': '930853ee1daa68554d9e35c8a9175affb74f699fad9a5da6ee5ebe76379d9137',
	'Geist-Variable.woff2': '67bf41ef6cef0fc7d3e1e5abe1e04e1e1d4ba0792ae2da13658b72c1b6b7c2ef',
	'GeistMono-Variable.woff2': 'a3046bc79f8898944237f1a313717eb814d269de934e00f8ab9501d473f84c6e',
	'IBM-Plex-Mono-OFL.txt': '7e6b2818edbd8f6a01ae80641cc8f16a51080d08fb4e532be3a0b6f74adb07da',
	'IBM-Plex-Sans-OFL.txt': '7e6b2818edbd8f6a01ae80641cc8f16a51080d08fb4e532be3a0b6f74adb07da',
	'IBMPlexMono-Bold.woff2': 'ea576f38d05cc44cca48c45314984beb8cc1d2b886f58e1dce99f15dc344eb1d',
	'IBMPlexMono-Medium.woff2': '33faf307fa6031fb4062276d7320a6d632de890cbb347576fd80cfa01077bc25',
	'IBMPlexMono-Regular.woff2': 'ba204497f16b6d334cee9d1e963a831b73e3a56e1d6300a8489d18df7214b350',
	'IBMPlexMono-SemiBold.woff2': '6a825b4824c01cbb401e829e5a066a1818411bcb3538b5a5792c5ca9b82343c3',
	'IBMPlexSansVar-Roman.woff2': '2bca9a6879201c0ced8c83adb1160a19052594b172fbfe1c6337d6ab9cdf9039',
	'Inter-OFL.txt': '262481e844521b326f5ecd053e59b98c8b2da78c8ee1bdbb6e8174305e54935a',
	'InterVariable.woff2': '693b77d4f32ee9b8bfc995589b5fad5e99adf2832738661f5402f9978429a8e3',
	'Iosevka-Bold.woff2': '80b39a7c8ba8a6273eba9a352f1bbab8b65340cd8a8cd896ded764d37d6baa6b',
	'Iosevka-Medium.woff2': '60c7654e58f794317d39e8a64d4031bea631ee8b51fd5ca2cafb0e4f3909acef',
	'Iosevka-OFL.txt': '4ba53c7c1cb39279aae5f8d7d22054c485c71169920e5a36ed098b115e2e3c5d',
	'Iosevka-Regular.woff2': 'eaebfda438d47066052b291e731ae349eceebc35052aa2f0326bdc1718d09bce',
	'JetBrains-Mono-OFL.txt': '30f0c136e3c88e422d0791acd97238870f9054a9729bc34cf2ff0d4ed8cac4ad',
	'JetBrainsMono-wght.ttf': '662a196d58f1183bf2d77428b6d5283fe3f45161ab021bea4036bc98e5cac016',
};

const sha = (buf) => createHash('sha256').update(buf).digest('hex');
let downloads = 0;

async function get(url, headers = {}) {
	downloads++;
	const res = await fetch(url, { headers: { 'User-Agent': UA, ...headers }, redirect: 'follow' });
	if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
	return res;
}

// An npm tarball is fetched once per run and read in memory (ustar, with pax and GNU long names).
const tarballs = new Map();
async function fromTgz(url, path) {
	if (!tarballs.has(url)) tarballs.set(url, (async () => untar(gunzipSync(Buffer.from(await (await get(url)).arrayBuffer()))))());
	const entries = await tarballs.get(url);
	if (!entries.has(path)) throw new Error(`${url}: no ${path}`);
	return entries.get(path);
}
function untar(buf) {
	const entries = new Map();
	let at = 0;
	let longName = null;
	while (at + 512 <= buf.length) {
		const h = buf.subarray(at, at + 512);
		if (h.every((b) => b === 0)) break;
		const str = (s, e) => h.subarray(s, e).toString('utf8').replace(/\0.*$/s, '');
		const size = parseInt(str(124, 136).trim() || '0', 8);
		const type = String.fromCharCode(h[156] || 48);
		const prefix = str(345, 500);
		let name = longName ?? (prefix ? `${prefix}/${str(0, 100)}` : str(0, 100));
		longName = null;
		const body = buf.subarray(at + 512, at + 512 + size);
		if (type === 'L') longName = body.toString('utf8').replace(/\0.*$/s, '');
		else if (type === 'x') {
			const m = /\d+ path=([^\n]*)\n/.exec(body.toString('utf8'));
			if (m) longName = m[1];
		} else if (type === '0' || type === '\0') entries.set(name, Buffer.from(body));
		at += 512 + Math.ceil(size / 512) * 512;
	}
	return entries;
}

// A zip on a server that answers range requests: the end record, the central directory, then one entry.
const zips = new Map();
async function range(url, from, to) {
	const res = await get(url, { Range: `bytes=${from}-${to}` });
	if (res.status !== 206) throw new Error(`${url}: no range support (HTTP ${res.status}); refusing to fetch the whole archive`);
	return Buffer.from(await res.arrayBuffer());
}
async function zipDir(url) {
	// The release host does not take a suffix range (`bytes=-n`), so the size first.
	downloads++;
	const head = await fetch(url, { method: 'HEAD', headers: { 'User-Agent': UA }, redirect: 'follow' });
	const size = Number(head.headers.get('content-length'));
	if (!head.ok || !size) throw new Error(`${url}: HEAD gave HTTP ${head.status}, no size`);
	const tailAt = Math.max(0, size - 65536 - 22);
	const tail = await range(url, tailAt, size - 1);
	const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
	if (eocd < 0) throw new Error(`${url}: no zip end record`);
	const cdSize = tail.readUInt32LE(eocd + 12);
	const cdAt = tail.readUInt32LE(eocd + 16);
	if (cdAt === 0xffffffff || cdSize === 0xffffffff) throw new Error(`${url}: zip64 is not supported here`);
	const cd = cdAt >= tailAt ? tail.subarray(cdAt - tailAt, cdAt - tailAt + cdSize) : await range(url, cdAt, cdAt + cdSize - 1);
	const dir = new Map();
	for (let p = 0; p + 46 <= cd.length && cd.readUInt32LE(p) === 0x02014b50; ) {
		const nameLen = cd.readUInt16LE(p + 28);
		const extraLen = cd.readUInt16LE(p + 30);
		const commentLen = cd.readUInt16LE(p + 32);
		dir.set(cd.subarray(p + 46, p + 46 + nameLen).toString('utf8'), {
			method: cd.readUInt16LE(p + 10), compressed: cd.readUInt32LE(p + 20), size: cd.readUInt32LE(p + 24), local: cd.readUInt32LE(p + 42),
		});
		p += 46 + nameLen + extraLen + commentLen;
	}
	return dir;
}
async function fromZip(url, path) {
	if (!zips.has(url)) zips.set(url, zipDir(url));
	const e = (await zips.get(url)).get(path);
	if (!e) throw new Error(`${url}: no ${path}`);
	const lh = await range(url, e.local, e.local + 29);
	const dataAt = e.local + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
	const data = await range(url, dataAt, dataAt + e.compressed - 1);
	const body = e.method === 0 ? data : e.method === 8 ? inflateRawSync(data) : null;
	if (!body) throw new Error(`${url}: ${path} uses compression method ${e.method}`);
	if (body.length !== e.size) throw new Error(`${url}: ${path} is ${body.length} bytes, expected ${e.size}`);
	return body;
}

async function source(src) {
	if (src.url) return Buffer.from(await (await get(src.url)).arrayBuffer());
	if (src.tgz) return fromTgz(src.tgz, src.path);
	return fromZip(src.zip, src.path);
}

/** One file into files/: kept when its hash matches, else fetched and checked. Returns its size. */
const unpinned = [];
async function ensure(file, src, expected) {
	const at = join(out, file);
	if (expected && existsSync(at) && sha(await readFile(at)) === expected) return (await readFile(at)).length;
	const body = await source(src);
	const got = sha(body);
	if (expected && got !== expected) throw new Error(`${file}: sha256 ${got}, expected ${expected} (upstream changed, or the download is wrong)`);
	if (!expected) unpinned.push(`${file}  ${got}`);
	await writeFile(`${at}.part`, body);
	await rename(`${at}.part`, at);
	console.log(`fetched ${file} (${(body.length / 1024).toFixed(0)} KB)`);
	return body.length;
}

/**
 * The font's own x-height and cap height (OS/2 sxHeight, sCapHeight over head's unitsPerEm), from a TrueType,
 * OpenType or WOFF2 file. A canvas measures ink in whole pixels, too coarse to tell these apart.
 */
function fontMetrics(buf) {
	const tables = new Map();
	if (buf.toString('latin1', 0, 4) === 'wOF2') {
		const n = buf.readUInt16BE(12);
		const base128 = () => {
			let v = 0;
			for (let i = 0; i < 5; i++) {
				const b = buf[at++];
				v = v * 128 + (b & 0x7f);
				if (!(b & 0x80)) return v;
			}
			throw new Error('bad UIntBase128');
		};
		const KNOWN = ['cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep'];
		let at = 48;
		const dir = [];
		for (let i = 0; i < n; i++) {
			const flags = buf[at++];
			let tag = KNOWN[flags & 0x3f];
			if ((flags & 0x3f) === 0x3f) {
				tag = buf.toString('latin1', at, at + 4);
				at += 4;
			}
			const version = flags >> 6;
			let length = base128();
			const transformed = tag === 'glyf' || tag === 'loca' ? version === 0 : version !== 0;
			if (transformed) length = base128();
			dir.push([tag, length]);
		}
		const data = brotliDecompressSync(buf.subarray(at, at + buf.readUInt32BE(20)));
		let p = 0;
		for (const [tag, length] of dir) {
			tables.set(tag, data.subarray(p, p + length));
			p += length;
		}
	} else {
		const n = buf.readUInt16BE(4);
		for (let i = 0; i < n; i++) {
			const e = 12 + i * 16;
			tables.set(buf.toString('latin1', e, e + 4), buf.subarray(buf.readUInt32BE(e + 8), buf.readUInt32BE(e + 8) + buf.readUInt32BE(e + 12)));
		}
	}
	const head = tables.get('head');
	const os2 = tables.get('OS/2');
	if (!head || !os2 || os2.readUInt16BE(0) < 2) return null;
	const upm = head.readUInt16BE(18);
	return { unitsPerEm: upm, xHeight: os2.readInt16BE(86) / upm, capHeight: os2.readInt16BE(88) / upm };
}

const licenceName = (f) => `${f.family.replace(/\s+/g, '-')}-OFL.txt`;
const fontFormat = (file) => ({ woff2: 'woff2', woff: 'woff', ttf: 'truetype', otf: 'opentype' })[file.split('.').pop()];

await mkdir(out, { recursive: true });
const manifest = [];
let failed = false;
for (const f of FAMILIES) {
	try {
		const files = [];
		for (const face of f.faces) files.push({ file: face.file, weight: face.weight, ...(face.style ? { style: face.style } : {}), bytes: await ensure(face.file, face.src, SHA256[face.file]) });
		const licence = licenceName(f);
		await ensure(licence, f.licence.src, SHA256[licence]);
		const metrics = f.kind === 'helper' ? null : fontMetrics(await readFile(join(out, f.faces[0].file)));
		manifest.push({ id: f.id, kind: f.kind, family: f.family, version: f.version, source: f.source, home: f.home, licence, files, metrics });
	} catch (e) {
		failed = true;
		console.error(`${f.family}: ${e.message}`);
	}
}

// The page reads what was fetched from a custom property on the sheet it already loads: a page opened from a
// file (file://) may not fetch fonts.json. Base64 keeps the JSON out of CSS's quoting.
const json = JSON.stringify(manifest, null, '\t');
const css =
	'/* Generated by fetch.mjs: the design lab\'s font candidates (issue #44). Not in the app\'s bundle. */\n' +
	manifest
		.flatMap((m) =>
			m.files.map(
				(x) =>
					`@font-face {\n\tfont-family: '${m.family}';\n\tsrc: url('${x.file}') format('${fontFormat(x.file)}');\n\tfont-weight: ${x.weight};\n\tfont-style: ${x.style ?? 'normal'};\n\tfont-display: block;\n}\n`,
			),
		)
		.join('') +
	`:root {\n\t--fl-manifest: '${Buffer.from(json).toString('base64')}';\n}\n`;
await writeFile(join(out, 'fonts.json'), `${json}\n`);
await writeFile(join(out, 'fonts.css'), css);
if (unpinned.length) console.log(`\nNo sha256 recorded yet for these; add them to SHA256 in fetch.mjs:\n  ${unpinned.join('\n  ')}`);
console.log(`${manifest.length}/${FAMILIES.length} families in ${out} (${downloads} requests)`);
if (failed) process.exit(1);
