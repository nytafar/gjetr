// How the widget is kept current (design 10): while the app's process lives it follows the usage shelf and redraws
// when what it shows changes (a level, a state, a figure); otherwise a periodic worker redraws it from the saved
// snapshot every 15 minutes, so the clock times it judges by stay true. Neither opens a link.
package no.nyta.gjetrlive.widget

import android.content.Context
import android.os.Build
import android.util.Log
import androidx.core.content.edit
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.updateAll
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.core.UsageAge
import no.nyta.gjetrlive.core.UsageShelf
import no.nyta.gjetrlive.core.UsageView

object UsageWidgets {
    private const val TAG = "GjetrUsageWidget"

    @Volatile private var source: ((Context) -> UsageShelf)? = null

    /** The shelf the app handed over, or null (the render test, or an app that did not install the widget). */
    fun shelf(context: Context): UsageShelf? = source?.invoke(context)

    /**
     * Called once from the app's Application.onCreate: where the usage shelf is, and, from Android 12, a redraw of
     * every placed widget whenever what it draws changes, while [scope] (the process) lives.
     */
    @OptIn(FlowPreview::class)
    fun install(context: Context, scope: CoroutineScope, shelf: (Context) -> UsageShelf) {
        source = shelf
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
        val app = context.applicationContext
        scope.launch {
            shelf(app).view
                .drop(1) // the empty view before the snapshot has loaded
                .map(::drawn)
                .distinctUntilChanged()
                .debounce(1_000)
                .collect {
                    try {
                        UsageWidget().updateAll(app)
                    } catch (e: Exception) {
                        Log.w(TAG, "redraw failed", e)
                    }
                }
        }
        scope.launch { setPreviews(app) }
    }

    /** What a redraw is for: an old picture, and each account's state, level and figures. Not the minute. */
    internal fun drawn(v: UsageView): Any = listOf(
        v.age == UsageAge.OLD,
        v.accounts.map { a ->
            listOf(a.id, a.label, a.state, a.level, a.inUse, a.running, a.notes.map { it.text }, a.windows.map { listOf(it.percent, it.level, it.reset, it.rolled, it.stale) })
        },
    )

    /** The picker's generated preview (Android 15), set once per app version: Android limits how often it may be. */
    private suspend fun setPreviews(app: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) return
        val prefs = app.getSharedPreferences("usage_widget", Context.MODE_PRIVATE)
        val version = app.packageManager.getPackageInfo(app.packageName, 0).longVersionCode
        if (prefs.getLong("previews", -1) == version) return
        try {
            if (GlanceAppWidgetManager(app).setWidgetPreviews(UsageWidgetReceiver::class) == GlanceAppWidgetManager.SET_WIDGET_PREVIEWS_RESULT_SUCCESS) prefs.edit { putLong("previews", version) }
        } catch (e: Exception) {
            Log.w(TAG, "could not set the widget's preview", e)
        }
    }
}

/** The 15-minute redraw, from the saved snapshot. Scheduled while a widget is placed. */
class UsageRefreshWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) UsageWidget().updateAll(applicationContext)
        return Result.success()
    }
}

object UsageRefresh {
    private const val WORK = "usage-widget-refresh"

    fun schedule(context: Context) {
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(
            WORK, ExistingPeriodicWorkPolicy.KEEP, PeriodicWorkRequestBuilder<UsageRefreshWorker>(15, TimeUnit.MINUTES).build(),
        )
    }

    fun cancel(context: Context) {
        WorkManager.getInstance(context).cancelUniqueWork(WORK)
    }
}
