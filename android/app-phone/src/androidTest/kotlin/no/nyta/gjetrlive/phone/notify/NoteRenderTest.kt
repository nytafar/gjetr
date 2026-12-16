package no.nyta.gjetrlive.phone.notify

import android.content.Context
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import android.widget.FrameLayout
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import no.nyta.gjetrlive.core.LinkState
import no.nyta.gjetrlive.core.UsageView
import no.nyta.gjetrlive.phone.UsageNoteMode
import no.nyta.gjetrlive.widget.UsageSamples
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Draws the permanent notification's own views offscreen (the folded row and the opened body, as
 * ConnectionService posts them) from the widget's made-up pictures, and saves a PNG of each under the app's
 * external files (note/). Nothing is shown on the screen and no notification is posted. A layout the system
 * cannot inflate fails here, not in the foreground service. Run it on a debug build under its own id
 * (-Pgjetr.debugSuffix=.render), so a release build on the device is left alone.
 */
@RunWith(AndroidJUnit4::class)
class NoteRenderTest {
    private fun themed(base: Context, night: Boolean, scale: Float): Context {
        val c = Configuration(base.resources.configuration)
        c.uiMode = (c.uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or (if (night) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO)
        c.fontScale = scale
        return base.createConfigurationContext(c)
    }

    private fun status(usage: UsageView, link: LinkState, choice: UsageNoteMode = UsageNoteMode.ALWAYS) =
        StatusModel.of(StatusInput(link, "desktop", null, true, false, true, null, now = 1_000, lastUp = 500, usage = usage, usageChoice = choice)) { "14:20" }

    @Test
    fun render() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val base = inst.targetContext
        val out = File(base.getExternalFilesDir(null), "note").apply { deleteRecursively(); mkdirs() }
        val log = StringBuilder()
        var failed = 0
        data class Job(val name: String, val view: StatusView, val night: Boolean = true, val scale: Float = 1f)
        val jobs = buildList {
            for ((scene, usage) in UsageSamples.ALL) add(Job(scene, status(usage, if (scene == "old") LinkState.DOWN else LinkState.UP)))
            add(Job("live-day", status(UsageSamples.LIVE, LinkState.UP), night = false))
            add(Job("live-font130", status(UsageSamples.LIVE, LinkState.UP), scale = 1.3f))
            add(Job("none", status(UsageView.EMPTY, LinkState.UP)))
            add(Job("off", status(UsageSamples.LIVE, LinkState.UP, UsageNoteMode.OFF)))
        }
        for (j in jobs) for (folded in listOf(true, false)) {
            val name = "${j.name}-${if (folded) "folded" else "opened"}"
            try {
                val ctx = themed(base, j.night, j.scale)
                val rv = NoteUsageViews.status(ctx, folded, j.view, call = null)
                inst.runOnMainSync {
                    val d = ctx.resources.displayMetrics.density
                    // The room a decorated custom view gets in the shade of a 384 dp wide phone; folded, 48 dp high at most.
                    val pw = (300 * d).toInt()
                    val frame = FrameLayout(ctx)
                    frame.addView(rv.apply(ctx, frame))
                    val high = if (folded) View.MeasureSpec.makeMeasureSpec((48 * d).toInt(), View.MeasureSpec.AT_MOST) else View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED)
                    frame.measure(View.MeasureSpec.makeMeasureSpec(pw, View.MeasureSpec.EXACTLY), high)
                    val ph = frame.measuredHeight.coerceAtLeast(1)
                    frame.layout(0, 0, pw, ph)
                    val m = (12 * d).toInt()
                    val bmp = Bitmap.createBitmap(pw + 2 * m, ph + 2 * m, Bitmap.Config.ARGB_8888)
                    Canvas(bmp).apply {
                        drawColor(if (j.night) 0xFF1F2024.toInt() else 0xFFF4F4F6.toInt())
                        translate(m.toFloat(), m.toFloat())
                        frame.draw(this)
                    }
                    File(out, "$name.png").outputStream().use { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) }
                    log.appendLine("ok   $name  ${(pw / d).toInt()} x ${(ph / d).toInt()} dp")
                }
            } catch (e: Throwable) {
                failed++
                log.appendLine("FAIL $name: ${e::class.simpleName}: ${e.message?.take(300)}")
            }
        }
        File(out, "log.txt").writeText(log.toString())
        assertEquals(log.toString(), 0, failed)
    }
}
