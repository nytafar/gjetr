package no.nyta.gjetrlive.wear

import com.google.android.gms.wearable.DataEvent
import com.google.android.gms.wearable.DataEventBuffer
import com.google.android.gms.wearable.DataMapItem
import com.google.android.gms.wearable.WearableListenerService

/** Receives the pairing the phone app pushes over the Wearable Data Layer. */
class PairingListener : WearableListenerService() {
    override fun onDataChanged(events: DataEventBuffer) {
        for (event in events) {
            if (event.type != DataEvent.TYPE_CHANGED || event.dataItem.uri.path != WearGraph.PAIRING_PATH) continue
            DataMapItem.fromDataItem(event.dataItem).dataMap.getString(WearGraph.KEY_ENDPOINT)?.let(graph::accept)
        }
    }
}
