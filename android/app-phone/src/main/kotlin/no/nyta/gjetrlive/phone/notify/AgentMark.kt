// A notification's large icon (design 07 §3c): the agent's mark in its ring, as in the list. Drawn with
// android.graphics from the generated path data (GjPaths), since a notification takes a bitmap.
package no.nyta.gjetrlive.phone.notify

import android.content.Context
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import androidx.compose.ui.graphics.toArgb
import androidx.core.graphics.PathParser
import androidx.core.graphics.createBitmap
import no.nyta.gjetrlive.phone.theme.GjPaths
import no.nyta.gjetrlive.phone.theme.GjTokens

object AgentMark {
    private const val SIZE_DP = 48

    fun bitmap(context: Context, agent: String?, state: NoteState): Bitmap {
        val night = (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        val p = if (night) GjTokens.Night else GjTokens.Day
        val (ring, soft) = when (state) {
            NoteState.BLOCKED -> p.blocked to p.blockedSoft
            NoteState.ERROR -> p.error to p.errorSoft
            NoteState.DONE -> p.done to p.doneSoft
        }
        val px = (SIZE_DP * context.resources.displayMetrics.density).toInt().coerceAtLeast(48)
        val bmp = createBitmap(px, px)
        val c = Canvas(bmp)
        val s = px.toFloat()
        val stroke = s * 0.06f
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        paint.style = Paint.Style.FILL
        paint.color = soft.toArgb()
        c.drawCircle(s / 2, s / 2, s / 2 - stroke, paint)
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = stroke
        paint.color = ring.toArgb()
        c.drawCircle(s / 2, s / 2, s / 2 - stroke / 2, paint)
        val (paths, box, filled) = when (agent) {
            "claude-code", "claude" -> Triple(GjPaths.ClaudeCode, 100f, true)
            "codex" -> Triple(GjPaths.Codex, 100f, true)
            else -> Triple(GjPaths.Bot, 24f, false)
        }
        val inner = s * 0.48f
        val m = Matrix().apply {
            setScale(inner / box, inner / box)
            postTranslate((s - inner) / 2, (s - inner) / 2)
        }
        paint.color = ring.toArgb()
        if (filled) {
            paint.style = Paint.Style.FILL
        } else {
            paint.style = Paint.Style.STROKE
            paint.strokeWidth = inner / 24f * 2f
            paint.strokeCap = Paint.Cap.ROUND
            paint.strokeJoin = Paint.Join.ROUND
        }
        for (d in paths) {
            val path: Path = runCatching { PathParser.createPathFromPathData(d) }.getOrNull() ?: continue
            path.transform(m)
            c.drawPath(path, paint)
        }
        return bmp
    }
}
