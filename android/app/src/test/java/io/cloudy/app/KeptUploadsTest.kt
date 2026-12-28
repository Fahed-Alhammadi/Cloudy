package io.cloudy.app

import io.cloudy.app.data.KeptUpload
import io.cloudy.app.data.KeptUploads
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/** Uploads are noted on disk, so that an app that was ended goes on with them. */
class KeptUploadsTest {
    @get:Rule val tmp = TemporaryFolder()
    private val dir by lazy { File(tmp.root, "uploads") }
    private fun upload(name: String, grant: String? = null, copy: String? = null) =
        KeptUpload(server = "https://a.example.com", user = "u", parentId = 7, uri = "content://x/$name", name = name, grant = grant, copy = copy)

    @Test fun `the next run of the app finds them in order`() {
        val first = KeptUploads(dir)
        val saved = (1..20).map { first.save(upload("$it")) }
        first.update(saved[3].id) { it.copy(session = "s", last = true) }
        first.drop(saved[0].id)
        val found = KeptUploads(dir).load()
        assertEquals((2..20).map { "$it" }, found.map { it.name })
        assertEquals("s" to true, found[2].session to found[2].last)
    }

    @Test fun `a stored upload leaves nothing and is not written again`() {
        val kept = KeptUploads(dir)
        val copy = File(kept.copies.apply { mkdirs() }, "c").apply { writeText("x") }
        val e = kept.save(upload("a", copy = copy.path))
        kept.drop(e.id)
        kept.update(e.id) { it.copy(paused = true) }
        assertFalse(copy.exists())
        assertTrue(KeptUploads(dir).load().isEmpty())
    }

    @Test fun `a permission is given back with the last file that needs it`() {
        val kept = KeptUploads(dir)
        val a = kept.save(upload("a", grant = "tree"))
        val b = kept.save(upload("b", grant = "tree"))
        assertNull(kept.drop(a.id))
        assertEquals("tree", kept.drop(b.id))
    }

    @Test fun `a broken note and a copy without a note go`() {
        val kept = KeptUploads(dir)
        val good = File(kept.copies.apply { mkdirs() }, "good").apply { writeText("x") }
        val lost = File(kept.copies, "lost").apply { writeText("x") }
        kept.save(upload("a", copy = good.path))
        File(dir, "half.json").writeText("{\"id\":\"ha")
        assertEquals(listOf("a"), KeptUploads(dir).load().map { it.name })
        assertTrue(good.exists())
        assertFalse(lost.exists())
    }

    @Test fun `signing out clears all`() {
        val kept = KeptUploads(dir)
        kept.save(upload("a", grant = "g"))
        assertEquals(setOf("g"), kept.clear())
        assertTrue(KeptUploads(dir).load().isEmpty())
    }
}
