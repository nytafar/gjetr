// The app's one UsageShelf (design 10, 1.7), outside PhoneGraph: a widget or a worker in a process started for it
// alone reads usage without building the graph, a CallClient or a link. The link (PhoneGraph's CallClient) is
// the only writer.
package no.nyta.gjetrlive.phone

import android.content.Context
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import no.nyta.gjetrlive.core.SystemClock
import no.nyta.gjetrlive.core.UsageShelf

private object Shelf {
    @Volatile private var instance: UsageShelf? = null

    fun get(context: Context): UsageShelf = instance ?: synchronized(this) {
        instance ?: UsageShelf(
            dir = File(context.applicationContext.filesDir, "usage"),
            clock = SystemClock,
            scope = CoroutineScope(SupervisorJob() + Dispatchers.Default),
        ).also { instance = it }
    }
}

/** The process's usage shelf: its `view` for what is drawn now, `current()` for a cold start. */
fun usageShelf(context: Context): UsageShelf = Shelf.get(context)
