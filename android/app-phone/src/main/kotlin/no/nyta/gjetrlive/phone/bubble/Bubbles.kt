// Android's notification bubbles, as a trial: the agents list in one bubble, and each agent picked from it in
// one of its own, the last [Bubbles.MAX_AGENTS]. A bubble lives as long as its notification, so these have their own (id [ID], a channel of
// their own) and are never cancelled because an agent was answered or looked at, as the alerts' are.
//
// Android 11 and later: a bubble needs a conversation there (MessagingStyle and a long-lived shortcut).
package no.nyta.gjetrlive.phone.bubble

import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log
import androidx.annotation.ChecksSdkIntAtLeast
import androidx.annotation.RequiresApi
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.content.LocusIdCompat
import androidx.core.content.edit
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import androidx.core.net.toUri
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.core.AlertSummary
import no.nyta.gjetrlive.core.Subs3
import no.nyta.gjetrlive.core.TermAttention
import no.nyta.gjetrlive.core.TermInfo3
import no.nyta.gjetrlive.phone.AgentNotifications
import no.nyta.gjetrlive.phone.MainActivity
import no.nyta.gjetrlive.phone.R
import no.nyta.gjetrlive.phone.graph
import java.util.concurrent.ConcurrentHashMap

/** What a bubble's notification says; equal ones are not posted twice. */
internal data class BubbleNote(val tag: String, val title: String, val text: String, val face: BubbleFace, val addr: String? = null)

class Bubbles(private val context: Context) {
    companion object {
        const val TAG = "GjetrBubble"
        const val CHANNEL = "gjetr_bubbles"
        const val LIST = "list"
        private const val ID = 11
        private const val PREFS = "bubbles"
        private const val AGENTS = "agents"
        /** Android shows five bubbles at most; one is the list. */
        const val MAX_AGENTS = 4
        private const val CATEGORY = "no.nyta.gjetrlive.AGENT"

        @ChecksSdkIntAtLeast(api = Build.VERSION_CODES.R)
        fun supported() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
    }

    private val prefs by lazy { context.getSharedPreferences(PREFS, Context.MODE_PRIVATE) }

    /** The list's bubble was swiped away; it is back when the app is opened ([restore]). */
    private val listGone = MutableStateFlow(false)

    /** The agents with a bubble, the last opened first. */
    private val agents by lazy { MutableStateFlow(prefs.getString(AGENTS, null)?.split('\n')?.filter { it.isNotEmpty() }.orEmpty()) }

    /** What each bubble last said, to post it again when it is asked for. */
    private val last = ConcurrentHashMap<String, BubbleNote>()

    /** The bubbles to unfold when they are next posted. */
    private val asked: MutableSet<String> = ConcurrentHashMap.newKeySet()

    fun dismiss(tag: String) {
        Log.i(TAG, "$tag: dismissed")
        if (tag == LIST) listGone.value = true else agents.value.firstOrNull { tagOf(it) == tag }?.let { gone -> keep(agents.value - gone) }
    }

    /** The app was opened: the list may come again. */
    fun restore() {
        listGone.value = false
    }

    /** Unfolds [addr]'s bubble, a new one if it has none. False when Android shows no bubbles for the app. */
    fun open(addr: String): Boolean {
        if (!allowed()) return false
        val next = (listOf(addr) + (agents.value - addr))
        next.drop(MAX_AGENTS).forEach { cancel(tagOf(it)) }
        unfold(tagOf(addr)) { keep(next.take(MAX_AGENTS)) }
        return true
    }

    /** Unfolds the list's bubble. False when Android shows no bubbles for the app. */
    fun openList(): Boolean {
        if (!allowed()) return false
        unfold(LIST) { listGone.value = false }
        return true
    }

    @SuppressLint("NewApi") // allowed() is false before Android 11.
    private fun unfold(tag: String, show: () -> Unit) {
        asked += tag
        show()
        last[tag]?.let(::post)
    }

    private fun keep(list: List<String>) {
        agents.value = list
        prefs.edit { putString(AGENTS, list.joinToString("\n")) }
    }

