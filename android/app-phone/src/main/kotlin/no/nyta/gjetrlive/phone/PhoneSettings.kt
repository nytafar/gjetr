package no.nyta.gjetrlive.phone

import android.content.Context
import androidx.core.content.edit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import no.nyta.gjetrlive.core.LineSort

/** What the assistant gesture (and ACTION_ASSIST) does. */
enum class AssistAction { CALL_COS, OPEN_APP }

/**
 * The phone's own choices, in app-private SharedPreferences. The machine filter and the sort are one
 * value each: the chips on the home screen change them, and they are remembered between sessions;
 * the settings screen shows and sets the same values.
 */
class PhoneSettings(context: Context) {
    private companion object {
        const val FILE = "gjetr_settings"
        const val KEY_MACHINE = "machine"
        const val KEY_SORT = "sort"
        const val KEY_ASSIST = "assist"
    }

    private val prefs = context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    private val mutableMachine = MutableStateFlow(prefs.getString(KEY_MACHINE, null))
    /** The machine filter; null = «Alle». */
    val machine: StateFlow<String?> = mutableMachine.asStateFlow()

    private val mutableSort = MutableStateFlow(enumOr(prefs.getString(KEY_SORT, null), LineSort.STATE))
    val sort: StateFlow<LineSort> = mutableSort.asStateFlow()

    private val mutableAssist = MutableStateFlow(enumOr(prefs.getString(KEY_ASSIST, null), AssistAction.CALL_COS))
    val assist: StateFlow<AssistAction> = mutableAssist.asStateFlow()

    fun setMachine(machine: String?) {
        prefs.edit { if (machine == null) remove(KEY_MACHINE) else putString(KEY_MACHINE, machine) }
        mutableMachine.value = machine
    }

    fun setSort(sort: LineSort) {
        prefs.edit { putString(KEY_SORT, sort.name) }
        mutableSort.value = sort
    }

    fun setAssist(action: AssistAction) {
        prefs.edit { putString(KEY_ASSIST, action.name) }
        mutableAssist.value = action
    }
}

internal inline fun <reified E : Enum<E>> enumOr(name: String?, fallback: E): E =
    name?.let { n -> enumValues<E>().firstOrNull { it.name == n } } ?: fallback
