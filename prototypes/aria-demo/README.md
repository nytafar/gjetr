# gjetr-aria-demo

Real Gjetr turns drawn with shadcn/ui on the **React Aria** base (`shadcn init --base aria`, style
`aria-nova`) and the **AI Elements aria** patterns. It is a throwaway demo for judging look, focus and a11y
against today's native view. It has no host connection and no AI SDK. Markdown goes through `marked` +
DOMPurify, as in the app's shim, not Streamdown.

Background: `~/hvelv/repos/gjetr-live/research/ai-elements-react-aria-ui-sdk.md`.

## Run

```sh
npm run build && npx vite preview          # http://<host>:5310/ over Tailscale (binds 0.0.0.0:5310)
npm run dev                                 # same port, hot reload
npm run shots                               # needs the preview running; writes shots/*.png and shots/report.json
node scripts/export-turns.ts <transcript.jsonl> public/data/<name>.json [lastTurns]   # re-export data
```

URL parameters: `?data=this|long`, `?theme=natt|nova|ledger`, `?waiting=0` hides the fake waiting cards,
`?queue=0` empties the fake queue.

## What is real and what is fake

- **Real:** the turns. `scripts/export-turns.ts` runs gjetr-live's own pipeline, the host's golden path
  (`apps/host/test/golden.ts` `ClaudeFold`, so plugin reducers → host drafts → `project()`), on two Claude Code
  transcripts:
  - `this-session.json`: the conversation that asked for this demo, 6 turns.
  - `long-session.json`: `b12848fe…`, 65 MB of JSONL, but only **31 turns** (818 items, 383 tool groups),
    because that session ran long autonomous turns. A few hundred turns did not exist in it, so the whole
    session is used rather than an excerpt.
- **Real:** the session header facts: title, model, effort, mode, cwd, branch, context used.
- **Fake (labelled FAKE):** the waiting cards (a Claude question as Questionnaire, a Codex command approval
  as Confirmation), the two queued prompts, and Stop/Send, which only change local state.
- **Assumed:** the context window. Claude's facts carry `used` but no `window`, so the meter assumes 1M.

## Themes

A theme only sets CSS variables on `<html data-theme>`: shadcn's colour variables, `--radius`, Tailwind
v4's `--spacing` unit, and two font variables (`--app-font`, `--app-mono`) that `@theme inline` now points
at. It also sets `.dark` for dark themes. See the end of `src/index.css`.

- **Natt** is mapped one-to-one from gjetr-live `apps/ui/src/styles/tokens.css` (natt), with comments
  naming each `--gj-*` source.
- **Nova** is shadcn's default.
- **Ledger** is made up to test more than colour: square corners, a tighter spacing unit, and serif text.

All three change the whole page, including every pattern, with no component edits. One catch: shadcn puts
`--font-sans` in `@theme inline`, which inlines the literal font. It has to point at a variable before a
theme can change the font.

## Mapping: turn model → patterns

| `Item.t` | Drawn as |
|---|---|
| prompt | Message `align=end` + Bubble; mode/images/spoken in MessageFooter |
| `text` | Markdown; `phase: commentary` muted |
| `thinking` | Reasoning (Trace collapsible, "Thought for N s"); encrypted → plain line "hidden" |
| `tools` | **No pattern for a group.** Trace collapsible with a count summary ("Ran 4 commands, Read 1 file"), holding one Tool line per call. A single call is drawn bare |
| tool call | Tool (TraceLine, collapsible with CodeBlock output) |
| call with `subagent` | Subagent (collapsible, latest step + report Markdown) |
| `change` | Tool line with +/− counts |
| `sources` | Sources |
| `todo` | Queue (to do / completed) |
| `notice`, `compaction` | Marker (compaction summary behind a collapsible) |
| `shell` | CodeBlock with the command as title (Terminal pattern) |
| `plan` | Trace collapsible with Markdown |
| `asked`, `steer`, `diff`, `image` | Plain (see gaps) |
| turn head | MessageFooter: turn number, start time, worked, outcome, live, background count |
| facts | header line + Context (hover card + progress) |
| waiting request | Questionnaire (Claude question), Confirmation (Codex approval). FAKE |
| host queue | Item rows with Edit / Send now / Discard. FAKE |

