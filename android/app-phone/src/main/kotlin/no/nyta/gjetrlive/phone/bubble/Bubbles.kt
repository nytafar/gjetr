// Android's notification bubbles, as a trial: the agents list in one bubble and the agent last opened in the
// app in another. A bubble lives as long as its notification, so these have their own (id [ID], a channel of
// their own) and are never cancelled because an agent was answered or looked at, as the alerts' are.
//
// Android 11 and later: a bubble needs a conversation there (MessagingStyle and a long-lived shortcut).
package no.nyta.gjetrlive.phone.bubble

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
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.launch
import no.nyta.gjetrlive.core.AlertSummary
import no.nyta.gjetrlive.core.CallClient
import no.nyta.gjetrlive.core.Subs3
import no.nyta.gjetrlive.core.TermAttention
import no.nyta.gjetrlive.core.TermInfo3
import no.nyta.gjetrlive.phone.AgentNotifications
import no.nyta.gjetrlive.phone.MainActivity
import no.nyta.gjetrlive.phone.R
import no.nyta.gjetrlive.phone.graph

/** What a bubble's notification says; equal ones are not posted twice. */
internal data class BubbleNote(val tag: String, val title: String, val text: String, val face: BubbleFace, val addr: String? = null)

class Bubbles(private val context: Context) {
    companion object {
        const val TAG = "GjetrBubble"
        const val CHANNEL = "gjetr_bubbles"
        const val LIST = "list"
        private const val ID = 11
        private const val PREFS = "bubbles"
        private const val AGENT = "agent"
        private const val CATEGORY = "no.nyta.gjetrlive.AGENT"

        @ChecksSdkIntAtLeast(api = Build.VERSION_CODES.R)
        fun supported() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
    }

    private val prefs by lazy { context.getSharedPreferences(PREFS, Context.MODE_PRIVATE) }

    /** The bubbles swiped away, by tag; they are back when the app is opened ([restore]). */
    private val dismissed = MutableStateFlow(emptySet<String>())

    fun dismiss(tag: String) {
        Log.i(TAG, "$tag: dismissed")
        dismissed.value += tag
    }

    /** The app was opened: what was swiped away may come again. */
    fun restore() {
        dismissed.value = emptySet()
    }

    /** Keeps the bubbles in step with the host; suspends while [client] lives, and takes them away after. */
    @OptIn(ExperimentalCoroutinesApi::class)
    suspend fun run(client: CallClient, subs: Subs3, summary: StateFlow<AlertSummary?>) {
        if (!supported()) return
        ensureChannel()
        val agent = MutableStateFlow(prefs.getString(AGENT, null))
        try {
            coroutineScope {
                launch {
                    client.looking.filterNotNull().collect { addr ->
                        if (agent.value == addr) return@collect
                        agent.value?.let { cancel(tagOf(it)) }
                        agent.value = addr
                        prefs.edit { putString(AGENT, addr) }
                    }
                }
                launch { follow(summary.filterNotNull().combine(dismissed) { s, gone -> listNote(s).takeUnless { LIST in gone } }) }
                launch {
                    follow(
                        agent.flatMapLatest { a -> if (a == null) emptyFlow() else info(subs, a) }
                            .combine(dismissed) { t, gone -> agentNote(t).takeIf { t.isAgent && t.live && it.tag !in gone } },
                    )
                }
            }
        } finally {
            cancel(LIST)
            agent.value?.let { cancel(tagOf(it)) }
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

    private fun cancel(tag: String) = NotificationManagerCompat.from(context).cancel(tag, ID)

    @RequiresApi(Build.VERSION_CODES.R)
    private fun post(note: BubbleNote) {
        if (!AgentNotifications.allowed(context)) return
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
        ).setDesiredHeight(BubbleActivity.HEIGHT_DP).setSuppressNotification(true).build()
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
        logState(note)
    }

    /** What Android allows, in logcat: the trial's first question is whether the phone lets the app bubble at all. */
    @RequiresApi(Build.VERSION_CODES.R)
    private fun logState(note: BubbleNote) {
        val nm = context.getSystemService(NotificationManager::class.java)
        val allowed = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) "preference ${nm.bubblePreference}, enabled ${nm.areBubblesEnabled()}" else "Android 11"
        Log.i(TAG, "${note.tag}: posted «${note.text}» ($allowed)")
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
