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
| `app-phone/src/main/kotlin/no/nyta/gjetrlive/phone/theme/EinkDevice.kt` | KOReader android-luajit-launcher (github.com/koreader/android-luajit-launcher) @ `e1ae6a9`, `app/src/main/java/org/koreader/launcher/device/DeviceInfo.kt` (device Build values only, not its rules) | MIT |

## Libraries used as dependencies (not ported)

| Library | Use | License |
|---|---|---|
| `io.github.sagernet:libghostty-android`, `-compose` 0.1.0-alpha02 | the default terminal renderer (`GhosttyTerminal.kt`) | MIT |
| `org.connectbot:termlib` 0.4.0 | the other terminal renderer (`TermlibTerminal.kt`) | Apache-2.0 |
| `com.mikepenz:multiplatform-markdown-renderer-android`, `-m3-android`, `-code-android` 0.46.0 | Markdown in the native view (`session/Md.kt`) | Apache-2.0 |
| `org.jetbrains:markdown` 0.7.17 (through the renderer) | the Markdown parser | Apache-2.0 |
| `dev.snipme:highlights` 1.1.0 (through `-code`) | syntax colours in code blocks | Apache-2.0 |
| `androidx.browser:browser` 1.10.0 | links open in Custom Tabs | Apache-2.0 |
| `androidx.work:work-runtime-ktx` 2.12.0 | Godkjenn/Avslå from a notification (`AgentAlerts.kt`) | Apache-2.0 |
| `androidx.glance:glance-appwidget` 1.2.0 | the home-screen usage widget (`usage-widget/`) | Apache-2.0 |
| `photoswipe` 5.4.4 (npm, bundled into the session page, `apps/ui`) | the image viewer: zoom and swipe (`apps/ui/src/native/lightbox.ts`, ADR-0018) | MIT |
