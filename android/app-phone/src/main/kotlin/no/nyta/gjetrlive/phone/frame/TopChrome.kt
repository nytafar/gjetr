// The new frame's top (design 07 §3b, §3c; apps/ui topbar.html is the drawing): the bar, one line of 52 dp
// with the agent's mark in its ring, its name and where it is, the pill with what waits, one icon to switch
// between the native view and the terminal, and the call button; during a call the voice strip above it
// (line, state, time, mute, hold, hang up, always in those places) and one line of caption while something
// is said. With the one-line setting the call is a pill in the bar instead, and hold is on the call screen.
// No buttons for the panels: they come in from the edges.
package no.nyta.gjetrlive.phone.frame

import androidx.compose.ui.unit.sp
import no.nyta.gjetrlive.phone.theme.GjGlyphs
import no.nyta.gjetrlive.phone.theme.LocalGjTheme
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import no.nyta.gjetrlive.core.Caption
import no.nyta.gjetrlive.core.Role as CaptionRole
import no.nyta.gjetrlive.phone.R
import no.nyta.gjetrlive.phone.theme.GjIcons
import no.nyta.gjetrlive.phone.theme.GjPalette
import no.nyta.gjetrlive.phone.theme.GjScaled
import no.nyta.gjetrlive.phone.theme.GjTokens
import no.nyta.gjetrlive.phone.theme.LocalGj
import no.nyta.gjetrlive.phone.PaneView

/** What the strip shows of the voice session. [time]: m:ss, or null while there is none. */
data class VoiceUi(
    val line: String,
    val state: VoiceState,
    val time: String?,
    val elsewhere: Boolean,
    val caption: Caption?,
)

/** What the bar shows of the middle. */
data class BarUi(
    val title: String,
    val sub: String,
    val agent: String?,
    val look: RowLook,
    val counts: WaitCounts,
    val switchTo: PaneView? = null,
)

private val GjBold = FontWeight(GjTokens.weightBold)
private val GjMedium = FontWeight(GjTokens.weightMedium)

@Composable
private fun voiceWord(s: VoiceState): String = stringResource(
    when (s) {
        VoiceState.RINGING -> R.string.voice_ringing
        VoiceState.LISTENING -> R.string.voice_listening
        VoiceState.SPEAKING -> R.string.voice_speaking
        VoiceState.MUTED -> R.string.voice_muted
        VoiceState.HOLD -> R.string.voice_hold
        VoiceState.PARKED -> R.string.voice_parked
    },
)

/**
 * The voice strip as it sits in a pane, over the bar: the strip and the caption line under it. Where else the
 * call can sit (#10: the row of its line in the docked agents panel) is the panel page's voice strip (apps/ui
 * lib.js `voiceStrip`, its row placement); either way a tap on the line runs [onLine].
 */
@Composable
fun PaneVoice(voice: VoiceUi, onLine: () -> Unit, onMute: () -> Unit, onHold: () -> Unit, onHangUp: () -> Unit) {
    VoiceStrip(voice, onLine, onMute, onHold, onHangUp)
    CaptionLine(voice.caption, voice.line)
}

