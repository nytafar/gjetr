package no.nyta.gjetrlive.phone.shell

import java.io.File
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.core.Clock
import no.nyta.gjetrlive.core.HostInfo
import no.nyta.gjetrlive.core.HostMessage
import no.nyta.gjetrlive.core.LinkState
import no.nyta.gjetrlive.core.Protocol
import no.nyta.gjetrlive.core.UsageShelf
import no.nyta.gjetrlive.phone.AssistAction
import no.nyta.gjetrlive.phone.BarLines
import no.nyta.gjetrlive.phone.HoldMusicPrefs
import no.nyta.gjetrlive.phone.HoldStreams
import no.nyta.gjetrlive.phone.TerminalEngine
import no.nyta.gjetrlive.phone.Center
import no.nyta.gjetrlive.phone.ListPreset
import no.nyta.gjetrlive.phone.Appearance
import no.nyta.gjetrlive.phone.theme.ThemeResolver
import no.nyta.gjetrlive.phone.UiPrefs
import no.nyta.gjetrlive.phone.UsageDock
import no.nyta.gjetrlive.phone.UsageLayout
import no.nyta.gjetrlive.phone.UsageMeter
import no.nyta.gjetrlive.phone.UsageNoteMode
import no.nyta.gjetrlive.phone.UsageWhich
import no.nyta.gjetrlive.phone.ViewPick
import no.nyta.gjetrlive.phone.notify.LockMode
import no.nyta.gjetrlive.phone.notify.NotifyPrefs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The app's end of the shell pages' bridge, against fixtures/bridge/shell (the pages' tests read the same files). */
@OptIn(ExperimentalCoroutinesApi::class)
class ShellBridgeTest {
    private val bridge = File(System.getProperty("gjetr.bridgeFixtures") ?: "../../fixtures/bridge")
    private val dir = File(bridge, "shell")
    private val protocol = File(bridge, "../protocol/valid")
    private fun fixture(name: String): String = File(dir, "$name.json").readText()
    private fun json(text: String): JsonElement = Json.parseToJsonElement(text)
    private fun host(name: String): HostMessage = Protocol.decodeHostText(File(protocol, "$name.json").readText())!!
    private val now = java.time.Instant.parse("2026-12-12T13:02:00Z").toEpochMilli()

    private fun state(withWorkspace: Boolean): ClientState {
        val lines = (host("host.lines.rich") as HostMessage.Lines).lines
        return ClientState(
            link = if (withWorkspace) LinkState.UP else LinkState.CONNECTING,
            host = HostInfo("h-desktop", "desktop", "0.1.0"),
            lines = lines,
        )
    }

    @Test
    fun `the world is the app's part - link, host, the Chief of Staff, lines for agents - the page puts in the workspace`() {
        // The page's own copy of the workspace makes it app.world (apps/ui shell.test.ts, the same files).
        assertEquals(json(fixture("app.world.base")), json(ShellCodec.world(state(true), now, "term:t7")))
    }

    /** A usage shelf on the test's clock, which reads [received] when the test starts; [body] arrives then. */
    private fun TestScope.shelf(body: String, received: Long): Pair<UsageShelf, Clock> {
        val clock = object : Clock {
            override fun now() = received + testScheduler.currentTime
            override suspend fun sleep(ms: Long) = kotlinx.coroutines.delay(ms)
        }
        val shelf = UsageShelf(
            java.nio.file.Files.createTempDirectory("usage").toFile(), clock, backgroundScope,
            zone = { java.time.ZoneOffset.UTC }, io = StandardTestDispatcher(testScheduler),
        )
        shelf.accept(HostInfo("h-desktop", "desktop", "0.1.0"), (host(body) as HostMessage.Usage).body)
        return shelf to clock
    }

    private val received = java.time.Instant.parse("2026-12-12T13:01:30Z").toEpochMilli()

    @Test
    fun `the world carries the usage shelf's view of the host's usage, as the fixture holds it`() = runTest {
        // The shelf's own test (core UsageTest) pins the same view; here it rides in the world.
        val (shelf, clock) = shelf("host.usage", received)
        advanceTimeBy(30_000)
        runCurrent()
        assertEquals(now, clock.now())
        // The usage rides in the app's world; the agents' accounts come with the workspace the page follows.
        val sent = json(ShellCodec.world(state(true), now, "term:t7", shelf.current())) as kotlinx.serialization.json.JsonObject
        assertEquals((json(fixture("app.world.usage")) as kotlinx.serialization.json.JsonObject)["usage"], sent["usage"])
        assertEquals(json(fixture("app.world.base")), kotlinx.serialization.json.JsonObject(sent - "usage"))
        assertNull((json(ShellCodec.world(state(true), now, "term:t7")) as kotlinx.serialization.json.JsonObject)["usage"])
    }

    // The gallery's other pictures of usage (apps/ui usageKit `usageScene`), each a world with nothing else in it.

    @Test
    fun `trouble - an account at its limit, one near it, a login gone and a read that failed - is what the fixture holds`() = runTest {
        val (shelf, _) = shelf("host.usage.trouble", received)
        advanceTimeBy(30_000)
        runCurrent()
        val bare = ClientState(link = LinkState.UP, host = HostInfo("h-desktop", "desktop", "0.1.0"))
        assertEquals(json(fixture("app.world.usage.trouble")), json(ShellCodec.world(bare, now, null, shelf.current())))
    }

    @Test
    fun `no link - the morning's picture drawn in the evening - is what the fixture holds`() = runTest {
        // Saved at 13:01, drawn at 18:00 with the link down: each 5h window has reset since, and the block has ended.
        val (shelf, _) = shelf("host.usage", received)
        runCurrent()
        val evening = java.time.Instant.parse("2026-12-12T18:00:00Z").toEpochMilli()
        advanceTimeBy(evening - received)
        runCurrent()
        val bare = ClientState(link = LinkState.DOWN, host = HostInfo("h-desktop", "desktop", "0.1.0"))
        assertEquals(json(fixture("app.world.usage.old")), json(ShellCodec.world(bare, evening, null, shelf.current())))
    }

    @Test
    fun `a workspace subscription message goes to the page as the fixture holds it`() {
        val ws = File(protocol, "host.workspace.json").readText()
        val o = json(ws) as kotlinx.serialization.json.JsonObject
        val body = kotlinx.serialization.json.JsonObject(o - "v" - "t" - "rev").toString()
        val m = no.nyta.gjetrlive.core.Subs3.Message("sub.snap", "e1", 7L, null, body)
        assertEquals(json(fixture("app.sub.workspace")), json(no.nyta.gjetrlive.phone.hybrid.SessionBridge3.sub(m)))
    }

    @Test
    fun `without a workspace the host's session lines stand in for the agents`() {
        assertEquals(json(fixture("app.world.lines")), json(ShellCodec.world(state(false), now, "line:hc:t8v")))
    }

    @Test
    fun `the prefs are what the fixture holds`() {
        val ui = UiPrefs(
            appearance = Appearance.AUTO, textScale = 115, barLines = BarLines.TWO,
            preset = ListPreset.SPACE, viewCodex = ViewPick.TERMINAL, termFont = 12, notifications = false,
            usageNote = UsageNoteMode.NEAR, usageDockLayout = UsageLayout.SIDE, usageMeter = UsageMeter.RING,
            fontUi = "plex", fontRead = "literata", fontMono = "iosevka",
        )
        val notify = NotifyPrefs(done = false, quiet = true, lock = LockMode.HIDE, background = true)
        val device = DeviceNotify(canNotify = true, batteryUnrestricted = false)
        val app = AppPrefs(
            holdMusic = HoldMusicPrefs(on = true, url = HoldStreams.PRESETS[1].url, whileWorking = false),
            assist = AssistAction.OPEN_APP, engine = TerminalEngine.GHOSTTY, assistant = false,
            requireTap = true, parkAfter = 15, hostVersion = "0.1.0",
        )
        assertEquals(
            json(fixture("app.prefs")),
            json(ShellCodec.prefs(ui, "desktop", ThemeResolver.resolve(ui, systemDark = false, tablet = false, host = null), version = "0.3.0-alpha.8", notify = notify, muteUntil = 500, device = device, now = 1_000, app = app)),
        )
    }

    @Test
    fun `the host's live providers go to the page only from a host that offers a choice, as the host names them`() {
        val p = { app: AppPrefs -> json(ShellCodec.prefs(UiPrefs(), null, ThemeResolver.resolve(UiPrefs(), true, false, null), "v", app = app)) as kotlinx.serialization.json.JsonObject }
        val live = no.nyta.gjetrlive.core.LiveChoices("fused", "stock-music", "mediated")
        val options = no.nyta.gjetrlive.core.LiveOptions(listOf("fused", "stock"), listOf("fused", "stock", "stock-music", "mediated"), listOf("mediated"))
        val on = p(AppPrefs(live = live, liveOptions = options))
        assertEquals(json("""{"cos":"fused","codex":"stock-music","claude":"mediated"}"""), on["live"])
        assertEquals(json("""{"cos":["fused","stock"],"codex":["fused","stock","stock-music","mediated"],"claude":["mediated"]}"""), on["liveOptions"])
        val off = p(AppPrefs())
        assertNull(off["live"])
        assertNull(off["liveOptions"])
    }

    @Test
    fun `a page's pick of a live provider is read from its host setting`() {
        val req = { body: String -> ShellRequest("x", json(body) as kotlinx.serialization.json.JsonObject) }
        assertEquals(
            no.nyta.gjetrlive.core.LiveChoice(no.nyta.gjetrlive.core.LiveKind.CODEX, "stock-bare"),
            ShellCodec.liveSetting(req("""{"t":"host.setting","live":{"kind":"codex","provider":"stock-bare"}}""")),
        )
        assertEquals(null to null, ShellCodec.hostSetting(req("""{"t":"host.setting","live":{"kind":"cos","provider":"fused"}}""")))
        assertNull(ShellCodec.liveSetting(req("""{"t":"host.setting","parkAfterSec":30}""")))
        assertNull(ShellCodec.liveSetting(req("""{"t":"host.setting","live":{"kind":"watch","provider":"fused"}}""")))
        assertNull(ShellCodec.liveSetting(req("""{"t":"host.setting","live":{"kind":"cos","provider":"<b>"}}""")))
        assertNull(ShellCodec.liveSetting(req("""{"t":"host.setting","live":{"kind":"cos","provider":7}}""")))
    }

    @Test
    fun `the e-ink reason is sent only when the device is e-ink`() {
        val p = { reason: String? -> json(ShellCodec.prefs(UiPrefs(), null, ThemeResolver.resolve(UiPrefs(), true, false, null), "v", einkDetected = reason)) as kotlinx.serialization.json.JsonObject }
        assertEquals("\"brand=onyx\"", p("brand=onyx")["einkDetected"].toString())
        assertEquals(null, p(null)["einkDetected"])
    }

    @Test
    fun `notify is off while a mute runs, and the mute is sent until it is over`() {
        val p = { muteUntil: Long? -> json(ShellCodec.prefs(UiPrefs(), null, ThemeResolver.resolve(UiPrefs(), true, false, null), "v", muteUntil = muteUntil, now = 1_000)) as kotlinx.serialization.json.JsonObject }
        assertEquals("false", p(2_000)["notify"].toString())
        assertEquals("2000", p(2_000)["muteUntil"].toString())
        assertEquals("true", p(999)["notify"].toString())
        assertEquals("null", p(999)["muteUntil"].toString())
    }

    @Test
    fun `each page message in the fixtures reads as what the page meant`() {
        assertEquals(ShellMessage.Ready, ShellCodec.decode(fixture("page.ready")))
        assertEquals(ShellMessage.Resync, ShellCodec.decode(fixture("page.resync")))
        assertEquals(ShellMessage.Open("term:t7"), ShellCodec.decode(fixture("page.open")))
        assertEquals(ShellMessage.Call("cos"), ShellCodec.decode(fixture("page.call")))
        assertEquals(ShellMessage.Set("preset", "space"), ShellCodec.decode(fixture("page.set.preset")))
        assertEquals(ShellMessage.Set("machine", null), ShellCodec.decode(fixture("page.set.machine")))
        assertEquals(ShellMessage.Set("notify", "false"), ShellCodec.decode(fixture("page.set.notify")))
        assertEquals(ShellMessage.Set("scale", "115"), ShellCodec.decode(fixture("page.set.scale")))
        assertEquals(ShellMessage.Go(ShellGo.SETTINGS), ShellCodec.decode(fixture("page.go")))
        assertEquals(ShellMessage.Go(ShellGo.ANDROID_NOTIFICATIONS), ShellCodec.decode(fixture("page.go.android-notifications")))
        assertEquals(ShellMessage.Go(ShellGo.BATTERY), ShellCodec.decode(fixture("page.go.battery")))
        assertEquals(ShellMessage.Go(ShellGo.USAGE), ShellCodec.decode(fixture("page.go.usage")))
        assertEquals(ShellMessage.Set("usageDock", "open"), ShellCodec.decode(fixture("page.set.usage-dock")))
        assertEquals(ShellMessage.Set("background", "true"), ShellCodec.decode(fixture("page.set.background")))
        assertEquals(ShellMessage.Set("lock", "hide"), ShellCodec.decode(fixture("page.set.lock")))
        assertEquals(ShellMessage.Zones(listOf(ZoneRect(16f, 52f, 348f, 44f))), ShellCodec.decode(fixture("page.zones")))
        assertEquals(ShellMessage.Pin, ShellCodec.decode(fixture("page.pin")))
        assertEquals(ShellMessage.Voice(VoiceAct.OPEN), ShellCodec.decode(fixture("page.voice.open")))
        assertEquals(ShellMessage.Voice(VoiceAct.MUTE), ShellCodec.decode(fixture("page.voice.mute")))
        assertEquals(ShellMessage.Voice(VoiceAct.HANG_UP), ShellCodec.decode(fixture("page.voice.hang-up")))
        assertEquals(ShellMessage.Depth(1), ShellCodec.decode(fixture("page.depth")))
        assertEquals(ShellMessage.Go(ShellGo.PAIR), ShellCodec.decode(fixture("page.go.pair")))
        assertEquals(ShellMessage.Go(ShellGo.WATCH), ShellCodec.decode(fixture("page.go.watch")))
        assertEquals(ShellMessage.Go(ShellGo.ASSISTANT), ShellCodec.decode(fixture("page.go.assistant")))
        assertEquals(ShellMessage.Set("holdMusicWorking", "true"), ShellCodec.decode(fixture("page.set.hold-music")))
        assertEquals(ShellMessage.Set("holdStream", "https://radio.example.net/live.mp3"), ShellCodec.decode(fixture("page.set.hold-stream")))
        assertEquals(ShellMessage.Set("assist", "callCos"), ShellCodec.decode(fixture("page.set.assist")))
        assertEquals(ShellMessage.Set("terminalEngine", "termlib"), ShellCodec.decode(fixture("page.set.terminal-engine")))
    }

    @Test
    fun `the host's settings and Claude's hook are the app's to ask, and the hook's answer is what the fixture holds`() = runTest {
        val setting = ShellCodec.request(fixture("page.req.host-setting"))!!
        assertEquals(null to 30, ShellCodec.hostSetting(setting))
        val hook = ShellCodec.request(fixture("page.req.claude-hook"))!!
        assertEquals("studio" to no.nyta.gjetrlive.core.HookAction.INSTALL, ShellCodec.hook(hook))
        val state = HostMessage.ClaudeHookState(
            "r1", "studio", no.nyta.gjetrlive.core.HookState.INSTALLED,
            settingsPath = "/home/user/.claude/settings.json", scriptPath = "/home/user/.local/share/gjetr-live/claude-hook.sh",
        )
        val asked = mutableListOf<String?>()
        val app: suspend (ShellRequest) -> no.nyta.gjetrlive.core.Subs3.Rep = { r -> asked += r.t; no.nyta.gjetrlive.core.Subs3.Rep(null, ShellCodec.hookBody(state)) }
        assertEquals(json(fixture("app.reply.hook")), json(ShellCodec.answer(hook, app) { _, _ -> error("not the host's to answer") }))
        assertEquals(listOf<String?>("claude.hook"), asked)
        // Without the app's end they are not asked at all; the pages' own requests never go to the app.
        assertEquals("unsupported", (json(ShellCodec.answer(setting) { _, _ -> error("not asked") }) as kotlinx.serialization.json.JsonObject)["code"]?.let { (it as kotlinx.serialization.json.JsonPrimitive).content })
        val mark = ShellCodec.request(fixture("page.req.term-mark"))!!
        assertEquals(json(fixture("app.reply.ack")), json(ShellCodec.answer(mark, { error("not the app's") }) { _, _ -> no.nyta.gjetrlive.core.Subs3.Rep(null, "{}") }))
        assertNull(ShellCodec.hook(ShellRequest("x", json("""{"t":"claude.hook","action":"remove"}""") as kotlinx.serialization.json.JsonObject)))
        assertEquals(null to null, ShellCodec.hostSetting(ShellRequest("x", json("""{"t":"host.setting","requireTap":"yes"}""") as kotlinx.serialization.json.JsonObject)))
    }

    @Test
    fun `what the frame puts in a panel, and Back, are what the fixtures hold`() {
        val voice = PanelVoice("cos", "speaking", "3:12", elsewhere = true, caption = false to "Sent. \"design round 2\" got the message.")
        assertEquals(json(fixture("app.panel")), json(ShellCodec.panel("undock", voice)))
        assertEquals(json(fixture("app.panel.overlay")), json(ShellCodec.panel("dock", null)))
        assertEquals(json(fixture("app.back")), json(ShellCodec.back()))
    }

    @Test
    fun `every page fixture is one the app reads`() {
        val pages = dir.listFiles { f -> f.name.startsWith("page.") }!!
        assertTrue(pages.size > 8)
        for (f in pages) assertNotNull(f.name, ShellCodec.decode(f.readText()) ?: ShellCodec.request(f.readText()))
    }

    @Test
    fun `a page's request goes to the host unread, and the host's answer back as the fixtures hold it`() = runTest {
        val start = ShellCodec.request(fixture("page.req.term-start"))!!
        assertEquals("term.start", start.t)
        assertNull(ShellCodec.decode(fixture("page.req.term-start")))
        var sent: Pair<String, Long>? = null
        val started = ShellCodec.answer(start) { body, timeout -> sent = body to timeout; no.nyta.gjetrlive.core.Subs3.Rep(null, """{"addr":"studio/t4","lineId":"hc:studio/t4"}""") }
        assertEquals(json(fixture("page.req.term-start")).let { (it as kotlinx.serialization.json.JsonObject)["body"] }, json(sent!!.first))
        assertEquals(35_000L, sent!!.second)
        assertEquals(json(fixture("app.reply.started")), json(started))
        val mark = ShellCodec.request(fixture("page.req.term-mark"))!!
        assertEquals(json(fixture("app.reply.ack")), json(ShellCodec.answer(mark) { _, _ -> no.nyta.gjetrlive.core.Subs3.Rep(null, "{}") }))
        val stop = ShellCodec.request(fixture("page.req.term-stop"))!!
        val gone = ShellCodec.answer(stop) { _, _ -> no.nyta.gjetrlive.core.Subs3.Rep("unknown-terminal", """{"message":"No terminal t7."}""") }
        assertEquals(json(fixture("app.reply.error")), json(gone))
        // Only what the pages may ask goes to the host.
        val other = ShellRequest("sk3x9q-4", json("""{"t":"session.prompt","text":"hi"}""") as kotlinx.serialization.json.JsonObject)
        assertEquals(json(fixture("app.reply.unsupported")), json(ShellCodec.answer(other) { _, _ -> error("not asked") }))
        assertNull(ShellCodec.request(fixture("page.ready")))
    }

    @Test
    fun `a set from a page lands in the prefs, and a bad one does not`() {
        val prefs = UiPrefs()
        assertEquals(ListPreset.SPACE, prefs.with("preset", "space")?.preset)
        assertEquals(115, prefs.with("scale", "115")?.textScale)
        assertEquals(false, prefs.with("notify", "false")?.notifications)
        assertNull(prefs.with("scale", "116"))
        assertNull(prefs.with("termFont", "40"))
        assertNull(prefs.with("theme", "sepia"))
        assertNull(prefs.with("machines", "1"))
        // Usage (design 10), by usagePrefs.js's keys and values; the top bar's and the widget's are not the app's.
        assertEquals(UsageDock.OPEN, prefs.with("usageDock", "open")?.usageDock)
        assertEquals(UsageNoteMode.NEAR, prefs.with("usageNote", "near")?.usageNote)
        assertEquals(UsageMeter.PIPS, prefs.with("meter", "pips")?.usageMeter)
        assertNull(prefs.with("usageDock", "wide"))
        assertNull(prefs.with("usageBar", "ring"))
        assertNull(prefs.with("usageWidgetLayout", "side"))
        // Every value reads back as itself.
        val all = UiPrefs(
            appearance = Appearance.LIGHT, lightTheme = "claude", darkTheme = "miasma", oledBlack = true, densityAxis = no.nyta.gjetrlive.phone.DensityPick.AIRY, termColors = no.nyta.gjetrlive.phone.TermColors.DARK, viewClaude = ViewPick.TERMINAL, railKeys = 10,
            usageDock = UsageDock.LINES, usageWhich = UsageWhich.ALL, usageNote = UsageNoteMode.OFF,
        )
        assertEquals(all, all.wires().entries.fold(UiPrefs()) { acc, (k, v) -> acc.with(k, v)!! })
        assertEquals(UiPrefs.NAMES, all.wires().keys)
    }

    @Test
    fun `what the app cannot act on is ignored`() {
        assertNull(ShellCodec.decode("not json"))
        assertNull(ShellCodec.decode("""{"v":2,"t":"ready"}"""))
        assertNull(ShellCodec.decode("""{"v":1,"t":"later-thing"}"""))
        assertNull(ShellCodec.decode("""{"v":1,"t":"open"}"""))
        assertNull(ShellCodec.decode("""{"v":1,"t":"go","to":"elsewhere"}"""))
        assertNull(ShellCodec.decode("""{"v":1,"t":"zones","rects":[{"x":1}]}"""))
        assertNull(ShellCodec.decode("""{"v":1,"t":"voice","act":"dance"}"""))
        assertNull(ShellCodec.decode("""{"v":1,"t":"depth","depth":"1"}"""))
    }

    @Test
    fun `a row's key and the middle go both ways`() {
        val s = state(true)
        // The line comes with the terminal's facts (term.info) once it is in the middle.
        assertEquals(Center.Terminal("t7", null), ShellCodec.center("term:t7", s))
        assertEquals(Center.Cos("cos"), ShellCodec.center("line:cos", s))
        assertNull(ShellCodec.center("line:nope", s))
        assertNull(ShellCodec.center("other", s))
        assertEquals("term:t7", ShellCodec.key(Center.Terminal("t7", "hc:t7")))
        assertEquals("line:hc:x", ShellCodec.key(Center.Terminal(null, "hc:x")))
        assertEquals("line:cos", ShellCodec.key(Center.Cos("cos")))
        assertNull(ShellCodec.key(null))
    }

    @Test
    fun `a zone holds the points inside it`() {
        val z = ZoneRect(16f, 52f, 348f, 44f)
        assertTrue(z.contains(16f, 52f))
        assertTrue(z.contains(200f, 90f))
        assertFalse(z.contains(200f, 97f))
        assertFalse(z.contains(10f, 60f))
    }
}
