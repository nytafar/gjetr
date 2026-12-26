# apps/ui

The phone UI as web pages. For now a design gallery with made-up data; in the app the same pages show the host's
(`?live=1`). It is the build reference: design round 2 settled one design per screen, in English, and what is a
setting in the app (theme, text size, top bar lines, row indicator, density, the bell) is a choice the gallery
remembers across pages.

```sh
npm run build -w @gjetr/ui     # dist/ (open dist/index.html, or serve the folder)
npm run shot -w @gjetr/ui      # build, then a screenshot of every page and variant into shots/ (needs chromium)
node apps/ui/build.mjs --app --out <dir>   # what the phone app bundles (Gradle runs it): minified, no maps
```

The plugin comes from the submodule `vendor/obsidian-herdr`, pinned to a commit (`git submodule update --init`).
`GJETR_PLUGIN=~/code/nytafar/obsidian-herdr` builds against a local checkout instead. Moving the pin is following
the plugin: a new `obsidian` import fails the build, and the shots show what changed.

The phone app (`android/app-phone`, Settings → Hybrid preview) loads `native.html` and `agents.html` with
`?embed=1`: no gallery bar, no mock top bar, and the panel without its own scrim and gutter, since the app's
native frame draws those. `native.html?rounds=N` repeats the fixture session N times, for a long one to scroll.

## The native view against the host (design 07, F2)

With Settings → Native view engine → Web, an agent's session tab is `native.html?embed=1&live=1&addr=<terminal>`:
the plugin's own native view on that agent's session from the host. The page never talks to the host. The app
holds the link and passes protocol 3's session subscription on as the host sent it (`sub.snap`, `sub.patch`,
`sub.end`); the page sends protocol 3's requests (a prompt, an answer, an interrupt, a queue action, a setting,
older turns) through the app, and gets one reply each. That bridge is small and typed: `src/native/bridge.ts`
here, `android/app-phone/.../hybrid/SessionPageBridge.kt` and `SessionCodec.kt` there, and `fixtures/bridge/`
holds each message, which both sides' tests read.

- `src/native/hostSession3.ts` keeps the host's session (a patch applies only in the same epoch at rev + 1,
  a hole asks the app for the session again). Its turns are the plugin's own turn model with keys and cuts
  (ADR-0009), so making them the plugin's is taking those off; the plugin's own parser is not used here.
- `src/native/waiting.ts` gives the agent's status, the waiting card's facts for the host's request, and the
  card's answer back in the host's terms.
- `src/native/live.ts` is the plugin's session model, prompt sender, waiting responder and settings, on the
  bridge. Prompts typed while the agent works are held in the host's queue (`HostQueue` is its face here), so
  they go when the turn ends with the page closed, and every device shows the same rows.
- Markdown is sanitised (DOMPurify, a fixed set of tags; no remote images, links open outside the app), and the
  bundle carries only the Lucide icons the plugin's source and ours name (`gjetr:icons` in `build.mjs`).

```sh
node apps/ui/build.mjs && node apps/ui/live.mjs   # the real bundle against a fake app in headless Chromium
```

`live.mjs` passes sessions built from `fixtures/protocol3`'s snapshot (with a `fixtures/session` case's agent, info
and waiting request where one matters) through `testing/fake-bridge.js`, clicks and types as a reader would, checks
what the page sends the app, and saves `shots/12-live-*.png`. It fails on a console error, an icon missing from
the bundle, or Markdown that gets through unsanitised. `shell-live.mjs` does the same for the shell's pages with
`testing/fake-shell.js`. `--no-shots` runs either without writing pictures, as CI does.

Every script here that opens the pages keeps only its cases; the browser, the server for `dist/`, the fake app,
the waiting, the pictures and the console errors are in `testing/harness.mjs`.

## Against a real host

```sh
npm run host-live -w @gjetr/ui               # this checkout's host, on an hc core of its own (needs hc and bubblewrap)
node apps/ui/host-live.mjs --fake            # the cases that need no hc core, against `gjetr serve --fake`
```

`host-live.mjs` is the app between the pages and a host: it holds the protocol 3 link and passes messages as the
phone's shell does (`testing/app-link.mjs`). A line in a transcript reaches the page, a prompt from the page
reaches the terminal, a setting comes back from the host. The agents are stand-ins with made-up transcripts
(`testing/stand-in.mjs`), and Codex is one too, so no model is asked anything.

Everything runs in a sandbox (`testing/own-host.mjs`) that sees no home folder, no process, no socket and no
network of this machine. A temporary `HOME` would not do: for usage the host reads the login of every agent
process it can see.

## At most one draw per frame

Android stops the pages of a hidden app. What the app posts meanwhile waits, and comes one message after another
when the page wakes. Every message is applied as it comes, and the drawing waits for the frame
(`src/oncePerFrame.ts`): `startLive` does it for the shell's pages, `LiveSession` for the native view. What must
see every step (reading aloud, the held prompts) listens with `LiveSession.onEach`.

```sh
npm run one-draw -w @gjetr/ui     # 200 waiting patches: at most 3 draws, the same page, the reader's place kept
node apps/ui/one-draw.mjs --times --cpu 6 --patches 1000     # only the times, on a slower processor
```

