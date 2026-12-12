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

- [ ] **Home**: CoS is a card at the top with its state and "N uhørte"; under it the hc sessions with
      title, `where`, machine, agent and a state tag. A session waiting for you shows a red «Venter på deg».
- [ ] **Sort**: the list icon switches Tilstand / Navn / Nylig. Under Tilstand: waiting, working, done,
      idle, offline, newest first within each. CoS stays on top in all three.
- [ ] **Machine filter**: chips «Alle» + one per machine (e.g. oma, asher, martinmain). Picking one
      filters; CoS stays. Kill the app and reopen: the same chip is still selected.
- [ ] **Read a terminal without calling**: tap a session. The terminal opens at the bottom, monospace,
      and updates about every 2 s (watch the host log for `line.read`). Scroll up: it stops following and
      «Til bunnen» shows. Background the app: `line.read` stops; foreground: it starts again.
      «Bryt linjer» toggles wrapping.
- [ ] **Send text**: type in a session's field and send; the session gets it (`line.send`).
- [ ] **CoS messages**: tap the CoS card. The log shows said / heard / delegations / results, oldest
      first, unheard results highlighted «Ny». A result counts as read only after it has been on screen
      (half the row, or half the viewport) for about a second with the app in front; results scrolled out
      of view stay unheard. Back on home, the count drops by the ones you read. Call CoS: the voice does
      not read those out again.
- [ ] **Read only what you saw** (v0.2.1 fix): have two CoS results arrive while a CoS call is on hold,
      far enough apart in the log that only one fits on screen. Open the log, look at only one, go back,
      resume the call. The voice reads out the other one; the unheard count showed 1 before resuming.
- [ ] **Attention notification** opens the line it is about (CoS: the message log).
- [ ] **Call screen**: dial from home; the call screen opens full screen with name, status and a ticking
      time, captions, Demp / Sett på vent / route chips / Legg på.
- [ ] **Call bar**: minimise (arrow top left). On every other screen a bar at the bottom shows the line,
      the time, Demp and Legg på; tapping it goes back to the call. Open a session and read its terminal
      while talking: audio continues.
- [ ] **Call another line during a call**: tap the phone icon on another line; a dialog asks to hang up
      and call; the new call starts (the old service must have stopped; note if it doesn't).
- [ ] **Notification buttons**: the CallStyle notification shows Legg på, Demp/Slå på lyd and
      Sett på vent/Fortsett; each works and the label flips. Tapping the notification opens the call screen.
- [ ] **Hold**: hold from the app and from the notification. The other side hears nothing and you hear
      nothing (mic and playout off); host logs `call.state{held:true}`; results that arrive meanwhile are
      not read out, and are read out after Fortsett. Mute, hold, resume: still muted.
- [ ] **System hold**: during a call, take a GSM call. Our call should go on hold (Telecom
      `onSetInactive`: status «På vent», host logs held). End the GSM call: note whether Telecom resumes
      ours on its own (`onSetActive`) or you have to tap Fortsett.
- [ ] **Hold in the system UI**: if the dialer or a car/watch shows our call, its hold button holds and
      resumes it (`setInactive`/`setActive` accepted; `adb logcat -s GjetrTelecom` shows no "telecom refused").
- [ ] **Assistant entry**: Settings → Apps → Default apps → Digital assistant app lists gjetr-live and it
      can be chosen. Settings in the app says «gjetr-live er digital assistent».
- [ ] **Assistant gesture, «Ring Chief of Staff direkte»**: with the app killed, long-press power (or swipe
      from the corner). The app opens and calls CoS once the host is connected (within 10 s). With a call
      running, the gesture opens the call instead.
- [ ] **Assistant gesture, «Åpne appen»**: switch the setting; the gesture only opens the app on home.
- [ ] **Settings screen**: the cog on home opens it; host and address, Bytt endepunkt / Koble fra, the
      watch field, assistant choice, machine filter and sort (the same values the chips use), version.

## Watch (same Wi-Fi as the host, or tailnet through the phone: A6)

- [ ] **Pairing push**: `gjetr-live pair --name klokke --kind watch`; paste it in the phone app's
      Watch field and tap Send. The watch app shows the host's lines.
- [ ] **Call connects**: tap a line on the watch; the watch's own speaker and mic carry the call.
- [ ] **Ongoing activity**: the call shows as an ongoing activity on the watch face.
- [ ] **Screen off**: let the watch screen turn off for 2 minutes; audio continues.
- [ ] **Hang up** from the watch app and from the notification.
- [ ] **Over the phone's Bluetooth proxy with Tailscale on the phone** (A6): note whether the tailnet
      address is reachable from the watch at all, and how the audio sounds.