/** The voice strip: who is on the line and its state, the time, then mute, hold and hang up. */
@Composable
fun VoiceStrip(voice: VoiceUi, onLine: () -> Unit, onMute: () -> Unit, onHold: () -> Unit, onHangUp: () -> Unit) {
    val gj = LocalGj.current
    val ringing = voice.state == VoiceState.RINGING
    Row(
        Modifier.fillMaxWidth().heightIn(min = GjScaled.strip).background(gj.surface).background(gj.callSoft).padding(end = GjScaled.space3),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            Modifier.weight(1f).height(GjScaled.strip)
                .clickable(onClickLabel = if (voice.elsewhere) stringResource(R.string.go_to_line, voice.line) else stringResource(R.string.open_call), role = Role.Button, onClick = onLine)
                .padding(start = GjScaled.space5, end = GjScaled.space2),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(GjScaled.space3),
        ) {
            VoiceLead(voice.state, gj.call)
            Text(voice.line, color = gj.text, fontSize = GjScaled.textSm, fontWeight = GjBold, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
            Text(voiceWord(voice.state), color = gj.call, fontSize = GjScaled.textSm, maxLines = 1)
            if (voice.elsewhere) Icon(GjIcons.ChevronRight, null, tint = gj.textFaint, modifier = Modifier.size(13.dp).offset(x = (-4).dp))
        }
        voice.time?.let { Text(it, color = gj.textMuted, fontSize = GjScaled.textSm, modifier = Modifier.padding(end = GjScaled.space2)) }
        val muted = voice.state == VoiceState.MUTED
        val held = voice.state == VoiceState.HOLD
        StripButton(if (muted) GjIcons.MicOff else GjIcons.Mic, stringResource(if (muted) R.string.unmute else R.string.mute), pressed = muted, enabled = !ringing, onClick = onMute)
        StripButton(if (held) GjIcons.Play else GjIcons.Pause, stringResource(if (held) R.string.resume else R.string.hold), pressed = held, enabled = !ringing, onClick = onHold)
        EndButton(32.dp, onHangUp, Modifier.padding(start = GjScaled.space2))
    }
}

@Composable
private fun StripButton(icon: ImageVector, label: String, pressed: Boolean, enabled: Boolean, onClick: () -> Unit) {
    val gj = LocalGj.current
    Box(
        Modifier.size(width = 40.dp, height = 36.dp).clip(RoundedCornerShape(GjScaled.radiusPill))
            .background(if (pressed) gj.press else Color.Transparent)
            .clickable(enabled = enabled, onClickLabel = label, role = Role.Button, onClick = onClick)
            .alpha(if (enabled) 1f else 0.3f),
        contentAlignment = Alignment.Center,
    ) { Icon(icon, label, tint = gj.text, modifier = Modifier.size(GjTokens.iconS)) }
}

