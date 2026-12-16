# Device checklist (manual, on a real phone and watch)

There is no emulator on the build machine, so the Android adapters (WebRTC, Telecom, the foreground
services, the Data Layer) are checked by hand against a real host. Drive the phone with Whip.

## Setup

1. Build: `cd android && mise exec -- ./gradlew :app-phone:assembleDebug :app-wear:assembleDebug`.
   Both APKs must be signed with the same key (debug builds from one machine are).
2. Install: `adb install -r app-phone/build/outputs/apk/debug/app-phone-debug.apk`, and the watch APK
   on the watch (`adb -s <watch> install -r app-wear/build/outputs/apk/debug/app-wear-debug.apk`).
3. Host: `gjetr-live serve` (or `serve --fake` for the signaling items only) on a machine the phone
   reaches over Tailscale. Pair: `gjetr-live pair --name phone`; paste the endpoint in the app.

Note for each item: pass/fail, device, Android version, and `adb logcat -s GjetrMedia GjetrTelecom GjetrCallService`
on failure.

## Phone

- [ ] **Pairing**: the app shows "Connected to <host>" and the host's lines within a few seconds.
- [ ] **Call connects**: tap CoS. Mic permission prompt on first call; the in-call screen goes
      Calling → Connecting → In call; you hear the voice and it hears you; captions appear.
- [ ] **System call surface**: the CallStyle notification shows the line name and a chronometer;
      the call shows as an ongoing call in the status bar.
- [ ] **5 min in the background**: lock the screen mid-call and talk for 5 minutes. Audio continues
      both ways (A8: the service keeps the mic in the background).
- [ ] **Mute**: in-app mute and the notification's Mute action both silence the mic (host log shows
      `call.state{muted}`); unmute restores it.
