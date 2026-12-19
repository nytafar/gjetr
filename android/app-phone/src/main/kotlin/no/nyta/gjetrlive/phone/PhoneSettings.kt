package no.nyta.gjetrlive.phone

import android.content.Context
import androidx.core.content.edit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import no.nyta.gjetrlive.core.HostMessage
import no.nyta.gjetrlive.core.Protocol
import no.nyta.gjetrlive.phone.frame.FramePrefs
import no.nyta.gjetrlive.phone.theme.HostPalettes
import no.nyta.gjetrlive.phone.notify.NotifyPrefs

/** What the assistant gesture (and ACTION_ASSIST) does; [wire] is the settings page's name for it (bridge.ts `assist`). */
enum class AssistAction(val wire: String) { CALL_COS("callCos"), OPEN_APP("openApp") }

/**
 * The phone's own choices, in app-private SharedPreferences. The machine filter is one value: the
 * machine chips in the panels change it, and it is remembered between sessions. The settings page shows
 * and sets the rest (applyShellSet).
 */
class PhoneSettings(context: Context) {
    private companion object {
        const val FILE = "gjetr_settings"
        const val KEY_MACHINE = "machine"
        const val KEY_ASSIST = "assist"
        const val KEY_ENGINE = "terminal_engine"
        const val KEY_MUTE_UNTIL = "notify_mute_until"
        const val KEY_RAIL_SYMBOL = "rail_symbol"
        const val KEY_HOLD_MUSIC = "hold_music"
        const val KEY_HOLD_MUSIC_WORKING = "hold_music_working"
        const val KEY_HOLD_STREAM = "hold_stream"
        /** The host's theme (`host.theme`) as it last came, so it applies before the link is up again. */
        const val KEY_HOST_THEME = "host_theme"
        /** Where the appearance was kept before it had a light and a dark theme: natt, dag or system. */
        const val KEY_LEGACY_THEME = "ui.theme"
    }

    private val prefs = context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    private val mutableMachine = MutableStateFlow(prefs.getString(KEY_MACHINE, null))
    /** The machine filter; null = "All". */
    val machine: StateFlow<String?> = mutableMachine.asStateFlow()

    private val mutableAssist = MutableStateFlow(enumOr(prefs.getString(KEY_ASSIST, null), AssistAction.CALL_COS))
    val assist: StateFlow<AssistAction> = mutableAssist.asStateFlow()

    private val mutableEngine = MutableStateFlow(enumOr(prefs.getString(KEY_ENGINE, null), TerminalEngine.GHOSTTY))
    /** Which renderer draws terminals (Settings → Views → Terminal engine). */
    val engine: StateFlow<TerminalEngine> = mutableEngine.asStateFlow()

    fun setEngine(engine: TerminalEngine) {
        prefs.edit { putString(KEY_ENGINE, engine.name) }
        mutableEngine.value = engine
    }

    private val mutableRailSymbol = MutableStateFlow(prefs.getString(KEY_RAIL_SYMBOL, null)?.takeIf { it.isNotEmpty() } ?: Rail.DEFAULT_SYMBOL)
    /** What the rail's symbol key types: `/` until a hold in its second row picks another (F4). */
    val railSymbol: StateFlow<String> = mutableRailSymbol.asStateFlow()

    fun setRailSymbol(symbol: String) {
        prefs.edit { putString(KEY_RAIL_SYMBOL, symbol) }
        mutableRailSymbol.value = symbol
    }

    private val mutableKeyboardKeptDown = MutableStateFlow(false)
    /**
     * The terminal rail's keyboard key put the keyboard away: a touch on a terminal (scroll, select, copy)
     * does not raise it until the key brings it back. For this run of the app, in every terminal.
     */
    val keyboardKeptDown: StateFlow<Boolean> = mutableKeyboardKeptDown.asStateFlow()

    fun keepKeyboardDown(down: Boolean) {
        mutableKeyboardKeptDown.value = down
    }

