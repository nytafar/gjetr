// Settings (spec 03), its own screen (from the workspace drawer): host and pairing, the watch, what the
// assistant gesture does, the terminal engine, the workspace drawer's machine filter, the hybrid preview
// (design 07, F0: its own screen, hybrid/HybridPreview.kt), about.
package no.nyta.gjetrlive.phone

import android.app.role.RoleManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.provider.Settings
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Switch
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.ClientState
import no.nyta.gjetrlive.core.HookAction
import no.nyta.gjetrlive.core.HookState
import no.nyta.gjetrlive.core.HostMessage
import no.nyta.gjetrlive.core.LineOrder
import no.nyta.gjetrlive.core.LinkState
import no.nyta.gjetrlive.core.RequestException
import no.nyta.gjetrlive.core.WorkspaceTrees

private fun isAssistant(context: Context): Boolean =
    context.getSystemService(RoleManager::class.java)?.isRoleHeld(RoleManager.ROLE_ASSISTANT) == true

/** Apps can't ask for the assistant role; the user picks it in the system's default-apps settings. */
private fun openAssistantSettings(context: Context) {
    for (action in listOf(Settings.ACTION_VOICE_INPUT_SETTINGS, Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS)) {
        try {
            context.startActivity(Intent(action).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            return
        } catch (_: ActivityNotFoundException) {
            // Try the next one.
        }
    }
}

@Composable
fun SettingsScreen(state: ClientState, onBack: () -> Unit, onHybridPreview: () -> Unit) {
    val context = LocalContext.current
    val graph = context.graph
    val pairing by graph.pairing.pairing.collectAsState()
    val assist by graph.settings.assist.collectAsState()
    val machine by graph.settings.machine.collectAsState()
    val engine by graph.settings.engine.collectAsState()
    val viewEngine by graph.settings.viewEngine.collectAsState()
    val ui by graph.settings.ui.collectAsState()
    var resumed by remember { mutableIntStateOf(0) }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { resumed++ }
    val assistant = remember(resumed) { isAssistant(context) }
    var repair by remember { mutableStateOf(false) }

    Column(Modifier.fillMaxSize()) {
        BackBar(stringResource(R.string.settings), onBack = onBack)
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
            // The way to the new interface (F3a) and back; in New, the rest of its settings are on its own page.
            Section(stringResource(R.string.settings_interface)) {
                Choice(stringResource(R.string.interface_new), ui.ui == UiInterface.NEW) { graph.settings.setUi("interface", UiInterface.NEW.wire) }
                Choice(stringResource(R.string.interface_classic), ui.ui == UiInterface.CLASSIC) { graph.settings.setUi("interface", UiInterface.CLASSIC.wire) }
                Text(stringResource(R.string.settings_interface_help), style = MaterialTheme.typography.bodySmall)
            }
            Section(stringResource(R.string.settings_host)) {
                pairing?.let { p ->
                    Text(stringResource(R.string.settings_host_line, state.host?.name ?: p.address, p.address))
                    Text(linkLabel(state, p.address), style = MaterialTheme.typography.bodySmall)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = { repair = !repair }) { Text(stringResource(R.string.settings_repair)) }
                    TextButton(onClick = { graph.pairing.clear() }) { Text(stringResource(R.string.unpair)) }
                }
                if (repair) PairForm(onPair = { graph.pairing.save(it).also { ok -> if (ok) repair = false } }, title = false)
            }
            // F3b: the bell and the background connection; what is sent is on the new interface's settings page.
            Section(stringResource(R.string.settings_notifications)) {
                val notify by graph.settings.notify.collectAsState()
                val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ConnectionService.sync(context) }
                fun needsPermission() = android.os.Build.VERSION.SDK_INT >= 33 && !AgentNotifications.allowed(context)
                SwitchRow(stringResource(R.string.settings_notifications_on), ui.notifications) { on ->
                    graph.settings.setBell(on)
                    // POST_NOTIFICATIONS is API 33; needsPermission() checks the level.
                    if (on && needsPermission()) ask.launch("android.permission.POST_NOTIFICATIONS")
                }
                SwitchRow(stringResource(R.string.background_label), notify.background) { on ->
                    graph.settings.setNotify("background", on.toString())
                    if (on && needsPermission()) ask.launch("android.permission.POST_NOTIFICATIONS") else ConnectionService.sync(context)
                }
                Text(stringResource(R.string.background_sub), style = MaterialTheme.typography.bodySmall)
            }
            Section(stringResource(R.string.settings_approval)) { ApprovalSection(state) }
            // Only a host that parks calls says how soon (design 06).
            if (state.parkAfterSec != null) Section(stringResource(R.string.settings_park)) { ParkSection(state) }
            Section(stringResource(R.string.hold_music)) { HoldMusicSection() }
            Section(stringResource(R.string.settings_hook)) { HookSection(state) }
            Section(stringResource(R.string.watch_title)) { WatchSection() }
            Section(stringResource(R.string.settings_assist)) {
                Choice(stringResource(R.string.assist_call_cos), assist == AssistAction.CALL_COS) { graph.settings.setAssist(AssistAction.CALL_COS) }
                Choice(stringResource(R.string.assist_open_app), assist == AssistAction.OPEN_APP) { graph.settings.setAssist(AssistAction.OPEN_APP) }
                Text(
                    stringResource(if (assistant) R.string.assist_is_default else R.string.assist_not_default),
                    style = MaterialTheme.typography.bodySmall,
                )
                OutlinedButton(onClick = { openAssistantSettings(context) }) { Text(stringResource(R.string.assist_choose)) }
            }
            Section(stringResource(R.string.settings_terminal_engine)) {
                for (e in TerminalEngine.entries) Choice(e.label, engine == e) { graph.settings.setEngine(e) }
                Text(stringResource(R.string.settings_terminal_engine_help), style = MaterialTheme.typography.bodySmall)
            }
            Section(stringResource(R.string.settings_view_engine)) {
                Choice(stringResource(R.string.view_engine_web), viewEngine == NativeViewEngine.WEB) { graph.settings.setViewEngine(NativeViewEngine.WEB) }
                Choice(stringResource(R.string.view_engine_classic), viewEngine == NativeViewEngine.CLASSIC) { graph.settings.setViewEngine(NativeViewEngine.CLASSIC) }
                Text(stringResource(R.string.settings_view_engine_help), style = MaterialTheme.typography.bodySmall)
            }
            Section(stringResource(R.string.settings_lists)) {
                Text(stringResource(R.string.settings_default_machine), style = MaterialTheme.typography.titleSmall)
                val machines = (state.workspace?.let(WorkspaceTrees::machineNames).orEmpty() + LineOrder.machines(state.lines) + listOfNotNull(machine)).distinct()
                Choice(stringResource(R.string.filter_all), machine == null) { graph.settings.setMachine(null) }
                for (m in machines) Choice(m, machine == m) { graph.settings.setMachine(m) }
            }
            Section(stringResource(R.string.hybrid_title)) {
                Text(stringResource(R.string.hybrid_help), style = MaterialTheme.typography.bodySmall)
                OutlinedButton(onClick = onHybridPreview) { Text(stringResource(R.string.hybrid_open)) }
            }
            Section(stringResource(R.string.settings_about)) {
                Text(stringResource(R.string.settings_version, BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE))
                state.host?.let { Text(stringResource(R.string.settings_host_version, it.name, it.version), style = MaterialTheme.typography.bodySmall) }
            }
        }
    }
}

