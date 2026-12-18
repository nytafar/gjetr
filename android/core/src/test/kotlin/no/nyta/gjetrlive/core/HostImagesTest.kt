package no.nyta.gjetrlive.core

import java.util.Base64
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.yield
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test

/** ADR-0018: the `/gjetr-image/` URLs the session page asks for, and the bytes kept for them. */
class HostImagesTest {
    @Test
    fun `a path names a session, a record and an index`() {
        assertEquals(ImageRef("k1", "u-9", 2), ImageRef.parse("/gjetr-image/k1/u-9/2"))
        // Encoded parts are decoded, a slash inside one does not split it, and a plus stays a plus.
        assertEquals(
            ImageRef("hc:mac/t1 x", "a+b", 0),
            ImageRef.parse("/gjetr-image/hc%3Amac%2Ft1%20x/a+b/0"),
        )
        assertEquals(ImageRef("k", "æ", 10), ImageRef.parse("/gjetr-image/k/%C3%A6/10"))
    }

    @Test
    fun `anything else is no image`() {
        listOf(
            null, "", "/assets/ui/index.html", "/gjetr-image/", "/gjetr-image/k/r", "/gjetr-image/k/r/1/x",
            "/gjetr-image//r/1", "/gjetr-image/k//1", "/gjetr-image/k/r/", "/gjetr-image/k/r/-1", "/gjetr-image/k/r/1e3",
            "/gjetr-image/k/r/9999999", "/gjetr-image/k%2/r/1", "/gjetr-image/k%zz/r/1", "/gjetr-image/${"k".repeat(201)}/r/1",
        ).forEach { assertNull(it, ImageRef.parse(it)) }
    }

    @Test
    fun `only raster types in base64 are served`() {
        val png = byteArrayOf(-119, 80, 78, 71)
        val b64 = Base64.getEncoder().encodeToString(png)
        val image = HostImage.of("image/png", b64)!!
        assertEquals("image/png", image.mediaType)
        assertArrayEquals(png, image.bytes)
        assertEquals("image/jpeg", HostImage.of("Image/JPG", b64)!!.mediaType)
        assertNull(HostImage.of("image/svg+xml", b64))
        assertNull(HostImage.of("text/html", b64))
        assertNull(HostImage.of("image/png", "not base64!"))
        assertNull(HostImage.of("image/png", ""))
    }

    private fun image(size: Int) = HostImage("image/png", ByteArray(size))

    @Test
    fun `the cache drops the least recently used past its size`() {
        val cache = ImageCache(maxBytes = 100)
        val a = ImageRef("k", "a", 0)
        val b = ImageRef("k", "b", 0)
        val c = ImageRef("k", "c", 0)
        cache.put(a, image(40))
        cache.put(b, image(40))
        assertNotNull(cache.get(a)) // a is now the most recent
        cache.put(c, image(40))
        assertNull(cache.get(b))
        assertNotNull(cache.get(a))
        assertNotNull(cache.get(c))
        assertEquals(80L, cache.totalBytes)
        // One larger than the whole cache is not kept, and keeps what is there.
        cache.put(ImageRef("k", "d", 0), image(101))
        assertEquals(2, cache.size)
        // Putting one again counts it once.
        cache.put(a, image(10))
        assertEquals(50L, cache.totalBytes)
    }

    @Test
    fun `an image is fetched once and then served from the cache`() = runBlocking {
        val calls = AtomicInteger()
        val images = HostImages({ calls.incrementAndGet(); image(8) })
        val ref = ImageRef("k", "r", 0)
        val first = images.get(ref)
        assertSame(first, images.get(ref))
        assertEquals(1, calls.get())
    }

    @Test
    fun `asks at the same time share one fetch`() = runBlocking {
        val calls = AtomicInteger()
        val gate = CompletableDeferred<Unit>()
        val images = HostImages({ calls.incrementAndGet(); gate.await(); image(8) })
        val ref = ImageRef("k", "r", 0)
        val one = async { images.get(ref) }
        val two = async { images.get(ref) }
        yield()
        gate.complete(Unit)
        assertSame(one.await(), two.await())
        assertEquals(1, calls.get())
    }

    @Test
    fun `a failure is null and is not remembered`() = runBlocking {
        val calls = AtomicInteger()
        val images = HostImages({ if (calls.incrementAndGet() == 1) throw RequestException("timeout", "slow") else image(8) })
        val ref = ImageRef("k", "r", 0)
        assertNull(images.get(ref))
        assertNotNull(images.get(ref))
        assertEquals(2, calls.get())
    }

    @Test
    fun `an ask that gives up lets the next one fetch again`() = runBlocking {
        val calls = AtomicInteger()
        val never = CompletableDeferred<Unit>()
        val images = HostImages({ if (calls.incrementAndGet() == 1) never.await(); image(8) })
        val ref = ImageRef("k", "r", 0)
        assertNull(withTimeoutOrNull(50) { images.get(ref) })
        assertNotNull(images.get(ref))
    }

    @Test
    fun `a screenshot's rep comes back whole from its parts`() {
        // About 700 KB of base64, as the larger tool images in real transcripts are: far over one part.
        val data = Base64.getEncoder().encodeToString(ByteArray(525_000) { (it % 251).toByte() })
        val body = """{"mediaType":"image/png","data":"$data"}""".toByteArray()
        val header = kotlinx.serialization.json.JsonObject(mapOf("t" to kotlinx.serialization.json.JsonPrimitive("rep"), "rid" to kotlinx.serialization.json.JsonPrimitive("w1")))
        val parts = Wire3.controlParts(header, body)
        assert(parts.size > 10)
        val joiner = Parts3()
        var whole: Transport3.Control? = null
        for (p in parts) whole = joiner.add(Wire3.decode(p) as Transport3.Control)
        assertNotNull(whole)
        assertArrayEquals(body, whole!!.body)
        assertEquals("w1", (whole.header["rid"] as kotlinx.serialization.json.JsonPrimitive).content)
        val image = HostImage.of("image/png", data)
        assertEquals(525_000, image?.bytes?.size)
    }
}