    private val mutableHoldMusic = MutableStateFlow(
        HoldMusicPrefs(
            on = prefs.getBoolean(KEY_HOLD_MUSIC, true),
            url = HoldStreams.current(prefs.getString(KEY_HOLD_STREAM, null)),
            whileWorking = prefs.getBoolean(KEY_HOLD_MUSIC_WORKING, true),
        ),
    )
    /** Hold music (issue #2): on or off, from the call screen or the settings page, and the stream. */
    val holdMusic: StateFlow<HoldMusicPrefs> = mutableHoldMusic.asStateFlow()

    fun setHoldMusic(on: Boolean) {
        prefs.edit { putBoolean(KEY_HOLD_MUSIC, on) }
        mutableHoldMusic.value = mutableHoldMusic.value.copy(on = on)
    }

    /** Music also while the agent works on a handoff (issue #9). */
    fun setWorkMusic(on: Boolean) {
        prefs.edit { putBoolean(KEY_HOLD_MUSIC_WORKING, on) }
        mutableHoldMusic.value = mutableHoldMusic.value.copy(whileWorking = on)
    }

    fun setHoldStream(url: String) {
        val clean = url.trim()
        prefs.edit { putString(KEY_HOLD_STREAM, clean) }
        mutableHoldMusic.value = mutableHoldMusic.value.copy(url = clean)
    }

    fun setMachine(machine: String?) {
        prefs.edit { if (machine == null) remove(KEY_MACHINE) else putString(KEY_MACHINE, machine) }
        mutableMachine.value = machine
    }

    fun setAssist(action: AssistAction) {
        prefs.edit { putString(KEY_ASSIST, action.name) }
        mutableAssist.value = action
    }

    init {
        migrateTheme()
    }

    /** The old theme setting (natt, dag, system) becomes the appearance, once; the key goes. */
    private fun migrateTheme() {
        val old = prefs.getString(KEY_LEGACY_THEME, null) ?: return
        prefs.edit {
            if (!prefs.contains(UI_PREFIX + "appearance")) Appearance.fromLegacy(old)?.let { putString(UI_PREFIX + "appearance", it.wire) }
            remove(KEY_LEGACY_THEME)
        }
    }

    private val mutableUi = MutableStateFlow(
        UiPrefs().let { defaults ->
            val ui = defaults.wires().keys.fold(defaults) { acc, name -> prefs.getString(UI_PREFIX + name, null)?.let { acc.with(name, it) } ?: acc }
            ui.copy(frame = ui.frame.wires().keys.fold(ui.frame) { acc, name -> prefs.getString(FRAME_PREFIX + name, null)?.let { acc.with(name, it) } ?: acc })
        },
    )
    /** The new interface's settings (F3a), and which interface is on. */
    val ui: StateFlow<UiPrefs> = mutableUi.asStateFlow()

    private val mutableNotify = MutableStateFlow(
        NotifyPrefs().let { defaults ->
            defaults.wires().keys.fold(defaults) { acc, name -> prefs.getString(NOTIFY_PREFIX + name, null)?.let { acc.with(name, it) } ?: acc }
        },
    )
    /** What is sent as a notification, and the background connection (F3b). */
    val notify: StateFlow<NotifyPrefs> = mutableNotify.asStateFlow()

    /** Sets one of [notify] by its page name; false (nothing changes) for a name or value it does not know. */
    fun setNotify(name: String, value: String): Boolean {
        val next = mutableNotify.value.with(name, value) ?: return false
        prefs.edit { putString(NOTIFY_PREFIX + name, next.wires().getValue(name)) }
        mutableNotify.value = next
        return true
    }

    private val mutableMuteUntil = MutableStateFlow(prefs.getLong(KEY_MUTE_UNTIL, 0L).takeIf { it > 0 })
    /** Mute 1 h from the permanent notification: nothing is sent until then (wall clock), or null. */
    val muteUntil: StateFlow<Long?> = mutableMuteUntil.asStateFlow()

    fun setMuteUntil(at: Long?) {
        prefs.edit { if (at == null) remove(KEY_MUTE_UNTIL) else putLong(KEY_MUTE_UNTIL, at) }
        mutableMuteUntil.value = at
    }

    /** The bell: on also ends a timed mute, so "on" is what it says. */
    fun setBell(on: Boolean) {
        if (on) setMuteUntil(null)
        setUi("notify", on.toString())
    }

