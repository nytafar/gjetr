package no.nyta.gjetrlive.widget

import android.content.Context
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.text.Layout
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.TextView
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.datastore.preferences.core.mutablePreferencesOf
import androidx.glance.ExperimentalGlanceApi
import androidx.glance.appwidget.compose
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import kotlinx.coroutines.runBlocking
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Draws the real widget offscreen from the made-up pictures, at each declared step × layout × meter, and saves a PNG
 * per drawing under the test APK's external files (shots/). Nothing is shown on the screen. Each is composed at the
 * step's size (what Glance gives LocalSize) and laid out at the cells' size on a Galaxy S22+ (what the launcher
 * gives the views), as on the home screen. problems.txt lists a view that sticks out of its parent or a text cut
 * short.
 */
@RunWith(AndroidJUnit4::class)
class RenderTest {
    /** Text heights in dp by text size, to check the fit's line height against. */
    private val calib = sortedMapOf<String, java.util.SortedSet<String>>()

    /** The S22+'s widget sizes as measured (One UI, 4 × 6). */
    private val cell = mapOf(
        Cells(2, 1) to (151 to 62), Cells(4, 1) to (331 to 62), Cells(2, 2) to (151 to 157),
        Cells(4, 2) to (331 to 157), Cells(4, 3) to (331 to 252), Cells(4, 4) to (331 to 348),
    )

