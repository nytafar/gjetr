# Gjetr for iPad and iPhone

A Swift shell around the same TypeScript pages the Android app shows (ADR-0017, ADR-0005): the link
(protocol 3), the store, the frame, the terminal and notifications are native. The session page, the
workspace, agents and settings panels are `apps/ui` built into `App/Web` and shown in WKWebView over
`gjetr://app/…`.

## Build

    scripts/gen.sh                   # apps/ui → App/Web (+ themes.json from packages/theme), then xcodegen (Gjetr.xcodeproj is not committed)
    scripts/sim.sh <sim-udid>        # build, install and launch on a simulator, paired from
                                     # ~/scratch/ios-v1/pair-sim.json (ENDPOINT=… for another file)

Tests (no host needed). A push does not run them: run them here, or by hand on GitHub (`gh workflow run apple.yml`):

    xcodebuild -project Gjetr.xcodeproj -scheme Gjetr \
      -destination 'platform=iOS Simulator,name=iPad Pro 11-inch (M5)' test CODE_SIGN_IDENTITY=-

- `GjetrCoreTests`: wire, bridges, frame layout and store against the shared `fixtures/`.
- `GjetrTests`: the bundled pages in WebKit, fed through the bridge from the fixtures.

Against a real host (scheme `GjetrLive`, real taps: open an agent from the panel, type in its box, send, look
at its terminal; with `TEST_RUNNER_GJETR_ALERT_AGENT=<addr>` also a "done" banner while the app is open):

    TEST_RUNNER_GJETR_ENDPOINT=<endpoint url> TEST_RUNNER_GJETR_AGENT=<agent name> \
    TEST_RUNNER_SHOTS_DIR=<dir> xcodebuild -project Gjetr.xcodeproj -scheme GjetrLive \
      -destination 'platform=iOS Simulator,name=iPhone 17' test CODE_SIGN_IDENTITY=-

Pair a simulator: `gjetr pair --name ios-sim --json` on the host, then pass its `endpoint` with
`-GjetrEndpoint` (what `sim.sh` does), or open the `gjetr://pair?e=…` link, or paste it on the pairing screen.

## Bundle ID

One build setting, `GJETR_BUNDLE_ID` (base `dev.kaupang.gjetr`). Personal Team builds use
`dev.kaupang.gjetr.dev`, so the clean ID is only registered when the app gets a paid team.

## On the iPad

Once:

1. Xcode → Settings → Accounts → + → Apple ID. A "Personal Team" appears. Select it, "Manage
   Certificates…", + → Apple Development.
2. Connect the iPad by cable, unlock it, and tap "Trust This Computer".
3. On the iPad: Settings → Privacy & Security → Developer Mode → on. It restarts; confirm.
4. Pair it with the host: `ssh <host> 'gjetr pair --name ipad --json'` and open the link on the iPad
   (or paste the endpoint on the pairing screen).

Then, each time:

    scripts/install-ipad.sh            # finds the team and the paired device; TEAM=… / a UDID to choose

The first time, the app does not open until the iPad trusts the developer: Settings → General → VPN &
Device Management → the Apple ID → Trust. A free profile lasts 7 days; run the script again after that.

## On the Mac (Mac Catalyst)

The same app through Mac Catalyst, in the Mac idiom. `scripts/mac.sh` builds it signed, puts it in
`/Applications` and starts it (step 1 above first). Pair it as the iPad: `gjetr pair --name mac --json` on the host, the endpoint on the pairing
screen. The link stays up while the app runs, also hidden or minimised.

- `~/.config/gjetr/settings.json`: the settings, the docked panels and the host's address (the token is in the
  Keychain). Changes apply at once, both ways; keys the app does not know are kept. A file that does not parse is
  left alone.
- `~/.config/gjetr/keys.json`: shortcuts over the defaults, as Herdr's: `{"global": {"cmd-e": "focus.agents",
  "cmd-k": null}}`. `null` takes a default away. Every chord needs `cmd`. The actions and defaults are in
  `Core/Sources/KeyMap.swift` and in the menus.
- In the terminal the left Option is Meta, the right one writes the layout's characters (`@ $ | [ ] { }`).

For another Mac, one that is not in your profile: `scripts/mac.sh --share` builds without a profile, signed with your
certificate. Copy the app over with `scp` or `rsync`. It has no Keychain, so the pairing with its token is in
`~/.config/gjetr/pairing` (0600).

Without a certificate: `scripts/mac-test-build.sh` builds (`… test` runs the tests), and `scripts/mac-drive.sh
<folder>` plays a `steps.json` of keys in that build against a real host (`App/Sources/Mac/MacDriver.swift`).

## Debug launch arguments (Debug builds)

| Argument | Does |
| --- | --- |
| `-GjetrEndpoint <url>` | pairs with this endpoint at launch |
| `-GjetrOpen term:<addr>` | opens that agent in the middle |
| `-GjetrStart agent:cwd:name` | starts an agent through `term.start` |
| `-GjetrPrompt '<text>'` | types and sends a prompt in the open session's own box |
| `-GjetrTermType '<text>'` | types into the terminal once (`\e`, `\r` escapes) |
| `-GjetrDump YES` | logs the middle page's text every 5 s |
| `-GjetrFocus YES` | focuses the prompt box (the keyboard comes up) |
| `-GjetrLeave <s>` | leaves the agent that long after `-GjetrPrompt` (its alerts are not held back) |
| `-GjetrKill <addr>` | kills and removes that agent (`term.stop how=kill`): only the run's own |
| `-GjetrNoNotificationPrompt YES` | does not ask for notifications |
