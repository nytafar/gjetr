// A bubble's icon: drawn to the edge of an adaptive bitmap, with what it says inside the part every mask keeps.
// The list shows how many agents wait on an answer; an agent shows its mark, in the colour of its state.
package no.nyta.gjetrlive.phone.bubble

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Typeface
import androidx.compose.ui.graphics.toArgb
import androidx.core.graphics.PathParser
import androidx.core.graphics.createBitmap
import no.nyta.gjetrlive.core.TermAttention
import no.nyta.gjetrlive.phone.theme.GjPaths
import no.nyta.gjetrlive.phone.theme.ThemeResolver

/** What a bubble's icon shows. */
internal sealed interface BubbleFace {
    data class List(val needs: Int, val done: Boolean) : BubbleFace
    data class Agent(val agent: String?, val attention: TermAttention) : BubbleFace
}

internal object BubbleIcon {
    private const val SIZE_DP = 108

    fun bitmap(context: Context, face: BubbleFace): Bitmap {
        val p = ThemeResolver.forSystem(context)
        val s = SIZE_DP * context.resources.displayMetrics.density
        val bmp = createBitmap(s.toInt(), s.toInt())
        val c = Canvas(bmp)
        val calls = (face is BubbleFace.List && face.needs > 0) || (face is BubbleFace.Agent && face.attention == TermAttention.BLOCKED)
        c.drawColor((if (calls) p.blocked else p.surfaceHigh).toArgb())
        val ink = when {
            calls -> p.onSignal
            face is BubbleFace.List -> if (face.done) p.done else p.text
            else -> when ((face as BubbleFace.Agent).attention) {
                TermAttention.DONE -> p.done
                TermAttention.WORKING -> p.working
                else -> p.text
            }
        }.toArgb()
        if (face is BubbleFace.List && face.needs > 0) number(c, s, face.needs, ink) else mark(c, s, face, ink)
        return bmp
    }

    private fun number(c: Canvas, s: Float, n: Int, ink: Int) {
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = ink
            textSize = s * 0.36f
            typeface = Typeface.DEFAULT_BOLD
            textAlign = Paint.Align.CENTER
        }
        c.drawText(if (n > 9) "9+" else n.toString(), s / 2, s / 2 - (paint.ascent() + paint.descent()) / 2, paint)
    }

    private fun mark(c: Canvas, s: Float, face: BubbleFace, ink: Int) {
        val (paths, box, filled) = if (face !is BubbleFace.Agent) Triple(GjPaths.List, 24f, false) else when (face.agent) {
            "claude-code", "claude" -> Triple(GjPaths.ClaudeCode, 100f, true)
            "codex" -> Triple(GjPaths.Codex, 100f, true)
            else -> Triple(GjPaths.Bot, 24f, false)
        }
        val inner = s * 0.36f
        val place = Matrix().apply {
            setScale(inner / box, inner / box)
            postTranslate((s - inner) / 2, (s - inner) / 2)
        }
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = ink
            style = if (filled) Paint.Style.FILL else Paint.Style.STROKE
            strokeWidth = inner / 12f
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
        }
        for (d in paths) {
            val path = runCatching { PathParser.createPathFromPathData(d) }.getOrNull() ?: continue
            path.transform(place)
            c.drawPath(path, paint)
        }
    }
}
