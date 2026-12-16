// Usage drawn into the permanent notification's own views (design 10): a cell per account in the folded row, a
// line per account opened. RemoteViews only, and nothing newer than Android 11: a bar's colour is one of four
// ProgressBars, each with its own drawable, shown by level.
package no.nyta.gjetrlive.phone.notify

import android.app.PendingIntent
import android.content.Context
import android.view.View
import android.widget.RemoteViews
import no.nyta.gjetrlive.core.AccountView
import no.nyta.gjetrlive.core.UsageLevel
import no.nyta.gjetrlive.core.WindowView
import no.nyta.gjetrlive.phone.R

object NoteUsageViews {
    private class Bars(val ok: Int, val warn: Int, val error: Int, val faint: Int)

    private val FOLDED_BARS = Bars(R.id.bar_ok, R.id.bar_warn, R.id.bar_error, R.id.bar_faint)
    private val LINE_BARS = listOf(Bars(R.id.bar1_ok, R.id.bar1_warn, R.id.bar1_error, R.id.bar1_faint), Bars(R.id.bar2_ok, R.id.bar2_warn, R.id.bar2_error, R.id.bar2_faint))
    private val LINE_CODES = listOf(R.id.code1, R.id.code2)
    private val LINE_NUMS = listOf(R.id.num1, R.id.num2)
    private val LINE_GROUPS = listOf(R.id.bars1, R.id.bars2)

    /**
     * The permanent notification's own views under the system's head: the folded row, or the opened body.
     * [call]: the round Call CoS button's tap, or null for no button. ConnectionService posts these; the render
     * test on a device (androidTest NoteRenderTest) draws the same.
     */
    fun status(context: Context, folded: Boolean, v: StatusView, call: PendingIntent?): RemoteViews =
        RemoteViews(context.packageName, if (folded) R.layout.note_status else R.layout.note_status_big).apply {
            setTextViewText(R.id.title, v.title)
            if (!folded) {
                setTextViewText(R.id.text, v.text)
                setViewVisibility(R.id.text, if (v.text.isEmpty()) View.GONE else View.VISIBLE)
            }
            // Usage (design 10): folded it takes the row and the counts are in the head; opened it goes under them.
            v.usage?.let { u ->
                fill(context, this, folded, u)
                if (folded) setViewVisibility(R.id.title, View.GONE)
            }
            if (call != null) setOnClickPendingIntent(R.id.call, call)
            setViewVisibility(R.id.call, if (call != null) View.VISIBLE else View.GONE)
        }

    /** Fills [into] (the folded row's or the opened body's usage container) from [u]. */
    fun fill(context: Context, into: RemoteViews, folded: Boolean, u: NoteUsage) {
        into.removeAllViews(R.id.usage)
        val accounts = if (folded) u.folded else u.opened
        for (a in accounts) into.addView(R.id.usage, if (folded) cell(context, a, u.old) else line(context, a, u.old))
        into.setViewVisibility(R.id.usage, View.VISIBLE)
    }

    private fun cell(context: Context, a: AccountView, old: Boolean) = RemoteViews(context.packageName, R.layout.note_usage_cell).apply {
        who(context, this, a, old)
        val w = a.tight
        setTextViewText(R.id.code, w?.code ?: "")
        number(context, this, R.id.num, w, old)
        bar(this, FOLDED_BARS, w, old)
    }

    private fun line(context: Context, a: AccountView, old: Boolean) = RemoteViews(context.packageName, R.layout.note_usage_line).apply {
        who(context, this, a, old)
        val main = a.windows.filter { !it.scoped }.take(2)
        for (i in 0..1) {
            val w = main.getOrNull(i)
            if (w == null) {
                setViewVisibility(LINE_CODES[i], View.INVISIBLE)
                setViewVisibility(LINE_GROUPS[i], View.INVISIBLE)
                setViewVisibility(LINE_NUMS[i], View.INVISIBLE)
                continue
            }
            setTextViewText(LINE_CODES[i], w.code)
            number(context, this, LINE_NUMS[i], w, old)
            bar(this, LINE_BARS[i], w, old)
        }
    }

    private fun who(context: Context, rv: RemoteViews, a: AccountView, old: Boolean) {
        rv.setImageViewResource(R.id.mark, if (a.provider == "codex") R.drawable.note_mark_codex else R.drawable.note_mark_claude)
        rv.setTextViewText(R.id.label, a.label)
        if (old) {
            rv.setInt(R.id.mark, "setColorFilter", context.getColor(R.color.note_faint))
            rv.setTextColor(R.id.label, context.getColor(R.color.note_faint))
        }
    }

    /** The figure, coloured only from 75 %; "–" when unknown or reset since; faint when old. */
    private fun number(context: Context, rv: RemoteViews, id: Int, w: WindowView?, old: Boolean) {
        rv.setTextViewText(id, w?.percent?.toString() ?: "–")
        val color = when {
            old || w?.percent == null -> R.color.note_faint
            w.level == UsageLevel.WARN -> R.color.note_warn
            w.level >= UsageLevel.CRITICAL -> R.color.note_error
            else -> null
        }
        if (color != null) rv.setTextColor(id, context.getColor(color))
    }

    private fun bar(rv: RemoteViews, bars: Bars, w: WindowView?, old: Boolean) {
        val id = when {
            old || w == null -> bars.faint
            w.level == UsageLevel.WARN -> bars.warn
            w.level >= UsageLevel.CRITICAL -> bars.error
            else -> bars.ok
        }
        rv.setViewVisibility(id, View.VISIBLE)
        rv.setProgressBar(id, 100, w?.percent ?: 0, false)
        rv.setInt(id, "setSecondaryProgress", w?.pace?.let { (it.at * 100).toInt().coerceIn(1, 100) } ?: 0)
    }
}
