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

## Watch (same Wi-Fi as the host, or tailnet through the phone: A6)

- [ ] **Pairing push**: `gjetr-live pair --name klokke --kind watch`; paste it in the phone app's
      Watch field and tap Send. The watch app shows the host's lines.
- [ ] **Call connects**: tap a line on the watch; the watch's own speaker and mic carry the call.
- [ ] **Ongoing activity**: the call shows as an ongoing activity on the watch face.
- [ ] **Screen off**: let the watch screen turn off for 2 minutes; audio continues.
- [ ] **Hang up** from the watch app and from the notification.
- [ ] **Over the phone's Bluetooth proxy with Tailscale on the phone** (A6): note whether the tailnet
      address is reachable from the watch at all, and how the audio sounds.