@Composable
private fun EndButton(size: Dp, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val gj = LocalGj.current
    val label = stringResource(R.string.hang_up)
    Box(
        modifier.size(size).clip(RoundedCornerShape(GjScaled.radiusPill)).background(gj.hangup).clickable(onClickLabel = label, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) { Icon(GjIcons.PhoneOff, label, tint = gj.onSignal, modifier = Modifier.size(13.dp)) }
}

/** The strip's first sign: five bars while the line is live, else what it is waiting on. */
@Composable
private fun VoiceLead(state: VoiceState, color: Color) {
    when (state) {
        VoiceState.RINGING -> Icon(GjIcons.Phone, null, tint = color, modifier = Modifier.size(GjTokens.iconS))
        VoiceState.HOLD, VoiceState.PARKED -> Icon(GjIcons.Pause, null, tint = color, modifier = Modifier.size(GjTokens.iconS))
        else -> Levels(state, color)
    }
}

/** Five bars that move while someone is heard, lie low while the line listens, and lie flat when muted. */
@Composable
private fun Levels(state: VoiceState, color: Color) {
    val moving = (state == VoiceState.SPEAKING || state == VoiceState.LISTENING) && !LocalGjTheme.current.still
    val transition = rememberInfiniteTransition(label = "levels")
    val phases = listOf(0.7f, 0.2f, 0.5f, 0.05f, 0.35f)
    val period = if (state == VoiceState.SPEAKING) 900 else 1600
    val top = if (state == VoiceState.SPEAKING) 1f else 0.55f
    Row(Modifier.size(GjTokens.iconS), horizontalArrangement = Arrangement.spacedBy(2.dp, Alignment.CenterHorizontally), verticalAlignment = Alignment.CenterVertically) {
        for (phase in phases) {
            val t by transition.animateFloat(0f, 1f, infiniteRepeatable(tween(period, easing = LinearEasing), RepeatMode.Reverse), label = "level")
            val v = ((t + phase) % 1f)
            val h = if (moving) 0.25f + (top - 0.25f) * v else 0.25f
            Box(Modifier.width(2.dp).fillMaxHeight(h).background(color, RoundedCornerShape(1.dp)))
        }
    }
}

/**
 * One line of what is said, only while something is (and a few seconds after, so it can be read). "You"
 * for the user, the line's name for the voice.
 */
@Composable
fun CaptionLine(caption: Caption?, line: String) {
    val gj = LocalGj.current
    var shown by remember { mutableStateOf<Caption?>(null) }
    LaunchedEffect(caption) {
        if (caption == null) {
            shown = null
            return@LaunchedEffect
        }
        shown = caption
        if (caption.final) {
            delay(CAPTION_LINGER_MS)
            shown = null
        }
    }
    val c = shown
    val you = stringResource(R.string.caption_you)
    AnimatedVisibility(c != null, enter = expandVertically(), exit = shrinkVertically()) {
        val text = c ?: return@AnimatedVisibility
        Text(
            buildAnnotatedString {
                withStyle(SpanStyle(color = gj.text, fontWeight = GjMedium)) { append(if (text.role == CaptionRole.USER) you else line) }
                append(" ")
                append(text.text)
            },
            color = gj.textMuted,
            fontSize = GjScaled.textSm,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.fillMaxWidth().background(gj.surface).bottomBorder(gj.border).padding(start = GjScaled.space5, end = GjScaled.space5, top = GjScaled.space2, bottom = 6.dp),
        )
    }
}

private const val CAPTION_LINGER_MS = 4_000L

/**
 * The bar. [voice] in the bar (the one-line setting) is the pill: its icon mutes, its time opens the call
 * screen, its end button hangs up. [onCall] is the call button when there is no voice (long press: pick
 * the line), null for none.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun TopBar(
    bar: BarUi,
    pillVoice: VoiceUi?,
    onWaiting: () -> Unit,
    onToggleView: () -> Unit,
    onShowMessages: (() -> Unit)?,
    onCall: (() -> Unit)?,
    onPickLine: (() -> Unit)?,
    onMute: () -> Unit,
    onOpenCall: () -> Unit,
    onHangUp: () -> Unit,
    lineMenu: @Composable () -> Unit = {},
) {
    val gj = LocalGj.current
    Row(
        Modifier.fillMaxWidth().heightIn(min = GjScaled.bar).background(gj.surface).bottomBorder(gj.border).padding(start = GjScaled.space4, end = GjScaled.space2),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(GjScaled.space1),
    ) {
        Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            AgentRing(bar.agent, bar.look)
            Column(Modifier.weight(1f, fill = false)) {
                Text(bar.title, color = gj.text, fontSize = GjScaled.textBase, fontWeight = GjBold, maxLines = 1, overflow = TextOverflow.Ellipsis, lineHeight = GjScaled.textBase * GjTokens.leadingTight)
                if (bar.sub.isNotEmpty()) Text(bar.sub, color = gj.textMuted, fontSize = GjScaled.textXs, maxLines = 1, overflow = TextOverflow.Ellipsis, lineHeight = GjScaled.textXs * GjTokens.leadingTight)
            }
        }
        if (bar.counts.any) WaitingPill(bar.counts, onWaiting)
        onShowMessages?.let { ViewIcon(PaneView.MESSAGES, it) }
        bar.switchTo?.let { ViewIcon(it, onToggleView) }
        when {
            pillVoice != null -> CallPill(pillVoice, onMute, onOpenCall, onHangUp)
            onCall != null -> Box {
                val label = stringResource(R.string.call)
                Box(
                    Modifier.padding(horizontal = GjScaled.space2).size(36.dp).clip(RoundedCornerShape(GjScaled.radiusPill)).background(gj.callSoft)
                        .combinedClickable(onClickLabel = label, onLongClickLabel = stringResource(R.string.pick_line), role = Role.Button, onClick = onCall, onLongClick = onPickLine),
                    contentAlignment = Alignment.Center,
                ) { Icon(GjIcons.Phone, label, tint = gj.call, modifier = Modifier.size(GjTokens.iconS)) }
                lineMenu()
            }
        }
    }
}

@Composable
private fun ViewIcon(view: PaneView, onClick: () -> Unit) {
    val (icon, label) = when (view) {
        PaneView.SESSION -> GjIcons.MessageSquareText to R.string.show_native
        PaneView.TERMINAL -> GjIcons.SquareTerminal to R.string.show_terminal
        PaneView.MESSAGES -> GjIcons.AudioLines to R.string.show_messages
    }
    BarIcon(icon, stringResource(label), onClick)
}

@Composable
private fun BarIcon(icon: ImageVector, label: String, onClick: () -> Unit) {
    val gj = LocalGj.current
    Box(
        Modifier.size(GjTokens.touch).clip(RoundedCornerShape(GjScaled.radiusPill)).clickable(onClickLabel = label, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) { Icon(icon, label, tint = gj.textMuted, modifier = Modifier.size(GjScaled.icon)) }
}

/** The two counts (needs you, done) as one pill; a tap opens the agents panel. */
@Composable
private fun WaitingPill(counts: WaitCounts, onClick: () -> Unit) {
    val gj = LocalGj.current
    Row(
        Modifier.height(28.dp).clip(RoundedCornerShape(GjScaled.radiusPill)).background(gj.surfaceHigh)
            .clickable(onClickLabel = stringResource(R.string.open_agents), role = Role.Button, onClick = onClick)
            .padding(horizontal = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(GjScaled.space3),
    ) {
        if (counts.blocked > 0) Count(counts.blocked, gj.blocked)
        if (counts.done > 0) Count(counts.done, gj.done)
    }
}

@Composable
private fun Count(n: Int, color: Color, size: TextUnit = GjScaled.textXs) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(3.dp)) {
        Box(Modifier.size(6.dp).background(color, CircleShape))
        Text(n.toString(), color = color, fontSize = size, fontWeight = GjBold)
    }
}