@Composable
private fun SwitchRow(label: String, on: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().toggleable(value = on, role = Role.Switch, onValueChange = onChange).padding(vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, modifier = Modifier.weight(1f))
        Switch(checked = on, onCheckedChange = null)
    }
}

/**
 * «Krev trykk for godkjenning» (spec 04 §6): stored on the host, off by default. While on, only a tap on
 * the phone approves; CoS and the voice can't. Unknown until the host has sent `host.settings`.
 */
@Composable
private fun ApprovalSection(state: ClientState) {
    val client by LocalContext.current.graph.client.collectAsState()
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val on = state.requireTap
    val enabled = on != null && !busy && state.link == LinkState.UP && client != null
    Row(
        Modifier.fillMaxWidth().toggleable(
            value = on == true,
            enabled = enabled,
            role = Role.Switch,
            onValueChange = { want ->
                val c = client ?: return@toggleable
                busy = true
                error = null
                scope.launch {
                    try {
                        c.setRequireTap(want)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: RequestException) {
                        error = e.message ?: e.code
                    } finally {
                        busy = false
                    }
                }
            },
        ).padding(vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(stringResource(R.string.settings_require_tap), modifier = Modifier.weight(1f))
        Switch(checked = on == true, onCheckedChange = null, enabled = enabled)
    }
    Text(stringResource(R.string.settings_require_tap_help), style = MaterialTheme.typography.bodySmall)
    if (on == null) Text(stringResource(R.string.settings_require_tap_unknown), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
}

/**
 * «Parker samtalen etter» (design 06): stored on the host like «Krev trykk». A call whose line is working
 * and where nothing has been said for this long lets the voice go and comes back when there is
 * something to say. Av: never.
 */
@Composable
private fun ParkSection(state: ClientState) {
    val client by LocalContext.current.graph.client.collectAsState()
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val current = state.parkAfterSec ?: return
    val enabled = !busy && state.link == LinkState.UP && client != null
    Text(stringResource(R.string.settings_park_after), style = MaterialTheme.typography.titleSmall)
    for (sec in (PARK_CHOICES + current).distinct().sorted()) {
        val label = if (sec == 0) stringResource(R.string.settings_park_off) else stringResource(R.string.settings_park_seconds, sec)
        Choice(label, current == sec) {
            val c = client ?: return@Choice
            if (!enabled || sec == current) return@Choice
            busy = true
            error = null
            scope.launch {
                try {
                    c.setParkAfter(sec)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: RequestException) {
                    error = e.message ?: e.code
                } finally {
                    busy = false
                }
            }
        }
    }
    Text(stringResource(R.string.settings_park_help), style = MaterialTheme.typography.bodySmall)
    error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
}

private val PARK_CHOICES = listOf(0, 10, 15, 30, 60)

/** Hold music (issue #2): on or off, also while the agent works (#9), a ready-made stream, or one's own address. */
@Composable
private fun HoldMusicSection() {
    val settings = LocalContext.current.graph.settings
    val music by settings.holdMusic.collectAsState()
    SwitchRow(stringResource(R.string.hold_music_on), music.on) { settings.setHoldMusic(it) }
    if (music.on) SwitchRow(stringResource(R.string.hold_music_working), music.whileWorking) { settings.setWorkMusic(it) }
    for (p in HoldStreams.PRESETS) Choice(p.name, music.url == p.url) { settings.setHoldStream(p.url) }
    val own = HoldStreams.PRESETS.none { it.url == music.url }
    var text by remember { mutableStateOf(if (own) music.url else "") }
    Choice(stringResource(R.string.hold_music_own), own) { if (text.isNotBlank()) settings.setHoldStream(text) }
    OutlinedTextField(
        value = text,
        onValueChange = { text = it; if (it.isNotBlank()) settings.setHoldStream(it) },
        label = { Text(stringResource(R.string.hold_music_url)) },
        singleLine = true,
        modifier = Modifier.fillMaxWidth(),
    )
    Text(stringResource(R.string.hold_music_help), style = MaterialTheme.typography.bodySmall)
}

/** «Installer Claude-krok» per machine, after consent (spec 05, 11.3). */
@Composable
private fun HookSection(state: ClientState) {
    val client by LocalContext.current.graph.client.collectAsState()
    val scope = rememberCoroutineScope()
    var ask by remember { mutableStateOf<String?>(null) }
    // Per machine: the host's answer (claude.hook.state) or the request's error.
    val states = remember { mutableStateMapOf<String, HostMessage.ClaudeHookState>() }
    val errors = remember { mutableStateMapOf<String, String>() }
    var busy by remember { mutableStateOf<String?>(null) }
    val machines = state.workspace?.let(WorkspaceTrees::machineNames).orEmpty()
    val up = state.link == LinkState.UP && client != null
    suspend fun run(c: CallClient, m: String, action: HookAction) {
        try {
            states[m] = c.claudeHook(m, action)
            errors.remove(m)
        } catch (e: CancellationException) {
            throw e
        } catch (e: RequestException) {
            errors[m] = e.message ?: e.code
        }
    }
    LaunchedEffect(client, up, machines) {
        val c = client ?: return@LaunchedEffect
        if (up) for (m in machines) if (m !in states) run(c, m, HookAction.CHECK)
    }
    Text(stringResource(R.string.settings_hook_help), style = MaterialTheme.typography.bodySmall)
    if (machines.isEmpty()) Text(stringResource(R.string.no_workspace), style = MaterialTheme.typography.bodySmall)
    for (m in machines) {
        val s = states[m]
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(m)
                val line = errors[m] ?: s?.let { hookLine(it) }
                line?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            }
            val canInstall = s == null || s.state == HookState.MISSING || s.state == HookState.OUTDATED
            if (canInstall) {
                OutlinedButton(onClick = { ask = m }, enabled = busy == null && up) {
                    Text(stringResource(if (busy == m) R.string.settings_hook_installing else R.string.settings_hook_install))
                }
            }
        }
    }
    ask?.let { m ->
        AlertDialog(
            onDismissRequest = { ask = null },
            title = { Text(stringResource(R.string.settings_hook_confirm_title, m)) },
            text = { Text(stringResource(R.string.settings_hook_confirm_text)) },
            confirmButton = {
                TextButton(onClick = {
                    ask = null
                    val c = client ?: return@TextButton
                    busy = m
                    scope.launch {
                        try {
                            run(c, m, HookAction.INSTALL)
                        } finally {
                            busy = null
                        }
                    }
                }) { Text(stringResource(R.string.settings_hook_install)) }
            },
            dismissButton = { TextButton(onClick = { ask = null }) { Text(stringResource(R.string.cancel)) } },
        )
    }
}

