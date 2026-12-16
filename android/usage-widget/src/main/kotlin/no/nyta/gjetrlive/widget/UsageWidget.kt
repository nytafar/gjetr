// The home-screen widget for usage (design 10): one widget whose size decides what it shows. The launcher picks the
// nearest declared step (SizeMode.Responsive); the fit (UsageFit.kt) works out what that step holds, and
// UsageContent.kt draws it. It reads the usage shelf the app hands it (UsageWidgets.install) and never opens a link:
// a cold start reads the saved snapshot, a live process follows the shelf's view.
package no.nyta.gjetrlive.widget

import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.annotation.RequiresApi
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.LocalContext
import androidx.glance.LocalSize
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.appWidgetBackground
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.currentState
import androidx.glance.layout.Column
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.padding
import androidx.glance.state.GlanceStateDefinition
import androidx.glance.state.PreferencesGlanceStateDefinition
import no.nyta.gjetrlive.core.UsageAge
import no.nyta.gjetrlive.core.UsageShelf
import no.nyta.gjetrlive.core.UsageView

/** The widget. [fixed]: a picture to draw instead of the shelf's (the offscreen renders). */
@RequiresApi(Build.VERSION_CODES.S)
class UsageWidget(private val fixed: UsageView? = null) : GlanceAppWidget() {
    override val sizeMode = SizeMode.Responsive(STEPS.map { DpSize(it.widthDp.dp, it.heightDp.dp) }.toSet())
    override val previewSizeMode = SizeMode.Responsive(setOf(DpSize(STEPS[3].widthDp.dp, STEPS[3].heightDp.dp)))
    override val stateDefinition: GlanceStateDefinition<*> = PreferencesGlanceStateDefinition

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val shelf = if (fixed == null) UsageWidgets.shelf(context) else null
        val first = fixed ?: shelf?.current() ?: UsageView.EMPTY
        provideContent {
            val view = if (shelf == null) first else follow(shelf, first)
            UsageWidgetContent(view, setupOf(currentState<Preferences>()))
        }
    }

    /** The picker's preview on Android 15 and later: the made-up picture at the default setup. */
    override suspend fun providePreview(context: Context, widgetCategory: Int) {
        provideContent { UsageWidgetContent(UsageSamples.LIVE, WidgetSetup()) }
    }
}

/** The shelf's view as it changes while the widget is drawn; [first] (the saved snapshot) until the shelf has loaded. */
@Composable
private fun follow(shelf: UsageShelf, first: UsageView): UsageView {
    val view by produceState(first, shelf) {
        var loaded = false
        shelf.view.collect { v ->
            if (loaded || v != UsageView.EMPTY) {
                loaded = true
                value = v
            }
        }
    }
    return view
}

/** The action a tap sends to the app's launcher activity: open the usage page (the app's `ACTION_OPEN_USAGE`). */
const val OPEN_USAGE = "no.nyta.gjetrlive.OPEN_USAGE"

/** The widget's picture of [view] with [setup], at the size Glance draws it at. */
@RequiresApi(Build.VERSION_CODES.S)
@Composable
fun UsageWidgetContent(view: UsageView, setup: WidgetSetup) {
    val context = LocalContext.current
    val size = LocalSize.current
    val scale = context.resources.configuration.fontScale
    val fit = fit(setup, size.width.value, size.height.value, scale, view)
    val d = Draw(context, fit, scale, old = view.age == UsageAge.OLD)
    // A tap opens the app on its usage page: the launcher activity, asked by action (OPEN_USAGE).
    val open = context.packageManager.getLaunchIntentForPackage(context.packageName)?.let { Intent(it).setAction(OPEN_USAGE) }
    val frame = GlanceModifier.fillMaxSize().appWidgetBackground()
        .cornerRadius(android.R.dimen.system_app_widget_background_radius)
        .background(ink(R.color.usage_surface))
        .padding(horizontal = d.t.padH.dp, vertical = d.t.padV.dp)
    Column(if (open != null) frame.clickable(actionStartActivity(open)) else frame) {
        UsageBody(d, view)
    }
}

// A widget's own setup, in its Glance state ------------------------------------------------------------------------

private val LAYOUT = stringPreferencesKey("layout")
private val METER = stringPreferencesKey("meter")
private val DENSITY = stringPreferencesKey("density")
private val DETAIL = stringPreferencesKey("detail")
private val WHICH = stringPreferencesKey("accounts")

fun setupOf(p: Preferences): WidgetSetup {
    val d = WidgetSetup()
    return WidgetSetup(
        layout = WidgetLayout.entries.firstOrNull { it.id == p[LAYOUT] } ?: d.layout,
        meter = Meter.entries.firstOrNull { it.id == p[METER] } ?: d.meter,
        density = Density.entries.firstOrNull { it.id == p[DENSITY] } ?: d.density,
        detail = Detail.entries.firstOrNull { it.id == p[DETAIL] } ?: d.detail,
        which = Which.entries.firstOrNull { it.id == p[WHICH] } ?: d.which,
    )
}

fun writeSetup(p: androidx.datastore.preferences.core.MutablePreferences, s: WidgetSetup) {
    p[LAYOUT] = s.layout.id
    p[METER] = s.meter.id
    p[DENSITY] = s.density.id
    p[DETAIL] = s.detail.id
    p[WHICH] = s.which.id
}

/** The widget's receiver; the app's manifest declares it, enabled from Android 12 (@bool/usage_widget). */
@RequiresApi(Build.VERSION_CODES.S)
class UsageWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget get() = UsageWidget()

    override fun onEnabled(context: Context) {
        super.onEnabled(context)
        UsageRefresh.schedule(context)
    }

    override fun onDisabled(context: Context) {
        super.onDisabled(context)
        UsageRefresh.cancel(context)
    }
}
