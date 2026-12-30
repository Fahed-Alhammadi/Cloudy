package io.cloudy.app

import io.cloudy.app.data.Api
import io.cloudy.app.data.FileNode
import io.cloudy.app.data.NodeListing
import io.cloudy.app.data.Offline
import io.cloudy.app.data.Session
import io.cloudy.app.data.User
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/** Files kept on the phone, against a small server: folder 1 holds file 2, file 3 is beside it. */
class OfflineTest {
    @get:Rule val tmp = TemporaryFolder()
    private val server = MockWebServer()
    private lateinit var offline: Offline
    private val folder = """{"id":1,"name":"Trip","isDir":true}"""
    private fun file(id: Long) = """{"id":$id,"name":"$id.txt","isDir":false,"size":3,"etag":"v1"}"""
    /** Set: asked before each answer; what it returns is answered instead. */
    @Volatile private var instead: (String) -> MockResponse? = { null }

    @Before fun start() {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = instead(request.target) ?: when (request.target) {
                "/api/nodes/1" -> json(200, """{"perm":"owner","breadcrumb":[],"node":$folder,"children":[${file(2)}]}""")
                "/api/nodes/2" -> json(200, """{"perm":"owner","breadcrumb":[],"node":${file(2)}}""")
                "/api/nodes/3" -> json(200, """{"perm":"owner","breadcrumb":[],"node":${file(3)}}""")
                "/api/nodes/2/download", "/api/nodes/3/download" -> MockResponse.Builder().body("abc").build()
                "/api/me" -> json(200, """{"id":"sarah"}""")
                else -> json(404, """{"error":"Not found"}""")
            }
        }
        server.start()
        val phone = FakePhone(tmp.root)
        val session = Session(phone)
        session.signIn(server.url("/").toString().trimEnd('/'), "token", User(id = "sarah"))
        offline = Offline(phone, Api(session)) { "sarah" }
    }

    @After fun stop() = server.close()

    private fun json(code: Int, body: String) = MockResponse.Builder().code(code).body(body).build()
    private fun node(id: Long, dir: Boolean = false) = FileNode(id = id, name = if (dir) "Trip" else "$id.txt", isDir = dir, size = 3, etag = "v1")

    @Test fun `what is pinned while a sync runs stays`() = runBlocking {
        offline.pin(node(1, dir = true))
        offline.pin(node(3))
        assertNotNull(offline.localFile(node(2)))
        offline.unpin(1)
        // While the sync asks for file 3, file 2 is pinned on its own; then the connection is gone for it.
        var pinned = false
        instead = { path ->
            if (path == "/api/nodes/3" && !pinned) {
                pinned = true
                CoroutineScope(Dispatchers.Unconfined).launch(start = CoroutineStart.UNDISPATCHED) { runCatching { offline.pin(node(2)) } }
            }
            if (path.startsWith("/api/nodes/2")) json(503, "") else null
        }
        offline.sync()
        assertTrue(offline.isPinned(2))
        assertNotNull("its copy was deleted", offline.localFile(node(2)))
        instead = { null }
        // The next sync, with nothing pinned meanwhile, tidies up.
        offline.unpin(2)
        offline.sync()
        assertNull(offline.localFile(node(2)))
        assertNotNull(offline.localFile(node(3)))
        assertFalse(offline.hasCachedListing(1))
    }

    @Test fun `a stranger's 404 or 401 costs no pin and no copy`() = runBlocking {
        offline.pin(node(1, dir = true))
        for (status in listOf(401, 404)) {
            instead = { json(status, "<html>Welcome to the hotel</html>") }
            offline.sync()
            assertTrue(offline.isPinned(1))
            assertNotNull(offline.localFile(node(2)))
        }
        instead = { path -> if (path == "/api/nodes/1") json(404, """{"error":"Not found"}""") else null }
        offline.sync()
        assertFalse("Cloudy's own 404 counts", offline.isPinned(1))
    }

    @Test fun `a listing is written whole, and only for a kept folder`() = runBlocking {
        offline.pin(node(1, dir = true))
        val dirs = File(tmp.root, "offline/dirs")
        offline.cacheListing(NodeListing(node = node(7, dir = true), perm = "owner", breadcrumb = emptyList(), children = emptyList()))
        assertFalse("not kept offline", offline.hasCachedListing(7))
        // Read while it is written over and over: always a whole one.
        val long = List(3000) { node(100L + it) }
        val writer = launch(Dispatchers.IO) { repeat(60) { offline.cacheListing(NodeListing(node = node(1, dir = true), perm = "owner", breadcrumb = emptyList(), children = long.take(1 + it * 50))) } }
        var broken = 0
        while (writer.isActive) if (offline.cachedListing(1) == null) broken++
        assertEquals(0, broken)
        assertEquals(listOf("1.json"), dirs.list()!!.toList())
    }
}