@Composable
private fun hookLine(s: HostMessage.ClaudeHookState): String = when (s.state) {
    HookState.INSTALLED -> stringResource(R.string.settings_hook_installed)
    HookState.OUTDATED -> stringResource(R.string.settings_hook_outdated)
    HookState.MISSING -> stringResource(R.string.settings_hook_missing)
    HookState.REFUSED -> stringResource(R.string.settings_hook_refused, s.why ?: s.settingsPath.orEmpty())
    HookState.UNAVAILABLE -> stringResource(R.string.settings_hook_unavailable, s.why.orEmpty())
}

@Composable
private fun Section(title: String, content: @Composable ColumnScope.() -> Unit) {
    Spacer(Modifier.height(12.dp))
    Text(title, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.primary)
    Spacer(Modifier.height(4.dp))
    Column(verticalArrangement = Arrangement.spacedBy(4.dp), content = content)
    Spacer(Modifier.height(12.dp))
    HorizontalDivider()
}

@Composable
private fun Choice(label: String, selected: Boolean, onSelect: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().selectable(selected = selected, onClick = onSelect, role = Role.RadioButton).padding(vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RadioButton(selected = selected, onClick = null)
        Text(label, modifier = Modifier.padding(start = 8.dp))
    }
}

@Composable
private fun WatchSection() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var text by remember { mutableStateOf("") }
    var result by remember { mutableStateOf<String?>(null) }
    val sent = stringResource(R.string.watch_sent)
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedTextField(
            value = text, onValueChange = { text = it; result = null }, modifier = Modifier.weight(1f),
            label = { Text(stringResource(R.string.watch_endpoint)) }, singleLine = true,
        )
        OutlinedButton(onClick = {
            scope.launch {
                val error = WatchPairing.push(context, text)
                result = error ?: sent
            }
        }, enabled = text.isNotBlank()) { Text(stringResource(R.string.watch_send)) }
    }
    result?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
}
