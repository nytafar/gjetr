// A widget's own setup (design 10): layout, meter, density, detail and which accounts, opened by a long press on
// the widget (reconfigurable) and optional when it is placed. Stored in that widget's Glance state.
package no.nyta.gjetrlive.widget

import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.annotation.RequiresApi
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.datastore.preferences.core.Preferences
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.state.getAppWidgetState
import androidx.glance.appwidget.state.updateAppWidgetState
import androidx.glance.state.PreferencesGlanceStateDefinition
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.launch

@RequiresApi(Build.VERSION_CODES.S)
class UsageWidgetSetup : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val widgetId = intent?.extras?.getInt(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
            ?: AppWidgetManager.INVALID_APPWIDGET_ID
        // Leaving without Done keeps what the widget had (or, when it is being placed, the defaults).
        setResult(RESULT_OK, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId))
        if (widgetId == AppWidgetManager.INVALID_APPWIDGET_ID) {
            finish()
            return
        }
        lifecycleScope.launch {
            val manager = GlanceAppWidgetManager(this@UsageWidgetSetup)
            val glanceId = manager.getGlanceIdBy(widgetId)
            val now = setupOf(getAppWidgetState<Preferences>(this@UsageWidgetSetup, PreferencesGlanceStateDefinition, glanceId))
            setContent {
                SetupTheme {
                    val scope = rememberCoroutineScope()
                    SetupScreen(now, onDone = { s ->
                        scope.launch {
                            updateAppWidgetState(this@UsageWidgetSetup, glanceId) { writeSetup(it, s) }
                            UsageWidget().update(this@UsageWidgetSetup, glanceId)
                            finish()
                        }
                    }, onCancel = ::finish)
                }
            }
        }
    }
}

@RequiresApi(Build.VERSION_CODES.S)
@Composable
private fun SetupTheme(content: @Composable () -> Unit) {
    val context = LocalContext.current
    MaterialTheme(colorScheme = if (isSystemInDarkTheme()) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)) {
        Surface(Modifier.fillMaxSize()) { content() }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun <T> Choice(title: String, note: String, options: List<T>, label: (T) -> String, chosen: T, onPick: (T) -> Unit) {
    Column(Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
        Text(title, style = MaterialTheme.typography.titleSmall)
        Text(note, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            for (o in options) FilterChip(selected = o == chosen, onClick = { onPick(o) }, label = { Text(label(o)) })
        }
    }
}

@Composable
private fun SetupScreen(initial: WidgetSetup, onDone: (WidgetSetup) -> Unit, onCancel: () -> Unit) {
    var s by remember { mutableStateOf(initial) }
    Column(Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(20.dp)) {
        Text("Usage widget", style = MaterialTheme.typography.headlineSmall)
        Choice("Layout", "Auto lets the widget's size pick. A chosen layout is used at every size it fits.", WidgetLayout.entries, { it.label }, s.layout) { s = s.copy(layout = it) }
        Choice("Meter", "How a window is drawn.", Meter.entries, { it.label }, s.meter) { s = s.copy(meter = it) }
        Choice("Density", "Tight fits more in the same size.", Density.entries, { it.label }, s.density) { s = s.copy(density = it) }
        Choice("Detail", "Auto shows as much as fits; sparse is the figures alone.", Detail.entries, { it.label }, s.detail) { s = s.copy(detail = it) }
        Choice("Accounts", "In use: those agents run on, and each provider's default login.", Which.entries, { it.label }, s.which) { s = s.copy(which = it) }
        Row(Modifier.fillMaxWidth().padding(top = 16.dp), horizontalArrangement = Arrangement.End) {
            TextButton(onClick = onCancel) { Text("Cancel") }
            Button(onClick = { onDone(s) }) { Text("Done") }
        }
    }
}
