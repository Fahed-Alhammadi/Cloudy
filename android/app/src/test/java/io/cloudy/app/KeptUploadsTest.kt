package io.cloudy.app

import io.cloudy.app.data.KeptUpload
import io.cloudy.app.data.KeptUploads
import io.cloudy.app.data.Session
import io.cloudy.app.data.User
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

    @Test fun `copies of shared files go when no offer names them`() {
        val all = File(tmp.root, "incoming")
        val (offered, left) = listOf("1", "2").map { File(all, "$it/0/a.txt").apply { parentFile!!.mkdirs(); writeText("x") } }
        sweepIncoming(all, listOf(offered.path, "/elsewhere/2"))
        assertTrue(offered.exists())
        assertFalse(left.exists())
        sweepIncoming(all, emptyList())
        assertFalse(offered.exists())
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

    // ---- the server ended the sign-in

    private val hour = 60 * 60 * 1000L
    private fun names(l: List<KeptUpload>) = l.map { it.name }

    @Test fun `they stay when the server ends the sign-in and go on for the same account`() {
        val kept = KeptUploads(dir)
        val copy = File(kept.copies.apply { mkdirs() }, "c").apply { writeText("x") }
        kept.save(upload("a", grant = "g"))
        kept.save(upload("b", copy = copy.path).copy(session = "s", last = true, lastAt = 5))
        kept.save(upload("c").copy(paused = true))
        // In the same run of the app, and in a later one.
        for (store in listOf(kept, KeptUploads(dir))) {
            assertEquals(2, store.waiting())
            val (mine, gone) = store.of("https://a.example.com", "u")
            assertEquals(listOf("a", "b", "c"), names(mine))
            assertEquals("s", mine[1].session)
            assertTrue(gone.isEmpty())
            assertTrue(copy.exists())
        }
    }

    @Test fun `the same server written another way is the same`() {
        val kept = KeptUploads(dir)
        kept.save(upload("a"))
        for (same in listOf("https://A.Example.com/", " https://a.example.com:443", "http://a.example.com"))
            assertEquals(same, 1, kept.of(same, "u").first.size)
        for (other in listOf("https://b.example.com", "https://a.example.com:8443", "https://a.example.com/cloudy"))
            assertEquals(other, 1, kept.of(other, "u").second.size)
    }

    @Test fun `another account gets none of them and they go`() {
        val kept = KeptUploads(dir)
        val copy = File(kept.copies.apply { mkdirs() }, "c").apply { writeText("x") }
        kept.save(upload("a", grant = "g", copy = copy.path))
        val (mine, gone) = kept.of("https://a.example.com", "somebody")
        assertTrue(mine.isEmpty())
        assertEquals(listOf("g"), gone.map { kept.drop(it.id) })
        assertFalse(copy.exists())
        assertTrue(KeptUploads(dir).of("https://a.example.com", "u").first.isEmpty())
    }

    @Test fun `a copy that is just being made is not taken for a lost one`() {
        val kept = KeptUploads(dir)
        kept.load()
        val making = File(kept.copies.apply { mkdirs() }, "making").apply { writeText("x") }
        assertEquals(0, kept.waiting())
        assertTrue(making.exists())
    }

    @Test fun `only what goes on by itself counts as waiting`() {
        val kept = KeptUploads(dir)
        kept.save(upload("a").copy(failed = "Not logged in", again = true))
        kept.save(upload("b").copy(failed = "Too big"))
        kept.save(upload("c").copy(paused = true))
        assertEquals(1, kept.waiting())
    }

    @Test fun `no such session means stored for less than a day`() {
        val now = 1_800_000_000_000L
        val sent = upload("a").copy(session = "s", last = true)
        assertNull(sent.copy(lastAt = now - hour).unsureSince(now))
        assertEquals(now - 30 * hour, sent.copy(lastAt = now - 30 * hour).unsureSince(now))
        assertNull("its last chunk never went out", upload("a").copy(session = "s", at = 1).unsureSince(now))
    }

    @Test fun `a note of the version before is still good`() {
        dir.mkdirs()
        val at = System.currentTimeMillis() - 30 * hour
        File(dir, "old.json").writeText("""{"id":"old","server":"https://a.example.com","user":"u","parentId":7,"uri":"content://x/a","name":"a","session":"s","last":true,"at":${at * 1000}}""")
        val note = KeptUploads(dir).of("https://a.example.com", "u").first.single()
        assertEquals(at, note.unsureSince(System.currentTimeMillis()))
    }

    @Test fun `the app hears who ended the sign-in`() {
        val session = Session(FakePhone(tmp.root))
        val heard = ArrayList<Boolean>()
        session.onSignOut = { heard += it }
        repeat(2) { i ->
            session.signIn("https://a.example.com", "token", User(id = "u"))
            session.signOut(byServer = i == 0)
            assertNull(session.token)
        }
        assertEquals(listOf(true, false), heard)
    }

    @Test fun `signing out clears all`() {
        val kept = KeptUploads(dir)
        kept.save(upload("a", grant = "g"))
        assertEquals(setOf("g"), kept.clear())
        assertTrue(KeptUploads(dir).load().isEmpty())
    }
}