    private fun themed(base: Context, scale: Float, night: Boolean): Context {
        val c = Configuration(base.resources.configuration)
        c.uiMode = (c.uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or (if (night) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO)
        c.fontScale = scale
        return base.createConfigurationContext(c)
    }

    @OptIn(ExperimentalGlanceApi::class)
    @Test
    fun render() = runBlocking {
        val inst = InstrumentationRegistry.getInstrumentation()
        val base = inst.targetContext
        val out = File(base.getExternalFilesDir(null), "shots").apply { deleteRecursively(); mkdirs() }
        val log = StringBuilder()
        val problems = StringBuilder()
        data class Job(val name: String, val scene: String, val setup: WidgetSetup, val step: Step, val scale: Float = 1f, val night: Boolean = true)
        val jobs = buildList {
            for (s in STEPS) for (l in WidgetLayout.entries) for (m in Meter.entries) {
                add(Job("live-${l.id}-${m.id}", "live", WidgetSetup(layout = l, meter = m), s))
            }
            for (s in STEPS) for (scene in listOf("trouble", "old")) for (m in Meter.entries) {
                add(Job("$scene-auto-${m.id}", scene, WidgetSetup(meter = m), s))
            }
            for (s in STEPS) {
                add(Job("live-auto-bar-tight", "live", WidgetSetup(density = Density.TIGHT), s))
                add(Job("live-auto-bar-all", "live", WidgetSetup(which = Which.ALL), s))
                add(Job("live-auto-pips-sparse", "live", WidgetSetup(meter = Meter.PIPS, detail = Detail.SPARSE), s))
                add(Job("live-auto-bar-font130", "live", WidgetSetup(), s, 1.3f))
                add(Job("trouble-auto-bar-day", "trouble", WidgetSetup(), s, night = false))
            }
        }
        for (j in jobs) {
            val c = j.step.cells
            val name = "${c.cols}x${c.rows}-${j.name}"
            try {
                val ctx = themed(base, j.scale, j.night)
                val state = mutablePreferencesOf().also { writeSetup(it, j.setup) }
                val view = UsageSamples.ALL.getValue(j.scene)
                val rv = UsageWidget(view).compose(ctx, size = DpSize(j.step.widthDp.dp, j.step.heightDp.dp), state = state)
                val f = fit(j.setup, j.step.widthDp, j.step.heightDp, j.scale, view)
                inst.runOnMainSync {
                    val d = ctx.resources.displayMetrics.density
                    val (w, h) = cell.getValue(c)
                    val pw = (w * d).toInt()
                    val ph = (h * d).toInt()
                    val m = (12 * d).toInt()
                    val frame = FrameLayout(ctx)
                    frame.addView(rv.apply(ctx, frame))
                    frame.measure(View.MeasureSpec.makeMeasureSpec(pw, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(ph, View.MeasureSpec.EXACTLY))
                    frame.layout(0, 0, pw, ph)
                    check(frame, frame, name, problems)
                    val bmp = Bitmap.createBitmap(pw + 2 * m, ph + 2 * m, Bitmap.Config.ARGB_8888)
                    Canvas(bmp).apply {
                        drawColor(0xFF2B3448.toInt())
                        translate(m.toFloat(), m.toFloat())
                        frame.draw(this)
                    }
                    File(out, "$name.png").outputStream().use { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) }
                }
                log.appendLine("ok   $name  ${f.layout.id} ${f.density.id} detail ${f.detail} ${f.accounts.size} of ${f.of}${if (f.fits) "" else " DOES NOT FIT"}")
            } catch (e: Throwable) {
                log.appendLine("FAIL $name: ${e::class.simpleName}: ${e.message?.take(300)} ${e.cause?.let { c2 -> "<- ${c2::class.simpleName}: ${c2.message?.take(200)}" } ?: ""}")
            }
        }
        File(out, "log.txt").writeText(log.toString())
        File(out, "problems.txt").writeText(problems.toString())
        File(out, "calib.txt").writeText(calib.entries.joinToString("\n") { "${it.key}: ${it.value.joinToString(" ")}" })
    }

    /** What the launcher is sent for every step at once (segments, every account), against the binder's 1 MB. */
    @OptIn(ExperimentalGlanceApi::class)
    @Test
    fun payload() = runBlocking {
        val ctx = InstrumentationRegistry.getInstrumentation().targetContext
        val out = File(ctx.getExternalFilesDir(null), "payload").apply { mkdirs() }
        val state = mutablePreferencesOf().also { writeSetup(it, WidgetSetup(meter = Meter.PIPS, which = Which.ALL)) }
        val rv = UsageWidget(UsageSamples.TROUBLE).compose(ctx, state = state)
        val p = android.os.Parcel.obtain()
        try {
            rv.writeToParcel(p, 0)
            File(out, "payload.txt").writeText("every step, segments, all accounts: ${p.dataSize()} bytes\n")
        } finally {
            p.recycle()
        }
    }

    /** A view outside its parent (clipped), or a text cut short. */
    private fun check(root: View, v: View, name: String, problems: StringBuilder) {
        if (v.visibility != View.VISIBLE) return
        val p = v.parent as? ViewGroup
        if (p != null && v !== root && v.width > 0 && v.height > 0) {
            if (v.bottom > p.height - p.paddingBottom + 1 || v.right > p.width - p.paddingRight + 1) {
                problems.appendLine("$name: ${v.javaClass.simpleName} ${(v as? TextView)?.text ?: ""} sticks out (${v.right}x${v.bottom} in ${p.width}x${p.height})")
            }
        }
        if (v is TextView && v.height > 0) {
            val dp = v.resources.displayMetrics.density
            val sp = v.textSize / v.resources.displayMetrics.scaledDensity
            calib.getOrPut("%.1fsp".format(sp)) { sortedSetOf() }.add("%.1f".format(v.height / dp))
            val l: Layout? = v.layout
            if (l != null && l.lineCount > 0 && l.getEllipsisCount(l.lineCount - 1) > 0) problems.appendLine("$name: text cut: ${v.text}")
            if (v.width in 1 until (v.paint.measureText(v.text.toString()) - 1).toInt() && l?.getEllipsisCount(0) == 0) problems.appendLine("$name: text clipped: ${v.text}")
        }
        if (v is ViewGroup) for (i in 0 until v.childCount) check(root, v.getChildAt(i), name, problems)
    }
}