- [ ] **Bluetooth headset**: connect a headset before and during a call; audio moves to it.
- [ ] **Switch route**: the in-call route chips (earpiece/speaker/Bluetooth) switch the audio through
      Telecom (A8: WebRTC follows Telecom's route without setCommunicationDevice).
- [ ] **Hang up from the system surface**: the notification's hang-up button ends the call; the host
      logs `call ended: hangup`.
- [ ] **Call again**: dial the same line again; the voice continues from the previous call.
- [ ] **Incoming GSM call**: during a call, receive a normal phone call. Note what happens to our
      call (hold, end, or both audio streams) and whether it recovers after the GSM call.
- [ ] **Host idle**: stay silent for 2 minutes; the host ends the call (idle) and the app says so.
- [ ] **Link drop**: toggle airplane mode for 10 s mid-call; the call survives (grace 30 s). For
      longer than 30 s, the app ends the call with "lost the host".
- [ ] **Attention**: with no call open, send `gjetr-live ask "…"`; when the answer is waiting, a
      notification names the line (not the content).

## Phone, round 2 (spec 03-telefon-ux)

Needs a host with the spec-03 protocol (`line.read`, `line.history`, `line.heard`, `held`). On an older
host the lists still work, the terminal and message screens show an error, and hold only holds locally.

- [ ] **Home**: CoS is a card at the top with its state and "N unheard"; under it the hc sessions with
      title, `where`, machine, agent and a state tag. A session waiting for you shows a red "Needs you".
- [ ] **Sort**: the list icon switches Tilstand / Navn / Nylig. Under Tilstand: waiting, working, done,
      idle, offline, newest first within each. CoS stays on top in all three.
- [ ] **Machine filter**: chips "All" + one per machine (e.g. desktop, server, workstation). Picking one
      filters; CoS stays. Kill the app and reopen: the same chip is still selected.
- [ ] **Read a terminal without calling**: tap a session. The terminal opens at the bottom, monospace,
      and updates about every 2 s (watch the host log for `line.read`). Scroll up: it stops following and
      "To bottom" shows. Background the app: `line.read` stops; foreground: it starts again.
      "Wrap lines" toggles wrapping.
- [ ] **Send text**: type in a session's field and send; the session gets it (`line.send`).
- [ ] **CoS messages**: tap the CoS card. The log shows said / heard / delegations / results, oldest
      first, unheard results highlighted "New". A result counts as read only after it has been on screen
      (half the row, or half the viewport) for about a second with the app in front; results scrolled out
      of view stay unheard. Back on home, the count drops by the ones you read. Call CoS: the voice does
      not read those out again.
- [ ] **Read only what you saw** (v0.2.1 fix): have two CoS results arrive while a CoS call is on hold,
      far enough apart in the log that only one fits on screen. Open the log, look at only one, go back,
      resume the call. The voice reads out the other one; the unheard count showed 1 before resuming.
- [ ] **Attention notification** opens the line it is about (CoS: the message log).
- [ ] **Call screen**: dial from home; the call screen opens full screen with name, status and a ticking
      time, captions, Mute / Hold / route chips / Hang up.
- [ ] **Call bar**: minimise (arrow top left). On every other screen a bar at the bottom shows the line,
      the time, Mute and Hang up; tapping it goes back to the call. Open a session and read its terminal
      while talking: audio continues.
- [ ] **Call another line during a call**: tap the phone icon on another line; a dialog asks to hang up
      and call; the new call starts (the old service must have stopped; note if it doesn't).
- [ ] **Notification buttons**: the CallStyle notification shows Hang up, Mute/Unmute and
      Hold/Resume; each works and the label flips. Tapping the notification opens the call screen.
- [ ] **Hold**: hold from the app and from the notification. The other side hears nothing and you hear
      nothing (mic and playout off); host logs `call.state{held:true}`; results that arrive meanwhile are
      not read out, and are read out after Resume. Mute, hold, resume: still muted.
- [ ] **System hold**: during a call, take a GSM call. Our call should go on hold (Telecom
      `onSetInactive`: status "On hold", host logs held). End the GSM call: note whether Telecom resumes
      ours on its own (`onSetActive`) or you have to tap Resume.
- [ ] **Hold in the system UI**: if the dialer or a car/watch shows our call, its hold button holds and
      resumes it (`setInactive`/`setActive` accepted; `adb logcat -s GjetrTelecom` shows no "telecom refused").
- [ ] **Assistant entry**: Settings → Apps → Default apps → Digital assistant app lists gjetr-live and it
      can be chosen. Settings in the app says "Gjetr is the digital assistant."
- [ ] **Assistant gesture, "Call Chief of Staff directly"**: with the app killed, long-press power (or swipe
      from the corner). The app opens and calls CoS once the host is connected (within 10 s). With a call
      running, the gesture opens the call instead.
- [ ] **Assistant gesture, "Open the app"**: switch the setting; the gesture only opens the app on home.
- [ ] **Settings screen**: the cog on home opens it; host and address, Bytt endepunkt / Koble fra, the
      watch field, assistant choice, machine filter and sort (the same values the chips use), version.

Since round 3 the home list, its sort and the bottom call bar are gone (replaced by the drawers and the
strip on top below); the items on CoS messages, sending text, notifications, hold and the assistant still apply.

## Phone, round 3 (spec 04, herdr client phase 1)

Needs a host with `workspace` and `term` (`herdr-client-host`). `gjetr-live serve --fake` gives 3 machines
(one unreachable), 2 spaces and 6 terminals: `t1` replays a Claude Code recording, `t2` a Codex one and flips
working/done every 10 s, keys are echoed. Then repeat the terminal items against a real hc host.
Logs: `adb logcat -s GjetrMedia GjetrTelecom GjetrCallService` plus the host's.

Layout and drawers
- [ ] **Launcher**: the app is called "Gjetr"; the assistant entry too.
- [ ] **Strip on top**: without a call a narrow strip under the status bar shows the line in the middle
      (or CoS), "Call" and "N waiting" when agents wait. Nothing is covered by the status bar or the notch.
- [ ] **Left drawer**: ☰ opens it. Machine chips "All" + one per machine; the unreachable one is grey with
      "unreachable: <why>". Spaces → tabs (an unnamed tab shows its number) → terminals with state dot,
      agent or "shell", and "Pinned". "Outside spaces" lists the rest by machine and folder. Picking a machine
      filters; it survives an app restart. Settings sits at the foot.
- [ ] **Right drawer**: 👤 opens it, with a badge counting waiting agents. CoS first, then pinned, then
      waiting (orange, with its short message) → done → working → idle. On the fake host `t2` moves between
      done and working every 10 s without the list jumping elsewhere.
- [ ] **Long press in the right drawer**: Pin/Unpin, Mark unread, Call. Pin: the row moves up and stays
      after a restart (host `herdr.pinned`). Merk som ulest: herdr-app shows it unread too. An error shows under the row.
- [ ] **Gestures vs. back**: with CoS, the native view, the call screen or Settings in the middle a sideways drag from
      anywhere opens a drawer: rightward the workspace, leftward the agents (the right one used to open only
      from 👤). Over a terminal only a drag from an edge does. A swipe closes an open drawer. Back closes an
      open drawer first, then leaves the app. Note any clash with Android's back gesture on the edges.
- [ ] **Workspace folded**: spaces and "Outside spaces" start folded with a count (and an orange dot when an
      agent in them waits); a tap folds them open and shut. A tab with one terminal shows just the terminal.
- [ ] **Machine filter in the agent drawer**: the same chips as the workspace, one choice for both; CoS
      always stays; the choice survives a restart.
- [ ] **CoS native view field**: write from the native view; the request shows up in Messages and becomes CoS's next turn in the native view.

Terminal
- [ ] **Open a terminal** from either drawer: "Attaching to the terminal…" then the screen. The agent redraws to
      the phone's width (active viewer, reflow); on the desktop herdr-app it shrinks to the phone's size.
- [ ] **Rotation and keyboard**: rotate; the agent redraws to the new width. Raise the keyboard; the grid
      shrinks and the agent redraws (RESIZE). Leave the terminal: the desktop gets its own size back.
- [ ] **"Just look"**: toggle it on; the desktop keeps its size and the phone shows the host's grid (termlib:
      exact; Ghostty: font fitted, note how it looks). The key rail and write field go away. Toggle off: back
      to active viewer. Survives a rotation.
- [ ] **Write mode vs keys**: on an agent with a line the field at the bottom sends with `line.send`.
      "Keys" (or a tap in the terminal) switches to the soft keyboard and the rail.
- [ ] **Rail and latches**: Esc, Tab, arrows (hold to repeat), PgUp/PgDn, / - | ~, Enter. Ctrl once: the
      next key only (Ctrl+C interrupts). Ctrl twice: locked until a third tap. Alt the same. Ctrl from the rail
      with a letter from the soft keyboard. On Claude Code the extra row has "⇧Tab mode" and "Esc Esc".
- [ ] **IME**: type letters outside ASCII (æøå, é, ß), autocorrect words and swipe typing; check nothing doubles and
      backspace works. Note the keyboard you used.
- [ ] **Bluetooth keyboard**: connect one; the rail hides, keys and Ctrl combos go straight through.
- [ ] **Background**: home the app; the host log shows `term.detach` within a second. Come back: re-attach and
      a fresh paint.
- [ ] **Link drop**: airplane mode 10 s with a terminal open: "Waiting for the host…", then it re-attaches by
      itself after the link is back.
- [ ] **Credit**: `cat` a big file (or `yes | head -c 20M`) on mobile data. The screen keeps up or catches up
      with a repaint; no growing lag, no crash. Switch Wi-Fi → mobile mid-stream.
- [ ] **Terminal ends**: `exit` in a shell; "Terminal closed: <reason>" shows.
- [ ] **Older host** (main's `gjetr-live serve`): the drawer on the right lists lines; a session opens the
      2-second `line.read` view with "The host does not stream terminals; …".
- [ ] **Seen**: with a done agent in the middle, screen on and the app in front, herdr-app marks it seen
      (`herdr.seen`). With the screen off or the app in the background it is not marked.

Call strip
- [ ] **Call from the strip**: calls the line in the middle, or CoS when the middle has none. A long press
      lists the lines to pick one.
- [ ] **In a call**: the strip grows (0.3 s) to line · time · Mute · Hold · route · Hang up, with one
      caption line under it; colour follows held/muted. A tap opens the full call screen; minimise returns.
      Open terminals and drawers during the call: audio continues, the strip stays.
- [ ] **Telecom**: hold from the strip and from the notification agree; the route button cycles
      earpiece/speaker/Bluetooth.

Ghostty vs termlib (Settings → Terminalmotor; same live Claude Code session, compare side by side)
- [ ] **Flicker in redraws**: Claude Code redraws with synchronized output (DEC 2026). Ghostty should show no
      half-drawn frames; note how termlib looks during a long answer and the spinner.
- [ ] **IME** on each: the same IME items as above.
- [ ] **Scrolling**: fling through the history; scroll back while output arrives; note jank.
- [ ] **Emoji and box drawing**: Claude's frame, ✳ titles, emoji in output, wide characters; alignment and
      gaps between box lines.
- [ ] **Battery**: 15 min with a busy agent on screen on each engine; note the battery drop (Settings →
      Battery) and whether the phone gets warm.
- [ ] **Switching engine** with a terminal open re-attaches and repaints without a crash.

## Phone, round 3 phase 2 (spec 05 the native view, spec 04 phase 2)

Needs the host from `herdr-client-host-2` with a Claude Code agent (session hook installed) and a managed
Codex agent on the host's machine.

The native view
- [ ] **Default tab**: a Claude agent with the hook and a managed Codex open on the native view; a plain Codex or a
      Claude without the hook opens on Terminal, with the native view grey and the host's reason under the tabs.
- [ ] **Return and send** (U93-U94): Return makes a new line with Gboard and SwiftKey; Ctrl+Enter and the
      Send button send with a physical keyboard; the keyboard stays up after Send.
- [ ] **Following** (U51): open and close the keyboard while an answer streams; following stays on and
      "↓ New messages" doesn't show up by itself. Drag up: following stops and the button counts new rows.
- [ ] **Horizontal scroll** in code, tables and diffs (O16, 04 §10): a sideways drag in a code block
      doesn't swallow vertical swipes and doesn't open a drawer; the edge swipe still opens the drawers.
- [ ] **Performance** (§6.8): JankStats or Macrobenchmark scrolling a 50-turn session; first draw of a
      large snapshot; battery for 15 min with the native view open on a busy agent.
- [ ] **Reading place** (U53): The native view → Terminal → the native view, a drawer open and closed, and screen off and on all
      come back to the same row with the draft intact.
- [ ] **Markdown** on real Claude answers: long tables, nested lists, GitHub alerts, code blocks with very
      long lines, links (Custom Tabs) and paths (copied with "Path copied").
- [ ] **Diffs** are readable at 400 px width, folded per file, colours on light and dark theme.
- [ ] **TalkBack**: the waiting card, the status icons, the group sentence, "Working…" announced politely.
- [ ] **Load earlier turns** keeps the row you were reading at the same place.
- [ ] **Innhold** (≣) jumps to a turn and a heading.
- [ ] **Codex approval from the card**: Allow, Deny and "Allow for this session" (when offered) reach Codex;
      the card shows "Sent: …" and goes when Codex moves on.

Notifications
- [ ] **Needs you**: an agent that blocks notifies once (high priority), not while it's in the middle
      with the app in front; it goes away when the agent moves on.
- [ ] **Allow/Deny from the lock screen** (Require a tap on, a decidable Codex request): the answer goes
      through WorkManager with the app in the background; answering first on the PC gives "Already answered".
- [ ] **No buttons** when Krev trykk is off, or for a Claude question.
- [ ] **Ferdig** shows the answer's first line when unlocked and only the agent and "Done" on the lock
      screen.
- [ ] **Open** opens that agent in the middle; **Call CoS** calls its line.

Start, stop, settings
- [ ] **＋ Ny agent**: Codex (managed) starts with the native view; Codex (vanlig terminal) starts a terminal running
      `codex` with Terminal only; Claude and shell start in the picked folder and space.
- [ ] **Stopp** asks first and removes the terminal; **Avbryt** stops a working agent's turn.
- [ ] **Krev trykk for godkjenning** toggles on the host and shows the same value on a second phone.
- [ ] **Installer Claude-krok** asks first, then a new Claude in that machine gets the native view.

## Phone, parking (design 06)

Set "Park the call after" to 10 s in Settings, call CoS and give it something that takes a minute
(or call "Slow (test)" on `serve --fake`, which answers after 20 s). Logcat tags: GjetrParkedMic,
GjetrMicTap.

Parking
- [ ] **Parks**: 10 s after the last words with the job running, a short falling tone; the strip and the
      notification say "Waiting for CoS …", the call stays in the system (call chip, Bluetooth headset
      still shows a call, the audio route is unchanged).
- [ ] **Not while talking or listening**: it does not park while the voice speaks or while you talk, and
      not on a call with nothing running (that one still closes as idle after the usual time).
- [ ] **Av**: with "Park the call after" on Av it never parks.
- [ ] **The mic indicator** stays on while parked (the phone listens for you), and goes off on mute or
      hold.

Coming back
- [ ] **On the answer**: the call wakes by itself, a short rising tone, and the answer is said.
- [ ] **On a tap**: tapping the strip, "Talk now" on the call screen, or the notification brings the
      voice back with the rising tone; it asks or waits for you.
- [ ] **On speech**: start talking to a parked call with a full sentence ("Hi, how is the job
      going?"). The voice comes back without a tone and answers the whole sentence, first words
      included. Logcat: "speech: N ms kept", "first buffer … ms after the start", "caught up …".
- [ ] **Lookback over Bluetooth**: the same with a Bluetooth headset as the route.
- [ ] **Hand-over without a gap**: speak a long sentence just as the voice reconnects; no words are lost
      or doubled at the hand-over from the parked mic to WebRTC (the parked mic must stop at WebRTC's
      first buffer, not fail it; note the phone model and Android version).
- [ ] **No false starts** from room noise, a TV at normal volume, or typing; note what does start it.
- [ ] **Hold**: a held parked call does not wake on an answer; taking it off hold brings the answer.
- [ ] **Mute**: a muted parked call does not listen; the answer still wakes it.
- [ ] **Hang up while parked** from the strip, the notification and the headset; the mic indicator goes.
      The host's journal names who: `ended: hangup (user, parked)`, `(notification, parked)`,
      `(telecom, parked)` for the headset, car or watch.

Staying parked (13 Dec 13:14:50: a parked call ended "hangup" 12 s after parking)
- [ ] **Stays up for minutes**: park, keep quiet for 3 min with the job running; the call is still there
      and the host journal has no `ended:` line. If it ends, the journal says why in brackets
      (`bad-media` would be an older app; `telecom` the system/headset; `service-gone` the service died).
- [ ] **The park tone does not wake it**: right after parking, on speaker and on the earpiece, the call
      stays parked (no `resuming (speech)` within 2 s in the journal while you are quiet).
- [ ] **A failed resume stays parked**: with the host unreachable (Wi-Fi and data off for 30 s), talk to
      the parked call; it stays "Waiting for …" and is not hung up. Turn the network on and talk again:
      the voice comes back. Logcat GjetrParkedMic: "listening again".
- [ ] **Speech after a wake that failed**: talk again 30 s after a start that did not bring the voice
      back; it still wakes (the mic does not go deaf after its 20 s hand-over limit).
- [ ] **Old host**: against a host without `park`, nothing changes (no setting shown, never parks).

## Hybrid preview (F0, design 07)

Settings → Hybrid preview → Open hybrid preview. The middle is the Gjetr plugin's native view in a WebView
(a made-up session, twelve rounds long, no host); the right drawer is the agents panel (variant A) as web
content in a native drawer. Nothing here reaches an agent. The outcome is a go or stop for each of the two:
the native view in a WebView, and lists as web content in the drawers.

Native view
- [ ] **Prompt box with the keyboard**: tap the prompt box; the keyboard comes up and the box sits right
      above it, nothing hidden behind the keyboard. Close the keyboard; the box goes back to the bottom.
- [ ] **Send keeps the keyboard up**: type something and tap Send (a toast-like notice "Sent: …" in the
      page); the keyboard stays up and the box keeps focus.
- [ ] **Return is a new line**: Return on the keyboard adds a line in the box, it does not send.
- [ ] **Scrolling a long session**: fling up and down through the whole session; smooth, no blank tiles,
      no jumps when it settles. Code blocks and the table scroll sideways on their own.
- [ ] **Text selection and copy**: long-press a word in an answer, drag the handles, Copy; paste it in the
      prompt box. The copy buttons under a turn work too.
- [ ] **Back gesture**: back with the drawer closed leaves the preview to Settings; with the keyboard up
      the first back closes the keyboard.
- [ ] **Insets**: the page clears the status bar, the notch/camera cut-out and the gesture line; in
      landscape too. The bars' background matches the page.
- [ ] **System font size**: set the system font size larger (Settings → Display), reopen the preview; the
      page's text follows it, and the prompt box and buttons still fit.

Lists as web content (the agents drawer)
- [ ] **Swipe in**: from the right edge (or the handle there) drag left; the drawer follows the finger and
      settles open when let go past half or flung. A drag that starts on the page's middle does not open it.
- [ ] **Swipe out**: over the open drawer drag right; the drawer follows and closes. The page does not
      scroll or select text while the drawer moves, and a vertical drag never moves the drawer.
- [ ] **Scrolling the list**: fling the list up and down in the open drawer; smooth, with no drawer jitter.
      The machine chips and the four view buttons respond to taps.
- [ ] **First frame**: the first time the drawer slides in, its list is already drawn (no white or empty
      panel, no pop-in). About 4 s after opening the preview a toast gives the time to first paint for both
      pages; note the numbers.
- [ ] **Closing otherwise**: a tap on the dimmed strip left of the drawer closes it; so does back.
- [ ] **Edge versus system back**: with gesture navigation, a swipe from the very edge at the handle's
      height opens the drawer; elsewhere on the edge it may be the system's back (it leaves the preview).

## Native view on the web engine (F2)

Settings → Native view engine → Web (preview). Classic is the default and stays the app's own view; switch
back to it to compare. Use one Claude Code agent with its session hook and one managed Codex agent.
Headless Chromium has run the same bundle against recorded host frames (`node apps/ui/live.mjs`); what
follows is what only a phone and a live host can show.

Opening and following
- [ ] **Opens**: tap an agent, the native view tab. The plugin's view shows the session in a second or two: the agent's
      header, the last turns, the prompt box. No blank page, no "This page needs the Gjetr app" line.
- [ ] **Streams**: send the agent work from the terminal or the desktop. Its turn grows in the view as it
      runs (tools group, text appears), and the status line says Working… while it works.
- [ ] **Link drop**: turn Wi-Fi off for 10 s and on again while the agent works. The view catches up with
      what happened meanwhile, with no doubled or missing turn.
- [ ] **Earlier turns**: in a long session scroll to the top; "Load earlier" (or the bar there) brings 20
      older turns above, and the place you read stays put.
- [ ] **Theme and font size**: the view follows the system's dark/light theme and font size.
- [ ] **Looked at**: while the view is open the agent counts as seen (its unread mark in the drawer clears),
      as with Classic.

Sending
- [ ] **Prompt, idle agent**: type a prompt, send. It shows as sent, and the agent's turn starts.
- [ ] **Prompt while working**: send one while the agent works. It waits in the queue row under the turns
      ("Queued for the next turn"); when the turn ends it goes by itself. Send now on the row steers the
      running turn instead; Discard drops it.
- [ ] **Stop**: while the agent works, the stop button interrupts it.
- [ ] **Keyboard**: the prompt box stays above the keyboard; the turns are not hidden behind it.
- [ ] **Model, effort, mode**: where the host offers a picker, the chip under the box opens it, and a pick
      changes the setting (check in the agent's terminal).

Waiting cards
- [ ] **Codex command**: make Codex ask to run a command. The card shows the command and its folder. Allow
      runs it; Deny refuses it; the card goes once the agent has its answer.
- [ ] **Claude question or permission**: the card shows what is asked, says to answer in the terminal, and
      Open in terminal switches to the terminal tab (this host does not take Claude answers from the view).
- [ ] **Trust prompt** (a new folder): the card's button trusts it, as Enter in the terminal would.

Safety and failure
- [ ] **Links**: a link in an answer opens in a Custom Tab, not inside the view. No picture in an answer is
      loaded; it shows as a link.
- [ ] **No session**: an agent whose session the host cannot read shows the reason and Open in terminal.
- [ ] **Leaving**: switch to another agent and back, and lock and unlock the phone; the view comes back on the
      right session each time.
- [ ] **Memory**: with the view open for 10 minutes on a busy agent, the app stays smooth (note if it
      slows or the page reloads blank).

## New interface (F3a)

Turn it on in Settings → Interface → New (preview); Classic is the default and should look as before, now in
English. Compare each screen with the gallery's shots (`apps/ui/shots/`). Note anything that differs.

Frame and bar
- [ ] **Theme**: Night, Day and System on the settings page each repaint the bar, panels, settings and the
      native view; the status bar icons stay readable in both.
- [ ] **Text size**: 85 %–150 % scales the bar, panels and settings; the terminal follows its own font
      size setting (9–18), not the text size.
- [ ] **Bar**: the agent's mark in its ring (spins while working, dot when done, halo when it needs you), its
      name, and machine · folder below. The pill counts what needs you and what finished; a tap opens the agents
      panel.
- [ ] **View icon**: on an agent with a native view, the icon switches between the native view and the
      terminal. The agent stays in the view it was left in until the app restarts. A new agent opens in the
      default for its type (Settings → Views: Claude Code, Codex).
- [ ] **Back**: from the terminal, Back goes to the native view only when that is the agent's default.
- [ ] **No buttons for the panels**: they open with a swipe from either edge (anywhere in CoS and the native
      view; from the edge only over the terminal).

Call
- [ ] **Two lines** (default): during a call the strip sits above the bar: line, state (Ringing, Listening,
      Speaking, Muted, On hold, Parked), time, mute, hold, hang up. Mute and hold are dimmed while ringing.
- [ ] **Caption**: one line under the strip while something is said, gone about 4 s after it ends.
- [ ] **Elsewhere**: open another agent during the call. The strip shows an arrow; a tap goes back to the
      call's line. On the call's own line a tap opens the call screen. A tap on a parked call resumes it.
- [ ] **One line**: Settings → Top bar → One line. The call is a pill in the bar (mute icon, time opens the
      call screen, hang up).
- [ ] **Call button**: with no call, the phone in the bar calls the agent on screen (or CoS); a long press
      picks a line.

Panels
- [ ] **Real data**: both panels show this host's agents, shells and spaces, with ages that move.
- [ ] **Sorting**: Needs me, Space, Machine and Recent; the pick survives a restart. Grouping by machine is
      only offered under All.
- [ ] **Machine chips**: shown only with more than one machine; one pick for both panels and the settings.
- [ ] **Chip drag (F0 bug)**: with enough machines that the chips scroll, a sideways drag on them scrolls
      the chips and does not close the panel. A sideways drag below them still closes it.
- [ ] **Rows**: ring, dot, edge and tag indicators, roomy and compact density all redraw at once.
- [ ] **Tap and long press**: a tap opens the agent and closes the panel; Back reopens the panel. A long
      press gives Open, Pin/Unpin, Mark unread, Call, Interrupt (while working) and Stop (asks first).
- [ ] **New agent** from the agents panel and from a space in the workspace panel.
- [ ] **Foot of the workspace panel**: the bell switches notifications on and off (stored only for now;
      nothing is posted differently yet), the gear opens settings.
- [ ] **Smoothness**: the panels slide in drawn, not blank, the first time and after a minute in the
      background.

Settings page
- [ ] **Rows**: every row changes what it says and survives a restart. Keys on the rail (10/11) is only
      stored; the rail comes in F4.
- [ ] **Host**: the Host and Voice rows open the Classic settings (pairing, approval, parking, hook, watch,
      assistant gesture, engines). Back returns to the settings page.
- [ ] **Back to Classic**: Interface → Classic in the page's Preview section switches at once.

## Background connection and notifications (F3b)

Compare with the gallery's notifications page (`apps/ui/shots/09-notifications.png`) and the notification
settings (`10-settings-notifications.png`, `13-shell-settings-notifications.png`). None of this has run on a
phone: the decisions (what notifies, the texts, the order, the permanent notification's states) are unit
tested, the drawing is not. Note anything that differs, and what Android itself shows.

Background connection
- [ ] **Turn it on**: Settings → Notifications → Stay connected in the background (off by default). On
      Android 13+ the app asks to notify first if it may not. A permanent notification appears at once.
- [ ] **Swipe the app away** from recents: the permanent notification stays, and an agent that becomes blocked
      a few minutes later still notifies. Leave the phone locked on the table for 30 min and try again (Doze).
- [ ] **Reboot the phone**, and **install an update over it**: the connection comes back by itself (boot and
      package-replaced receivers), without opening the app.
- [ ] **Battery**: the settings row says Unrestricted or Optimised and opens Android's battery list. Note
      whether the link survives a night with optimisation on; if not, we need the stronger prompt.
- [ ] **Battery use** over a day with it on (Settings → Battery → Gjetr). The host pings every 10 s.
- [ ] **Turn it off**: the permanent notification goes, and the service with it.

The permanent notification
- [ ] **One line**: collapsed it reads "Gjetr · Connected · 4 need you" with the counts below, and the round
      green phone on the right is there also collapsed. It sits low and silent among the others.
- [ ] **Call CoS**: the green phone opens the app and calls the Chief of Staff (permissions as from the app).
- [ ] **Opened**: counts ("4 need you · 2 done · 1 working", or "All quiet · 6 working"), machines ("xl and mac
      connected · vps unreachable"), Mute 1 h and Disconnect below.
- [ ] **Mute 1 h**: header "Muted until HH:MM", Unmute; no agent notification sounds until then; the agents
      panel shows "Notifications off"; after the hour it is back to Connected by itself.
- [ ] **The bell** in the workspace panel's foot: off gives "Notifications off" here and in the agents panel,
      and Turn on brings them back.
- [ ] **Link down** (stop the host, or turn off Tailscale): "Reconnecting… / No link to xl / Last heard at
      HH:MM", red; Retry now tries at once. Start the host: back to Connected, and what happened meanwhile
      notifies.
- [ ] **Disconnect**: the notification and the agent notifications go, the link closes; opening the app
      connects again and brings the background connection back.
- [ ] **On a call**: there is one notification, the call's (Hang up, Mute, Hold). After hanging up the
      permanent notification is back, with no gap and no second notification. Try calling with the
      background connection off as well: as before.
- [ ] **Android 14+**: the permanent notification can be swiped away; note whether it comes back on its own
      at the next change (it should, as it is redrawn).

Agent notifications
- [ ] **Channels**: Android's settings for Gjetr list Needs you, Errors, Done, Connection, Call (and Chief of
      Staff answers); sound and pop-up per kind work there; Sound and vibration on the settings page opens it.
- [ ] **Permission (Codex command)**: pops up with sound; title "<name> needs permission", text the command,
      machine · space in the header, the agent's mark in an amber ring as the large icon; Allow, Deny, Open.
- [ ] **Allow and Deny behind the unlock**: on the lock screen, Allow asks for the unlock, then answers;
      the notification then says "Sent: Allow" (or "Already answered") without sounding again.
- [ ] **Answer from the notification off**: only Open.
- [ ] **Claude permission and questions**: Open only (the host cannot take those answers yet).
- [ ] **Error**: an agent that stops with an error: "<name> stopped", red ring, Errors channel, Open.
- [ ] **Done**: silent, no pop-up; two or more finished agents are one notification ("a, b and 2 more", "4
      done") that one swipe clears; an agent you open drops out of it.
- [ ] **Order in the shade**: newest need first, then errors, then done, in one group; the permanent one
      below them.
- [ ] **Lock screen**: Show all shows what it asks; Hide what it asks shows "Unlock to see what it asks".
- [ ] **What is sent**: each switch on the notifications page stops its kind; workers (agents with a parent)
      do not notify by default; the agent on screen does not notify unless turned on; During a call holds
      them back; quiet hours (23–07) hold all but needs you when "Needs you gets through" is on.
- [ ] **Machine unreachable**: Errors channel; it goes when the machine is back.
- [ ] **Classic interface**: Settings → Notifications has the bell and the background switch, and the
      notifications behave the same.

## Terminal rail and CoS (F4)

Compare with the gallery's terminal page (`apps/ui/shots/08-terminal.png`). Use a throwaway shell or agent
terminal started for the test, never a real agent's prompt.

Terminal
- [ ] **No old chrome**: an agent's terminal has no Watch only, Type or Keys toggle and no "Message <agent>"
      field; the terminal runs from the top bar to the rail.
- [ ] **Typing**: a tap in the terminal brings the keyboard up and typed text goes in; the keyboard key on
      the rail hides and shows it and has its underline while it is up; Back that hides the keyboard leaves
      the key in step.
- [ ] **Rail**: one row, eleven keys by default (ctrl, alt, shift, esc, tab, direction, /, ~, -, Enter,
      keyboard); Settings → Keys on the rail → 10 drops `-` and the keys widen. Keys keep their shape.
- [ ] **Latches**: one tap outlines with a dot and holds for one key; two taps fill and lock; a third
      releases. Ctrl then c interrupts; Shift then Tab is Shift-Tab (Claude Code's mode changes); Esc twice
      is Esc Esc.
- [ ] **Enter** sends Enter and leaves the keyboard as it was.
- [ ] **Symbol key**: a tap types `/`; a hold opens the second row above the rail; a tap there types and
      the row stays; a hold on a character closes the row and the symbol key types it from then on (also
      after a restart); a hold on the symbol key closes the row.
- [ ] **Cross, tapped**: opens and stays, around the key with the keyboard up (over the keyboard's top
      row), above the rail with it down; each key sends once, repeats while held; the middle closes it.
- [ ] **Cross, held and dragged**: the cross shows while the finger is down; a key goes as the finger
      enters it and repeats while it stays; letting go closes. Keyboard down: the finger steers by how far it
      moved from where it landed.
- [ ] **Both engines**: the same with Settings → Terminal engine → termlib.
- [ ] **PgUp/PgDn/Home/End** in Claude Code and Codex: note what each program does with them.

Seen on the S22+ (Android 16, 14 Dec, builds 123/124 before adb dropped): CoS without the segmented
toggle, the top bar icon switching Messages to the web native view (its Codex thread, first snapshot 149 ms
after page start), and a cold 1700-line Claude session showing "No turns in this session yet." for about
4.5 s and then the "offset" banner (the host was still on the old code). Not seen: anything on the rail.
Once, right after an install and cold start on CoS's native view, the top bar area was blank for at least
5 s while the page drew below it; adb dropped then, so it is not explained. Check it first.

CoS
- [ ] **One icon**: CoS opens on its native view (the web engine's, its Codex thread); there is no
      [Messages | Native] toggle in the pane. The top bar's view icon leads to Messages (a temporary entry
      until the voice strip's conversation view) and back. (Toggle seen working; opening on native not yet
      seen with the top bar drawn, see above.)
- [ ] **Prompt box**: text typed in CoS's native view goes to CoS's queue, as Messages' field did.

Native view loading
- [ ] **Loading**: a long session opened cold shows "Loading the session…", not "No session yet." or "No
      agent in this pane.", and then its turns, with no "No turns in this session yet." in between.
- [ ] **No false banner**: a live, growing Claude session never shows "Could not read this transcript"
      with "offset N: the file has N-1 lines" (needs the host restarted on this code).

## Hold music (issue #2)

One ad-free stream (picked on the call screen or in Settings → Hold music; ABM Lofi by default), played
in the earpiece or on Bluetooth (never the speaker) while the line waits. Logcat tag `GjetrHoldMusic`
says when a stream fails.
- [ ] **Hold**: Hold starts the music within a few seconds; Resume stops it at once and the voice is clean.
- [ ] **Parked**: the music starts after the park tone, and stops when the answer comes, on a tap and on
      speech.
- [ ] **Not on the speaker**: switching to the speaker while held stops the music at once; back to the
      earpiece starts it again.
- [ ] **No false wake**: on the earpiece, the music alone never wakes a parked call.
- [ ] **Routes**: heard in the earpiece and on Bluetooth (on Bluetooth it goes over the call channel and
      will sound thin; note how thin).
- [ ] **Call screen toggle**: "Hold music" off stops what plays and keeps it off on the next hold, also
      after a restart; on starts it again while held.
- [ ] **Streams**: each of ABM Lofi, Nightride Chillsynth and Ambient Sleeping Pill plays from the call
      screen's picker, with no ads; picking one while held switches at once; a made-up address (Settings)
      plays nothing and the call goes on.
- [ ] **Volume**: the music sits below speech; note whether it is too loud or too quiet on the earpiece.

## Larger screens (issue #10)

The frame on a tablet and a phone held sideways: each side panel docks on its own with the pin in its
header, a docked panel is resized by its edge, a Chief of Staff's call sits on its row in the docked agents
panel, and settings is two tiers. Where things go is `frame/FrameLayout.kt` (fixtures/frame/layout.json).
- [x] **Docked by default** (TCL 9466X, 1000 × 600 dp, Android 13): both panels docked at 320 and 340, the
      middle between them; each panel's page as on the phone.
- [x] **Pin** (TCL 9466X): the agents pin undocks the panel, which then slides over the middle from a swipe;
      the pin in the overlaid panel docks it again, and both shrink alike to keep the middle its 320.
- [x] **Resize** (TCL 9466X): dragging a docked panel's edge resizes it, snaps at 280, 340 and 420 with the
      width shown while held, and the width is kept after the app is stopped and started.
- [x] **Gestures** (TCL 9466X): a swipe toward a docked panel does nothing; Back closes an overlaid panel first.
- [x] **Tablet portrait** (TCL 9466X, 600 × 1000 dp): only the panel docked last is docked; the other slides over.
- [x] **Settings** (TCL 9466X): two panes in landscape and portrait; What is sent opens in the right pane,
      Back steps out of it, then out of settings.
- [ ] **Phone sideways** (S22+, 832 × 384 dp): both docked gives two narrow panels and a 320 dp middle; the
      same pin and resize as on the tablet.
- [ ] **Phone upright** (S22+): as before (panels slide over, swipes and Back unchanged), settings stacked: the
      sections, a section over them with its title in the bar, Back to the list, Back again out.
- [ ] **CoS call on its row**: with the agents panel docked, a call to the Chief of Staff turns its spot into a
      row with the state, time, mute, hold, hang up and the last line said; a tap goes to the call (or the
      line); after the call the spot is the collapsed row again. Undocked, the call is in the strip as before.
- [ ] **Agent call**: a call to an agent's own line is in its pane's strip, docked or not.

## Usage widget and usage in the permanent notification (design 10)

Compare with the gallery's usage lab (`apps/ui/shots/15-usage-lab-widget-*.png`) and `14-usage.png`. The widget
has been drawn offscreen on an S22+ at every step (`:usage-widget`'s RenderTest, its own test APK); the launcher,
the picker, the setup screen and the notification have not run on a phone.

- [ ] **Picker**: the app's widgets list "Usage" with its description and preview (Android 15 draws the widget
      itself); it is placed at 4 × 2. Not offered on Android 11.
- [ ] **Resize** from 2 × 1 to 4 × 4: each size steps to its layout (minimal, side by side, stacked) without a
      clipped row; note any size between the steps that looks wrong, and the cells on another launcher or grid.
- [ ] **Setup**: a long press → the widget's settings opens its setup; Done redraws that widget only.
- [ ] **Cold**: force-stop the app; the widget still draws the saved picture, and no link opens (host log quiet)
      until the app itself is opened. After two hours with no link it says "no link" in the faint ink.
- [ ] **Live**: with the app connected, a figure that changes on the host is on the widget within a minute.
- [ ] **Tap** opens the app.
- [ ] **Notification, folded**: the row under the head is each account in use (tightest first, at most three)
      with the call button at its end; what waits is in the head. **Opened**: the title, then a line per
      account with 5h and 7d. On Android 11 the bars have their colours too. Link down: the faint ink and
      "read HH:mm" in the head.

## Watch (same Wi-Fi as the host, or tailnet through the phone: A6)

- [ ] **Pairing push**: `gjetr-live pair --name klokke --kind watch`; paste it in the phone app's
      Watch field and tap Send. The watch app shows the host's lines.
- [ ] **Call connects**: tap a line on the watch; the watch's own speaker and mic carry the call.
- [ ] **Ongoing activity**: the call shows as an ongoing activity on the watch face.
- [ ] **Screen off**: let the watch screen turn off for 2 minutes; audio continues.
- [ ] **Hang up** from the watch app and from the notification.
- [ ] **Over the phone's Bluetooth proxy with Tailscale on the phone** (A6): note whether the tailnet
      address is reachable from the watch at all, and how the audio sounds.
