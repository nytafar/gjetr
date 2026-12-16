// The new interface's settings (design 07 §3b, §3c; F3a): what the gallery's settings page offers, with the
// gallery's defaults. Each value has the name the web pages use for it (apps/ui `pick`), so the panels and
// the settings page read and set the same thing; `with` is how a page's `set` lands here. The frame's own
// picks (#10: each panel's pin, its width, the panel docked last) ride along in [UiPrefs.frame]; no page
// sets them, the frame's pin and resize handle do.
package no.nyta.gjetrlive.phone

import no.nyta.gjetrlive.core.SessionAgent
import no.nyta.gjetrlive.phone.frame.FramePrefs
import no.nyta.gjetrlive.phone.session.AgentTab

/** Which frame the main screen is: the released Compose one, or the new one (F3a). Classic until a device has confirmed the new one. */
enum class UiInterface(val wire: String) { CLASSIC("classic"), NEW("new") }

/** The theme's ids are the gallery's: `natt` (night) and `dag` (day); system follows the device. */
enum class ThemeChoice(val wire: String) { NIGHT("natt"), DAY("dag"), SYSTEM("system") }

/** The top bar: two lines (the voice strip above the bar during a call) or one (voice as a pill in the bar). */
enum class BarLines(val wire: String) { TWO("two"), ONE("one") }

/** How a row shows an agent's state. */
enum class RowIndicator(val wire: String) { RING("ring"), DOT("dot"), EDGE("edge"), TAG("tag") }

/** Row density; "Compact" in the app, `tight` in the pages. */
enum class RowDensity(val wire: String) { ROOMY("roomy"), COMPACT("tight") }

/** The agents panel's ready-made arrangements (sorting A). */
enum class ListPreset(val wire: String) { NEEDS("needs"), SPACE("space"), MACHINE("machine"), RECENT("recent") }

/** The view an agent opens in the first time. */
enum class ViewPick(val wire: String) { NATIVE("native"), TERMINAL("terminal") }

// Usage (design 10): the choices of apps/ui/src/gallery/usagePrefs.js, by its keys and values. The top bar's
// (`usageBar`) is held back, and the widget's layout belongs to each widget, so neither is here.

/** Which side panel the usage dock sits at the foot of (`usageSide`). */
enum class UsageSide(val wire: String) { WORKSPACE("workspace"), AGENTS("agents") }

/** The dock (`usageDock`): off (the workspace panel's gauge becomes a meter), one line, a line per account, or open. */
enum class UsageDock(val wire: String) { OFF("off"), LINE("line"), LINES("lines"), OPEN("open") }

/** Usage in the permanent notification (`usageNote`): never, always, or only while a window is at 75 % or more. */
enum class UsageNoteMode(val wire: String) { OFF("off"), ALWAYS("always"), NEAR("near") }

/** How the open dock and the usage page arrange accounts and windows (`usageDockLayout`, usageLayouts.js). */
enum class UsageLayout(val wire: String) { SIDE("side"), STACKED("stacked"), TIGHTEST("tightest"), COLUMNS("columns") }

/** How a window is drawn (`meter`). */
enum class UsageMeter(val wire: String) { BAR("bar"), PIPS("pips"), RING("ring") }

/** Usage's own spacing (`usageDensity`). */
enum class UsageDensity(val wire: String) { ROOMY("roomy"), TIGHT("tight") }

/** How much is said (`usageDetail`): auto takes it from the surface. */
enum class UsageDetail(val wire: String) { AUTO("auto"), SPARSE("sparse"), FULL("full") }

/** Which accounts the dock shows (`usageWhich`): those in use, or all. The page lists every one. */
enum class UsageWhich(val wire: String) { USE("use"), ALL("all") }

