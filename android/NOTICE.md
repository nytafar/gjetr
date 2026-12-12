# Notices: code ported into android/

"Ported" means rewritten in our code, with the source named in the file's top comment. Only MIT
and Apache-2.0 sources are ported. Paths are relative to each repository root.

| Our file | Source | License |
|---|---|---|
| `core/src/main/kotlin/no/nyta/gjetrlive/core/CompleteOffer.kt` | agentic-wear (github.com/Bughunter-Geek/agentic-wear), `wear/src/main/java/io/github/sirbughunter/agenticwear/live/CompleteVoiceOffer.kt` | Apache-2.0 |
| `android-call/src/main/kotlin/no/nyta/gjetrlive/call/WebRtcMediaPeer.kt` | zeron (github.com/zeronsh/zeron), `apps/android/app/src/main/java/sh/zeron/android/voice/VoicePeer.kt:62-168, 191-220, 274-314`; focus rule from agentic-wear, `wear/src/main/java/io/github/sirbughunter/agenticwear/live/LiveAudioFocusPolicy.kt:3-50` | MIT; Apache-2.0 |
| `android-call/src/main/kotlin/no/nyta/gjetrlive/call/CallNotifications.kt` | agentic-wear, `wear/src/main/java/io/github/sirbughunter/agenticwear/live/LiveVoiceService.kt:704-731` | Apache-2.0 |
| `app-phone/src/main/kotlin/no/nyta/gjetrlive/phone/TelecomCallSurface.kt` | platform-samples (github.com/android/platform-samples), `samples/connectivity/telecom/.../model/TelecomCallRepository.kt` (shape only: addCall scope, flows, action channel) | Apache-2.0 |
| `app-phone/src/main/kotlin/no/nyta/gjetrlive/phone/CallService.kt` | zeron, `apps/android/app/src/main/java/sh/zeron/android/voice/VoiceCallService.kt:76-199` | MIT |
| `app-wear/src/main/kotlin/no/nyta/gjetrlive/wear/CallService.kt` | agentic-wear, `wear/src/main/java/io/github/sirbughunter/agenticwear/live/LiveVoiceService.kt` (service lifecycle, OngoingActivity) | Apache-2.0 |
| `gradlew`, `gradlew.bat`, `gradle/wrapper/` | Gradle wrapper (from 8.14.3 via livesync-native, ours; distribution now 9.9.3) | Apache-2.0 |
| `app-phone/src/main/kotlin/no/nyta/gjetrlive/phone/CallStrip.kt` | Happy (github.com/slopus/happy), `packages/happy-android/app/src/main/kotlin/com/slopus/happy/ui/call/CallBar.kt:160-173, 224-266` (`CallBarSpec.height`, `CallFrame`: the strip over the status bar, 0.3 s ease-in-out, inset consumed below) | MIT |
| `app-phone/src/main/kotlin/no/nyta/gjetrlive/phone/KeyBar.kt` | obsidian-herdr (ours), `src/mobile/terminalInput.ts:103-175` (`keySequence`, `controlCharacter`, `withModifiers`, the Ctrl/Alt latch) | MIT |

## Libraries used as dependencies (not ported)

| Library | Use | License |
|---|---|---|
| `io.github.sagernet:libghostty-android`, `-compose` 0.1.0-alpha02 | the default terminal renderer (`GhosttyTerminal.kt`) | MIT |
| `org.connectbot:termlib` 0.4.0 | the other terminal renderer (`TermlibTerminal.kt`) | Apache-2.0 |