/** The call in the bar (one line): state icon (mute), the time or the state (the call screen), hang up. */
@Composable
private fun RowScope.CallPill(voice: VoiceUi, onMute: () -> Unit, onOpenCall: () -> Unit, onHangUp: () -> Unit) {
    val gj = LocalGj.current
    val held = voice.state == VoiceState.HOLD
    Row(
        Modifier.padding(horizontal = GjScaled.space2).height(36.dp).clip(RoundedCornerShape(GjScaled.radiusPill))
            .background(if (held) gj.surfaceHigh else gj.callSoft).padding(start = 10.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        val muted = voice.state == VoiceState.MUTED
        Box(Modifier.clickable(enabled = voice.state != VoiceState.RINGING, onClickLabel = stringResource(if (muted) R.string.unmute else R.string.mute), role = Role.Button, onClick = onMute)) {
            when {
                muted -> Icon(GjIcons.MicOff, null, tint = gj.error, modifier = Modifier.size(GjTokens.iconS))
                held -> Icon(GjIcons.Pause, null, tint = gj.textMuted, modifier = Modifier.size(GjTokens.iconS))
                else -> VoiceLead(voice.state, gj.call)
            }
        }
        val word = when (voice.state) {
            VoiceState.RINGING, VoiceState.HOLD, VoiceState.PARKED -> voiceWord(voice.state).trimEnd('…')
            else -> voice.time ?: voiceWord(voice.state)
        }
        Text(
            word,
            color = if (held) gj.textMuted else gj.text,
            fontSize = GjScaled.textSm,
            maxLines = 1,
            modifier = Modifier.clickable(onClickLabel = stringResource(R.string.open_call), role = Role.Button, onClick = onOpenCall),
        )
        EndButton(28.dp, onHangUp)
    }
}

/** An agent type's mark, in its ring: the state's colour, an arc that turns while it works, a dot when done. */
@Composable
fun AgentRing(agent: String?, look: RowLook, size: Dp = GjScaled.avatar) {
    val gj = LocalGj.current
    val color = look.color(gj)
    val working = look == RowLook.WORKING && !LocalGjTheme.current.still
    val turn = rememberInfiniteTransition(label = "ring")
    val angle by turn.animateFloat(0f, 360f, infiniteRepeatable(tween(GjTokens.spinMs, easing = LinearEasing)), label = "ring-angle")
    Box(Modifier.size(size), contentAlignment = Alignment.Center) {
        if (look == RowLook.BLOCKED) Box(Modifier.size(size + 8.dp).background(gj.blockedSoft, CircleShape))
        Box(
            Modifier.size(size).rotate(if (working) angle else 0f).drawBehind {
                val stroke = 2.5.dp.toPx()
                val inset = stroke / 2
                val arcSize = Size(this.size.width - stroke, this.size.height - stroke)
                drawCircle(gj.border, radius = this.size.minDimension / 2 - inset, style = Stroke(stroke))
                when (look) {
                    RowLook.IDLE -> Unit
                    RowLook.WORKING -> drawArc(color, -90f, 90f, false, Offset(inset, inset), arcSize, style = Stroke(stroke))
                    else -> drawCircle(color, radius = this.size.minDimension / 2 - inset, style = Stroke(stroke))
                }
            },
        )
        Icon(markOf(agent), null, tint = if (look == RowLook.IDLE) gj.textFaint else if (look == RowLook.WORKING) gj.text else color, modifier = Modifier.size(size * 0.5f))
        if (look == RowLook.DONE) Box(Modifier.align(Alignment.TopEnd).size(10.dp).border(2.dp, gj.surface, CircleShape).background(gj.done, CircleShape))
        // Needs you and stopped share a full ring: their glyph tells them apart without colour (ADR-0020).
        val glyph = when (look) {
            RowLook.BLOCKED -> GjGlyphs.BLOCKED
            RowLook.ERROR -> GjGlyphs.ERROR
            else -> null
        }
        if (glyph != null) {
            Text(
                glyph,
                color = color,
                fontSize = 9.sp,
                fontWeight = FontWeight.Bold,
                lineHeight = 9.sp,
                modifier = Modifier.align(Alignment.BottomEnd).background(gj.surface, CircleShape).padding(horizontal = 2.dp),
            )
        }
    }
}

fun RowLook.color(gj: GjPalette): Color = when (this) {
    RowLook.BLOCKED -> gj.blocked
    RowLook.ERROR -> gj.error
    RowLook.DONE -> gj.done
    RowLook.WORKING -> gj.working
    RowLook.IDLE -> gj.idle
}

/** The mark for a kind of agent: Claude Code and Codex their own, CoS the voice, a shell a prompt, else a robot. */
fun markOf(agent: String?): ImageVector = when (agent) {
    "claude-code", "claude" -> GjIcons.ClaudeCode
    "codex" -> GjIcons.Codex
    "cos" -> GjIcons.AudioLines
    "bash", "sh", "zsh", "fish", "nu" -> GjIcons.Terminal
    else -> GjIcons.Bot
}

/** A 1 dp line along the bottom, as the gallery's `border-bottom`. */
fun Modifier.bottomBorder(color: Color): Modifier = drawBehind {
    val w = 1.dp.toPx()
    drawRect(color, Offset(0f, size.height - w), Size(size.width, w))
}

/** The menu of lines to call (the call button's long press), as the Classic strip has it. */
@Composable
fun LineMenu(open: Boolean, lines: List<Pair<String, String>>, onPick: (String) -> Unit, onDismiss: () -> Unit) {
    DropdownMenu(expanded = open, onDismissRequest = onDismiss) {
        for ((id, title) in lines) DropdownMenuItem(text = { Text(title) }, onClick = { onPick(id) })
    }
}
