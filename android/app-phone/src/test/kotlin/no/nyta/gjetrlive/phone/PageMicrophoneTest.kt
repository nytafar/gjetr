package no.nyta.gjetrlive.phone

import android.webkit.PermissionRequest
import no.nyta.gjetrlive.phone.hybrid.HybridPages
import no.nyta.gjetrlive.phone.hybrid.PageMicrophone
import org.junit.Assert.assertArrayEquals
import org.junit.Test

class PageMicrophoneTest {
    private val own = "https://${HybridPages.HOST}/"

    @Test
    fun `the app's own pages get the microphone and nothing else`() {
        assertArrayEquals(
            arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE),
            PageMicrophone.allowed(own, arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE, PermissionRequest.RESOURCE_VIDEO_CAPTURE)),
        )
    }

    @Test
    fun `another origin gets nothing`() {
        assertArrayEquals(emptyArray<String>(), PageMicrophone.allowed("https://example.com/", arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)))
    }
}
