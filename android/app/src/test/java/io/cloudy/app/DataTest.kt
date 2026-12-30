package io.cloudy.app

import io.cloudy.app.data.BatchPlan
import io.cloudy.app.data.FileNode
import io.cloudy.app.data.PrivateHost
import io.cloudy.app.data.SafeName
import io.cloudy.app.data.UploadBatch
import io.cloudy.app.data.User
import io.cloudy.app.data.shownName
import io.cloudy.app.ui.formatSize
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The rules that need no phone: `./gradlew testDebugUnitTest`. */
class DataTest {
    @Test fun `a name from the server never leaves its folder`() {
        assertEquals("file", SafeName.segment(".."))
        assertEquals("file", SafeName.segment("."))
        assertEquals("file", SafeName.segment(""))
        assertEquals(".._.._shared_prefs_session.xml", SafeName.segment("../../shared_prefs/session.xml"))
        assertEquals("a_b_c", SafeName.segment("a\\b\u0000c"))
        assertEquals("L'été 2026.jpg", SafeName.segment("L'été 2026.jpg"))
    }

    @Test fun `a long name is cut and keeps its extension`() {
        val cut = SafeName.segment("é".repeat(300) + ".jpeg")
        assertTrue(cut.endsWith(".jpeg"))
        assertTrue(cut.toByteArray().size <= 200)
    }

    @Test fun `an etag names a folder`() {
        assertEquals("abcDEF-1_2", SafeName.etag("\"abc/DEF-1_2.\""))
        assertEquals("0", SafeName.etag("../"))
    }

    @Test fun `a name cannot disguise itself where it is shown`() {
        assertEquals("photo\uFFFDgpj.exe", shownName("photo\u202Egpj.exe"))
        for (c in ('\u202A'..'\u202E') + ('\u2066'..'\u2069')) assertEquals("a\uFFFDb", shownName("a${c}b"))
        // Everything else stays as it is: Arabic, emoji (with their joiners) and accents.
        for (name in listOf("صورة.jpg", "👩\u200D👧.png", "L'été.txt", "")) assertEquals(name, shownName(name))
    }

    @Test fun `plain http only to local addresses`() {
        for (local in listOf("localhost", "192.168.1.5", "10.0.0.1", "172.16.0.1", "172.31.9.9", "nas.local", "NAS.lan", "[::1]", "fe80::1", "fd00::5"))
            assertTrue(local, PrivateHost.isPrivateHost(local))
        for (public in listOf("cloud.example.com", "8.8.8.8", "172.32.0.1", "192.169.1.1", "10.example.com", "fdic.gov", "2001:db8::1"))
            assertFalse(public, PrivateHost.isPrivateHost(public))
    }

    @Test fun `a batch stays inside the server's limits`() {
        val plan = BatchPlan(UploadBatch(files = 2, bytes = 100))
        assertTrue(plan.small(100))
        assertFalse(plan.small(101))
        plan.take("a.jpg", 60)
        assertFalse(plan.fits("b.jpg", 41))
        assertTrue(plan.fits("b.jpg", 40))
        plan.take("b.jpg", 40)
        assertFalse("two files are enough", plan.fits("c.jpg", 0))
        plan.clear()
        assertTrue(plan.fits("c.jpg", 100))
    }

    @Test fun `sizes`() {
        assertEquals("\u2068512 B\u2069", formatSize(512))
        assertEquals("\u20689.0 MB\u2069", formatSize(9L * 1024 * 1024))
        assertEquals("\u206850 GB\u2069", formatSize(50L * 1024 * 1024 * 1024))
    }

    @Test fun `answers of older and newer servers are understood`() {
        val json = Json { ignoreUnknownKeys = true; explicitNulls = false; encodeDefaults = true }
        val node = json.decodeFromString<FileNode>("""{"id":1,"name":"a.txt","isDir":false,"somethingNew":[1,2]}""")
        assertEquals("a.txt", node.name)
        assertFalse(node.favorite)
        assertEquals("sarah", json.decodeFromString<User>("""{"id":"sarah","displayName":"Sarah"}""").id)
    }
}