    /**
     * A shell page's `set` (design 07, F3a, F3b): the machine chips, the bell, what is sent (F3b), hold
     * music, the assistant gesture, the terminal engine, or one of [ui]. False for a name or value it does
     * not know.
     */
    fun applyShellSet(name: String, value: String?): Boolean = when (name) {
        "machine" -> {
            setMachine(value)
            true
        }
        "notify" -> value?.toBooleanStrictOrNull()?.let { setBell(it); true } ?: false
        "holdMusic" -> value?.toBooleanStrictOrNull()?.let { setHoldMusic(it); true } ?: false
        "holdMusicWorking" -> value?.toBooleanStrictOrNull()?.let { setWorkMusic(it); true } ?: false
        "holdStream" -> value?.takeIf { it.isNotBlank() }?.let { setHoldStream(it); true } ?: false
        "assist" -> AssistAction.entries.firstOrNull { it.wire == value }?.let { setAssist(it); true } ?: false
        "terminalEngine" -> TerminalEngine.entries.firstOrNull { it.wire == value }?.let { setEngine(it); true } ?: false
        // A page that still sets the old theme (natt, dag, system): it is the appearance now.
        "theme" -> Appearance.fromLegacy(value)?.let { setUi("appearance", it.wire) } ?: false
        in NotifyPrefs.NAMES -> value != null && setNotify(name, value)
        else -> value != null && setUi(name, value)
    }

    private val mutableHostTheme = MutableStateFlow(
        prefs.getString(KEY_HOST_THEME, null)?.let { text ->
            runCatching { Protocol.decodeHostText(text) as? HostMessage.HostTheme }.getOrNull()?.let(HostPalettes::from)
        },
    )
    /** The host's theme ("current Omarchy theme"), the last one it sent; null until a host with one has sent it. */
    val hostTheme: StateFlow<HostPalettes?> = mutableHostTheme.asStateFlow()

    /** Keeps the host's theme, checked again on the way in (HostPalettes.from); one that is no theme is not kept. */
    fun setHostTheme(m: HostMessage.HostTheme) {
        val palettes = HostPalettes.from(m) ?: return
        prefs.edit { putString(KEY_HOST_THEME, Protocol.encodeHost(m).toString()) }
        mutableHostTheme.value = palettes
    }

    /** Forgets the host's theme: it was the host's that is no longer paired. A theme picked from it falls back to the default. */
    fun forgetHostTheme() {
        prefs.edit { remove(KEY_HOST_THEME) }
        mutableHostTheme.value = null
    }

    /** The frame's picks (#10): a pin tapped, or a panel's width let go. */
    fun setFrame(frame: FramePrefs) {
        prefs.edit { frame.wires().forEach { (name, value) -> putString(FRAME_PREFIX + name, value) } }
        mutableUi.value = mutableUi.value.copy(frame = frame)
    }

    /**
     * The ink display's one-time defaults (ADR-0020, ThemeResolver.inkPreset): written the first time the display
     * resolves to ink, then never again, so what the user changes after stays.
     */
    fun applyInkPreset(einkDevice: Boolean) {
        val preset = no.nyta.gjetrlive.phone.theme.ThemeResolver.inkPreset(mutableUi.value, einkDevice, prefs.getBoolean(INK_PRESET_DONE, false)) ?: return
        preset.forEach { (name, value) -> setUi(name, value) }
        prefs.edit { putBoolean(INK_PRESET_DONE, true) }
    }

    /** Sets one of [ui] by its page name; false (nothing changes) for a name or value it does not know. */
    fun setUi(name: String, value: String): Boolean {
        val next = mutableUi.value.with(name, value) ?: return false
        prefs.edit { putString(UI_PREFIX + name, next.wires().getValue(name)) }
        mutableUi.value = next
        return true
    }
}

private const val UI_PREFIX = "ui."
private const val INK_PRESET_DONE = "inkPresetDone"
private const val FRAME_PREFIX = "frame."
private const val NOTIFY_PREFIX = "notify."

internal inline fun <reified E : Enum<E>> enumOr(name: String?, fallback: E): E =
    name?.let { n -> enumValues<E>().firstOrNull { it.name == n } } ?: fallback
