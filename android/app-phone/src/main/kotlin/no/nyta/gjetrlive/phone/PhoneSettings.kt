package no.nyta.gjetrlive.phone

import android.content.Context
import androidx.core.content.edit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/** What the assistant gesture (and ACTION_ASSIST) does. */
enum class AssistAction { CALL_COS, OPEN_APP }

/** What draws an agent's session view (design 07): the app's own Compose view, or the plugin's in a WebView (F2). */
enum class NativeViewEngine { CLASSIC, WEB }

/**
 * The phone's own choices, in app-private SharedPreferences. The machine filter is one value: the
 * chips in the workspace drawer change it, and they are remembered between sessions;
 * the settings screen shows and sets the same values.
 */
class PhoneSettings(context: Context) {
    private companion object {
        const val FILE = "gjetr_settings"
        const val KEY_MACHINE = "machine"
        const val KEY_ASSIST = "assist"
        const val KEY_ENGINE = "terminal_engine"
        const val KEY_VIEW_ENGINE = "native_view_engine"
    }

    private val prefs = context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    private val mutableMachine = MutableStateFlow(prefs.getString(KEY_MACHINE, null))
    /** The machine filter; null = «Alle». */
    val machine: StateFlow<String?> = mutableMachine.asStateFlow()

    private val mutableAssist = MutableStateFlow(enumOr(prefs.getString(KEY_ASSIST, null), AssistAction.CALL_COS))
    val assist: StateFlow<AssistAction> = mutableAssist.asStateFlow()

    private val mutableEngine = MutableStateFlow(enumOr(prefs.getString(KEY_ENGINE, null), TerminalEngine.GHOSTTY))
    /** Which renderer draws terminals (Innstillinger → Terminalmotor). */
    val engine: StateFlow<TerminalEngine> = mutableEngine.asStateFlow()

    fun setEngine(engine: TerminalEngine) {
        prefs.edit { putString(KEY_ENGINE, engine.name) }
        mutableEngine.value = engine
    }

    private val mutableViewEngine = MutableStateFlow(enumOr(prefs.getString(KEY_VIEW_ENGINE, null), NativeViewEngine.CLASSIC))
    /** Which view draws an agent's session (Settings → Native view engine); Classic until the web one has proved itself. */
    val viewEngine: StateFlow<NativeViewEngine> = mutableViewEngine.asStateFlow()

    fun setViewEngine(engine: NativeViewEngine) {
        prefs.edit { putString(KEY_VIEW_ENGINE, engine.name) }
        mutableViewEngine.value = engine
    }

    fun setMachine(machine: String?) {
        prefs.edit { if (machine == null) remove(KEY_MACHINE) else putString(KEY_MACHINE, machine) }
        mutableMachine.value = machine
    }

    fun setAssist(action: AssistAction) {
        prefs.edit { putString(KEY_ASSIST, action.name) }
        mutableAssist.value = action
    }

    private val mutableUi = MutableStateFlow(
        UiPrefs().let { defaults ->
            defaults.wires().keys.fold(defaults) { acc, name -> prefs.getString(UI_PREFIX + name, null)?.let { acc.with(name, it) } ?: acc }
        },
    )
    /** The new interface's settings (F3a), and which interface is on. */
    val ui: StateFlow<UiPrefs> = mutableUi.asStateFlow()

    /**
     * A shell page's `set` (design 07, F3a): the machine chips, the native view engine, or one of [ui].
     * False for a name or value it does not know.
     */
    fun applyShellSet(name: String, value: String?): Boolean = when (name) {
        "machine" -> {
            setMachine(value)
            true
        }
        "viewEngine" -> when (value) {
            "web" -> true.also { setViewEngine(NativeViewEngine.WEB) }
            "classic" -> true.also { setViewEngine(NativeViewEngine.CLASSIC) }
            else -> false
        }
        else -> value != null && setUi(name, value)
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

internal inline fun <reified E : Enum<E>> enumOr(name: String?, fallback: E): E =
    name?.let { n -> enumValues<E>().firstOrNull { it.name == n } } ?: fallback
