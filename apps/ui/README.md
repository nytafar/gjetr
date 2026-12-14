# apps/ui

The phone UI as web pages. For now a design gallery with made-up data: nothing here talks to the host.

```sh
npm run build -w @gjetr-live/ui     # dist/ (open dist/index.html, or serve the folder)
npm run shot -w @gjetr-live/ui      # build, then a screenshot of every page and variant into shots/ (needs chromium)
node apps/ui/build.mjs --app --out <dir>   # what the phone app bundles (Gradle runs it): minified, no maps
```

The plugin comes from the submodule `vendor/obsidian-herdr`, pinned to a commit (`git submodule update --init`).
`GJETR_PLUGIN=~/code/nytafar/obsidian-herdr` builds against a local checkout instead. Moving the pin is following
the plugin: a new `obsidian` import fails the build, and the shots show what changed.

The phone app (`android/app-phone`, Settings → Hybrid preview) loads `native.html` and `agents.html` with
`?embed=1`: no gallery bar, no mock top bar, and the panel without its own scrim and gutter, since the app's
native frame draws those. `native.html?rounds=N` repeats the fixture session N times, for a long one to scroll.

| Page | What it shows |
|---|---|
| `tokens.html` | The design tokens in both themes. |
| `row.html` | One agent row in every state; `?ind=ring|dot|edge|tag`, `?density=roomy|tight`. |
| `agents.html` | The agents panel; `?v=A|B|C` for the three ways to sort and group, `?machines=1` for one machine. |
| `workspace.html` | The workspace panel; `?machines=1`. |
| `topbar.html` | The top bar in every call state; `?v=one|two|edge`. |
| `native.html` | The Gjetr plugin's native view under the top bar; `?call=live`. |
| `terminal.html` | A drawing of the terminal's key rail and the direction key. The terminal itself is native. |

Every page takes `?theme=natt|dag`. The gallery's own bar (dashed, monospace) is not part of the design.

- `src/styles/tokens.css` is the only file with colour values. A theme is one block there.
- `src/styles/ui.css` is the shell and the lists (`gj-*`), plus the gallery's chrome (`gal-*`).
- `src/styles/obsidian-vars.css` gives the plugin's sheet the Obsidian variables it reads, from our tokens;
  `src/styles/native-base.css` is the base elements and reading typography the plugin leaves to Obsidian.
- `src/native/` mounts the plugin's native view behind a stand-in for the `obsidian` module. The plugin is read
  from `GJETR_PLUGIN` (default `~/code/nytafar/obsidian-herdr`) and is not changed; without it the other pages
  still build.
- `src/gallery/` draws the pages from `fixture.js`.