## Mapping gaps

- **Tool groups.** AI Elements draws one line per call; we fold runs of calls per turn with counts, failed,
  duration and `more`. That had to be composed by hand.
- **Statuses.** Trace has `running | error | pending`. Ours also has `declined`, `lost` and `unknown`, so they
  only show as a word in the title. `waiting` on a group has no visual state.
- **Answered questions (`asked`).** Questionnaire only asks; there is no read-only answered state. Shown
  as plain badges.
- **Steer** (a prompt sent into a running turn): no pattern. Shown as a small end-aligned Bubble.
- **Plan.** The Plan pattern is a list of steps with progress. Ours is a Markdown plan with
  approved/rejected/pending and feedback.
- **Diff.** No diff pattern (`commit` became Trace). Shown as a plain CodeBlock without +/− colouring.
- **Queue.** AI Elements' Queue is the agent's todo list. Our queue of held prompts (edit, send now,
  discard) has no pattern.
- **Cuts** (`cut`, `outputCut`, `reportCut`): no pattern. Shown as a "… N characters cut" line.
- **Images**: the bytes come later in the protocol, so they show as a placeholder.
- **Context window**: missing for Claude (see above).
- **Not attempted:** TOC, find in conversation, read-aloud, fold memory, paging of earlier turns, note
  links. Nothing in AI Elements covers them.

## What surprised me

- **AI Elements are examples, not files.** The aria pages show compositions written against AI SDK message
  parts. You copy the shadcn components (`trace`, `message`, `message-scroller`, `questionnaire`, …) and
  write the mapping yourself. The mapping is the real work, and it is small: `src/items.tsx` is about
  290 lines (`src/App.tsx` another 250).
- **The shadcn CLI lists `ui-sdk` as a base** (`init --base base|radix|aria|ui-sdk`), even though
  `/docs/ai-elements/ui-sdk/…` gives 404. A project has one base, so comparing with UI SDK would be a
  second project rather than a panel in this one. I left that optional panel out.
- **The docs are slightly off.** `InputGroupTextarea`'s `onChange` gets a DOM event, not the value as the
  Prompt Input page shows. `MessageFooter` must sit inside `MessageContent`; outside, it becomes a column
  next to the reply.
- **Keyboard** (`shots/report.json`, `tabWalk`):
  - Each toggle group is one tab stop with arrow keys inside (React Aria radio group).
  - The scroller is a focusable "Messages" region.
  - Every collapsible trigger is a tab stop. In the long session that is hundreds of stops between the
    header and the prompt box, and there is no skip link or landmark jump. That would need adding.
  - A trigger's accessible name runs title and description together ("Ran 7 commands1 failed · 20 s").
  - The focus ring showed on every stop.
- **DOM size.** The long session is about 25,500 nodes with everything collapsed. Collapsed panels stay in
  the DOM. There is no virtualisation in Message Scroller, so a very long session would need it, for
  example React Aria's Virtualizer.
- **Bundle:** JS 548 KB minified (173 KB gzip), CSS 116 KB (18 KB gzip), and `dist/` 1.8 MB with the Geist
  fonts. Shiki came in as a dependency of code-block but is not in the bundle, because highlighting isn't
  used. For comparison, the app's current `apps/ui/dist/app.js` is 1.6 MB.
- **Console errors:** none on any shot.

## Screenshots (`shots/`)

`phone-this-natt-waiting.png` (fake waiting cards + queue), `phone-this-natt.png`, `phone-this-nova.png`
(last collapsibles opened), `phone-long-natt.png` (scrolled mid-session), `phone-long-ledger.png`,
`desktop-this-natt.png`, `desktop-long-nova.png`. Phone shots are 412×915 at 2×.