| Page | What it shows |
|---|---|
| `tokens.html` | The design tokens in both themes. |
| `row.html` | One agent row in every state. Ring and roomy are the design; `?ind=ring|dot|edge|tag` and `?density=roomy|tight` are the settings. |
| `agents.html` | The agents panel; `?preset=needs|space|machine|recent`, `?machine=all|<name>`, `?machines=1` for one machine, `?open=all`, `?notify=off`. What the app's frame puts in a panel (#10): `?pin=dock|undock` for the pin in its header, `?call=1` for a call to the Chief of Staff on its spot (the voice strip as a row). The page lays itself out by its own width. |
| `workspace.html` | The workspace panel, with New agent, the bell and Settings at its foot; `?machines=1`, `?notify=off`, `?pin=dock|undock`. |
| `topbar.html` | The top bar and the voice strip in every state; `?lines=two|one`. |
| `native.html` | The Gjetr plugin's native view under the top bar; `?call=live`. With `?live=1` it is the session from the app's bridge (above). |
| `terminal.html` | A drawing of the one-row key rail and the direction key at 412 and 360 wide. The terminal itself is native. |
| `notifications.html` | Android's notifications as drawings: needs you, error, done, and the permanent one. |
| `settings.html` | The settings page in two tiers by its own width (#10): the sections beside the section from 600 px, stacked below; `?section=<id>` opens one, `?page=notifications` for what is sent, `?layout=column` for every section in one column. |
| `usage.html` | Usage (design 10): how much of each Claude and Codex account is spent, wherever it shows: widget, permanent notification, the dock at the foot of a panel, the top bar, the usage page, the session sheet and the list badge. The widget, the open dock and the page are drawn by `usageLayouts.js` from `usagePrefs.js`'s choices. |
| `usage-lab.html` | Layout options for the two usage surfaces with room: the open dock and the home-screen widget at every size it steps through (2 × 1 to 4 × 4 launcher cells; `WIDGET_SIZES`, and `WIDGET_AUTO` for the layout a size gets when none is chosen). The layouts are one list (`src/gallery/usageLayouts.js`: side by side, stacked, tightest first, columns, and minimal for the smallest widgets), each drawn from the one view (`usageKit.js` `usageView`) and each with every meter (bar, segments, ring); the bar flips layout, density, detail (auto, sparse, full), meter, the picture (live, trouble, no link), accounts and the panel's width, and `?show=dock|widget` shows one subject. A widget is a box of its cells and shows as much as fits; a widget that does not fit is a console error, so `shot.mjs` fails on it. Not in the app's bundle. |
| `tablet.html` | Design round 3, larger screens (#10): one screen with a switcher. The decided frame (each side panel docked on its own with a pin, resized by its edge; an agent's call in its pane, the Chief of Staff's on its row in the agents panel; settings in two tiers) on tablet, phone sideways and phone upright, from `src/frame/layout.ts`. Kept to compare and iterate: the alternatives not chosen, marked (alt), and the explorations under Later (rails, one sidebar, split). The panels, native view and settings are the pages above in iframes. `node tablet-shot.mjs` shoots each into `shots/13-tablet-*`. Not in the app's bundle. |
| `designs.html` | The design lab (issue #44): four design-system alternatives (A · Grid, B · Rule, C · Paper, D · Dial) with their names, scales, what each gives and costs, and the pages above drawn in each. Every page takes `?alt=a|b|c|d|e` (`none` is the gallery as it is), and `?oled=1` for OLED black, which only the dark mode reads; D also takes `?dial=tight|airy|square`. E · Axes is one system put together from the four, with an attribute per axis: `?dens=compact|standard|airy`, `?shape=square|soft|round`, `?read=s|m|l` (the native view's own type) and `?fx=0` (no spring on press); it also computes the terminal's palette from the theme, shown on its section of the page and on `terminal.html`. The alternatives are one sheet each in `src/styles/alts/`, scoped to `<html data-alt>`: without `?alt=` a page is drawn as before. `node lab-shot.mjs [--out <dir>]` shoots every alternative in dark, light and OLED at phone and tablet width and writes `facts.json` (what fits on a screen, contrast, the smallest control drawn, E's terminal palette); it fails if OLED draws a shadow or a ground that is not black. Not in the app's bundle. |
| `fonts.html` | The font candidates (ADR-0014) with real content and measured glyph coverage. `node fonts/fetch.mjs` fetches them into `fonts/files/` (not checked in; see `fonts/README.md`). `?ui=<id>` and `?mono=<id>` put a candidate on any page. Not in the app's bundle. |

Every page takes `?theme=natt|dag|system` (the themes' ids: night and day) and `?scale=85…150` (text size). The gallery's own bar (dashed, monospace) is not part of the design.

- `src/styles/tokens.css` is the only file with colour values. A theme is one block there.
- `src/styles/ui.css` is the shell and the lists (`gj-*`), plus the gallery's chrome (`gal-*`).
- `src/styles/obsidian-vars.css` gives the plugin's sheet the Obsidian variables it reads, from our tokens;
  `src/styles/native-base.css` is the base elements and reading typography the plugin leaves to Obsidian.
- `src/native/` mounts the plugin's native view behind a stand-in for the `obsidian` module. The plugin is read
  from `GJETR_PLUGIN` (default `~/code/nytafar/obsidian-herdr`) and is not changed; without it the other pages
  still build.
- `src/gallery/` draws the pages from `fixture.js`.
