package no.nyta.gjetrlive.phone.hybrid

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * Whether the session page shown has an overlay open over the session (the image viewer, ADR-0018). While
 * it has, Back closes it and the frame's swipes leave the page alone, so a swipe goes to the next image
 * instead of opening a panel. One session page is shown at a time.
 */
object PageOverlay {
    var open by mutableStateOf(false)
}