data class UiPrefs(
    val ui: UiInterface = UiInterface.NEW,
    val theme: ThemeChoice = ThemeChoice.NIGHT,
    /** Text size in percent: one of [SCALES]. */
    val textScale: Int = 100,
    val barLines: BarLines = BarLines.TWO,
    val indicator: RowIndicator = RowIndicator.RING,
    val density: RowDensity = RowDensity.ROOMY,
    val preset: ListPreset = ListPreset.NEEDS,
    val viewClaude: ViewPick = ViewPick.NATIVE,
    val viewCodex: ViewPick = ViewPick.NATIVE,
    /** The terminal's font size in sp, [TERM_FONT]. 11 is what the terminal has always used. */
    val termFont: Int = 11,
    /** Keys on the terminal's rail (10 or 11). Stored now; the rail that reads it is F4. */
    val railKeys: Int = 11,
    /** The bell: every notification on or off (F3b: the gate in notify/AlertGate; a timed mute is PhoneSettings.muteUntil). */
    val notifications: Boolean = true,
    val usageSide: UsageSide = UsageSide.WORKSPACE,
    val usageDock: UsageDock = UsageDock.LINE,
    /** Whether the permanent notification carries usage: off, always, or only near a limit. */
    val usageNote: UsageNoteMode = UsageNoteMode.ALWAYS,
    val usageDockLayout: UsageLayout = UsageLayout.STACKED,
    val usageMeter: UsageMeter = UsageMeter.BAR,
    val usageDensity: UsageDensity = UsageDensity.ROOMY,
    val usageDetail: UsageDetail = UsageDetail.AUTO,
    val usageWhich: UsageWhich = UsageWhich.USE,
    /** Where the frame's side panels go on a screen wide enough to dock (frame/FrameLayout.kt). */
    val frame: FramePrefs = FramePrefs(),
) {
    companion object {
        val SCALES = listOf(85, 100, 115, 130, 150)
        val TERM_FONT = 9..18
        val RAIL_KEYS = 10..11

        /** The names a page may `set` that live here (machine and the view engine live beside them in PhoneSettings). */
        val NAMES = setOf(
            "interface", "theme", "scale", "lines", "ind", "density", "preset", "viewClaude", "viewCodex", "termFont", "railKeys", "notify",
            "usageSide", "usageDock", "usageNote", "usageDockLayout", "meter", "usageDensity", "usageDetail", "usageWhich",
        )

        private inline fun <reified E : Enum<E>> wire(value: String, of: (E) -> String): E? = enumValues<E>().firstOrNull { of(it) == value }
    }

    /** These prefs with [name] set to [value] (the page's spelling), or null for a name or value that is not one. */
    fun with(name: String, value: String): UiPrefs? = when (name) {
        "interface" -> wire<UiInterface>(value) { it.wire }?.let { copy(ui = it) }
        "theme" -> wire<ThemeChoice>(value) { it.wire }?.let { copy(theme = it) }
        "scale" -> value.toIntOrNull()?.takeIf { it in SCALES }?.let { copy(textScale = it) }
        "lines" -> wire<BarLines>(value) { it.wire }?.let { copy(barLines = it) }
        "ind" -> wire<RowIndicator>(value) { it.wire }?.let { copy(indicator = it) }
        "density" -> wire<RowDensity>(value) { it.wire }?.let { copy(density = it) }
        "preset" -> wire<ListPreset>(value) { it.wire }?.let { copy(preset = it) }
        "viewClaude" -> wire<ViewPick>(value) { it.wire }?.let { copy(viewClaude = it) }
        "viewCodex" -> wire<ViewPick>(value) { it.wire }?.let { copy(viewCodex = it) }
        "termFont" -> value.toIntOrNull()?.takeIf { it in TERM_FONT }?.let { copy(termFont = it) }
        "railKeys" -> value.toIntOrNull()?.takeIf { it in RAIL_KEYS }?.let { copy(railKeys = it) }
        "notify" -> value.toBooleanStrictOrNull()?.let { copy(notifications = it) }
        "usageSide" -> wire<UsageSide>(value) { it.wire }?.let { copy(usageSide = it) }
        "usageDock" -> wire<UsageDock>(value) { it.wire }?.let { copy(usageDock = it) }
        "usageNote" -> wire<UsageNoteMode>(value) { it.wire }?.let { copy(usageNote = it) }
        "usageDockLayout" -> wire<UsageLayout>(value) { it.wire }?.let { copy(usageDockLayout = it) }
        "meter" -> wire<UsageMeter>(value) { it.wire }?.let { copy(usageMeter = it) }
        "usageDensity" -> wire<UsageDensity>(value) { it.wire }?.let { copy(usageDensity = it) }
        "usageDetail" -> wire<UsageDetail>(value) { it.wire }?.let { copy(usageDetail = it) }
        "usageWhich" -> wire<UsageWhich>(value) { it.wire }?.let { copy(usageWhich = it) }
        else -> null
    }

    /** Each value by its page name, as [with] reads it back. */
    fun wires(): Map<String, String> = mapOf(
        "interface" to ui.wire,
        "theme" to theme.wire,
        "scale" to textScale.toString(),
        "lines" to barLines.wire,
        "ind" to indicator.wire,
        "density" to density.wire,
        "preset" to preset.wire,
        "viewClaude" to viewClaude.wire,
        "viewCodex" to viewCodex.wire,
        "termFont" to termFont.toString(),
        "railKeys" to railKeys.toString(),
        "notify" to notifications.toString(),
        "usageSide" to usageSide.wire,
        "usageDock" to usageDock.wire,
        "usageNote" to usageNote.wire,
        "usageDockLayout" to usageDockLayout.wire,
        "meter" to usageMeter.wire,
        "usageDensity" to usageDensity.wire,
        "usageDetail" to usageDetail.wire,
        "usageWhich" to usageWhich.wire,
    )

    /** The view an agent of [agent]'s type opens in until the reader picks one (Settings → Views). */
    fun defaultTab(agent: SessionAgent?): AgentTab = when (agent) {
        SessionAgent.CLAUDE_CODE -> viewClaude.tab
        SessionAgent.CODEX -> viewCodex.tab
        null -> AgentTab.SESSION
    }

    private val ViewPick.tab: AgentTab get() = if (this == ViewPick.TERMINAL) AgentTab.TERMINAL else AgentTab.SESSION

    /** Whether night applies now: the choice, or the device's when it is System. */
    fun dark(systemDark: Boolean): Boolean = when (theme) {
        ThemeChoice.NIGHT -> true
        ThemeChoice.DAY -> false
        ThemeChoice.SYSTEM -> systemDark
    }
}