    private fun allowed(): Boolean {
        if (!supported() || !AgentNotifications.allowed(context)) return false
        val nm = context.getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) return nm.areBubblesEnabled() && nm.bubblePreference != NotificationManager.BUBBLE_PREFERENCE_NONE
        @Suppress("DEPRECATION")
        return nm.areBubblesAllowed()
    }

    /** Keeps the bubbles in step with the host; suspends while the client lives, and takes them away after. */
    suspend fun run(subs: Subs3, summary: StateFlow<AlertSummary?>) {
        if (!supported()) return
        ensureChannel()
        try {
            coroutineScope {
                launch { follow(summary.filterNotNull().combine(listGone) { s, gone -> listNote(s).takeUnless { gone } }) }
                val following = HashMap<String, Job>()
                agents.collect { now ->
                    for (gone in following.keys - now.toSet()) following.remove(gone)?.cancel()
                    for (a in now) following.getOrPut(a) { launch { follow(info(subs, a).map { t -> agentNote(t).takeIf { t.live } }) } }
                }
            }
        } finally {
            cancel(LIST)
            agents.value.forEach { cancel(tagOf(it)) }
        }
    }

    @RequiresApi(Build.VERSION_CODES.R)
    private suspend fun follow(notes: Flow<BubbleNote?>) = notes.distinctUntilChanged().collect { it?.let(::post) }

    private fun info(subs: Subs3, addr: String): Flow<TermInfo3> = callbackFlow {
        val release = subs.watchTerm(addr) { if (it.addr == addr) trySend(it) }
        awaitClose { release() }
    }

    private fun tagOf(addr: String) = "agent:$addr"

    private fun listNote(s: AlertSummary) = BubbleNote(
        LIST, context.getString(R.string.bubble_agents),
        context.getString(R.string.bubble_agents_text, s.needs, s.done, s.working),
        BubbleFace.List(s.needs, s.done > 0),
    )

    private fun agentNote(t: TermInfo3) = BubbleNote(
        tagOf(t.addr), t.name,
        context.getString(
            when (t.attention) {
                TermAttention.BLOCKED -> R.string.bubble_agent_blocked
                TermAttention.DONE -> R.string.bubble_agent_done
                TermAttention.WORKING -> R.string.bubble_agent_working
                TermAttention.IDLE -> R.string.bubble_agent_idle
            },
        ),
        BubbleFace.Agent(t.agent, t.attention), t.addr,
    )

    @RequiresApi(Build.VERSION_CODES.R)
    private fun ensureChannel() {
        // High, or Android shows no bubble; without a sound, as the alerts have their own.
        val channel = NotificationChannel(CHANNEL, context.getString(R.string.channel_bubbles), NotificationManager.IMPORTANCE_HIGH).apply {
            description = context.getString(R.string.channel_bubbles_about)
            setSound(null, null)
            enableVibration(false)
            setAllowBubbles(true)
        }
        context.getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
    }

    private fun cancel(tag: String) {
        last -= tag
        NotificationManagerCompat.from(context).cancel(tag, ID)
    }

    @RequiresApi(Build.VERSION_CODES.R)
    private fun post(note: BubbleNote) {
        if (!AgentNotifications.allowed(context)) return
        last[note.tag] = note
        val unfold = asked.remove(note.tag)
        val icon = IconCompat.createWithAdaptiveBitmap(BubbleIcon.bitmap(context, note.face))
        val person = Person.Builder().setName(note.title).setKey(note.tag).setIcon(icon).setImportant(true).build()
        val open = note.addr?.let { MainActivity.openTerm(context, it, null) } ?: Intent(context, MainActivity::class.java).setAction(Intent.ACTION_MAIN)
        ShortcutManagerCompat.pushDynamicShortcut(
            context,
            ShortcutInfoCompat.Builder(context, note.tag)
                .setShortLabel(note.title.ifBlank { note.tag })
                .setIcon(icon)
                .setPerson(person)
                .setLongLived(true)
                .setLocusId(LocusIdCompat(note.tag))
                .setCategories(setOf(CATEGORY))
                .setIntent(open)
                .build(),
        )
        val inside = Intent(context, BubbleActivity::class.java).setAction(Intent.ACTION_VIEW)
            .setData("gjetr-bubble:${note.tag}".toUri()).putExtra(BubbleActivity.ADDR, note.addr)
        // The system fills in how the bubble is opened, so its intent is mutable; it names the activity.
        val mutable = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
        val bubble = NotificationCompat.BubbleMetadata.Builder(
            PendingIntent.getActivity(context, note.tag.hashCode(), inside, mutable or PendingIntent.FLAG_UPDATE_CURRENT), icon,
        ).setDesiredHeight(BubbleActivity.HEIGHT_DP).setSuppressNotification(true).setAutoExpandBubble(unfold).build()
        val me = Person.Builder().setName(context.getString(R.string.app_name)).build()
        val n = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.gjetr_ic_note)
            .setContentTitle(note.title)
            .setContentText(note.text)
            .setStyle(NotificationCompat.MessagingStyle(me).addMessage(note.text, System.currentTimeMillis(), person))
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setShortcutId(note.tag)
            .setLocusId(LocusIdCompat(note.tag))
            .setBubbleMetadata(bubble)
            .setOnlyAlertOnce(true)
            .setContentIntent(
                PendingIntent.getActivity(context, "open:${note.tag}".hashCode(), open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT),
            )
            .setDeleteIntent(
                PendingIntent.getBroadcast(
                    context, "gone:${note.tag}".hashCode(),
                    Intent(context, BubbleDismissReceiver::class.java).putExtra(BubbleDismissReceiver.TAG, note.tag),
                    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                ),
            )
            .build()
        try {
            NotificationManagerCompat.from(context).notify(note.tag, ID, n)
        } catch (_: SecurityException) {
            return
        }
        logState(note, unfold)
    }

    /** What Android allows, in logcat: the trial's first question is whether the phone lets the app bubble at all. */
    @RequiresApi(Build.VERSION_CODES.R)
    private fun logState(note: BubbleNote, unfold: Boolean) {
        val nm = context.getSystemService(NotificationManager::class.java)
        val allowed = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) "preference ${nm.bubblePreference}, enabled ${nm.areBubblesEnabled()}" else "Android 11"
        Log.i(TAG, "${note.tag}: posted «${note.text}»${if (unfold) ", to unfold" else ""} ($allowed)")
    }
}

/** A bubble (or its notification) swiped away. */
class BubbleDismissReceiver : BroadcastReceiver() {
    companion object {
        const val TAG = "tag"
    }

    override fun onReceive(context: Context, intent: Intent) {
        intent.getStringExtra(TAG)?.let(context.graph.bubbles::dismiss)
    }
}
