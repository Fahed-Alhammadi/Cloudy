package io.cloudy.app

import io.cloudy.app.data.Api
import io.cloudy.app.data.ApiException
import io.cloudy.app.data.Connection
import io.cloudy.app.data.Live
import io.cloudy.app.data.Session
import io.cloudy.app.data.User
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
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
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** What the app makes of answers, with a small server that says whatever the test wants. */
class ApiTest {
    @get:Rule val tmp = TemporaryFolder()
    private val server = MockWebServer()
    private lateinit var session: Session
    private lateinit var api: Api
    private var signedOut = 0
    private var answer: (RecordedRequest) -> MockResponse = { MockResponse(500) }

    @Before fun start() {
        server.dispatcher = object : Dispatcher() { override fun dispatch(request: RecordedRequest) = answer(request) }
        server.start()
        session = Session(FakePhone(tmp.root))
        session.signIn(address(server), "token", User(id = "sarah"))
        api = Api(session)
        api.onUnauthorized = { signedOut++ }
    }

    @After fun stop() = server.close()

    private fun address(s: MockWebServer) = s.url("/").toString().trimEnd('/')
    private fun json(code: Int, body: String) = MockResponse.Builder().code(code).addHeader("Content-Type", "application/json").body(body).build()
    private fun page(code: Int) = MockResponse.Builder().code(code).body("<html>Welcome to the hotel</html>").build()

    private fun refused(block: suspend () -> Unit): ApiException = runBlocking {
        try { block() } catch (e: ApiException) { return@runBlocking e }
        throw AssertionError("nothing was refused")
    }

    // ---- 401 and 404

    @Test fun `signed out only on the server's own word`() {
        for (body in listOf("<html>Sign in to the Wi-Fi</html>", "", "{}", "[]", "\"error\"", """{"error":{"code":401}}""", """{"message":"Unauthorized"}""")) {
            answer = { json(401, body) }
            val e = refused { api.me() }
            assertEquals(401, e.status)
            assertFalse(body, e.said)
            assertEquals(body, 0, signedOut)
            assertTrue("an upload is tried again", api.passes(e))
        }
        answer = { json(401, """{"error":"Not logged in"}""") }
        assertTrue(refused { api.me() }.said)
        assertEquals(1, signedOut)
    }

    @Test fun `a wrong password signs nobody out`() {
        answer = { json(401, """{"error":"Wrong user name or password"}""") }
        refused { api.login(address(server), "sarah", "wrong", "Phone") }
        assertEquals(0, signedOut)
    }

    @Test fun `live updates end on the server's own word only`() {
        for (status in listOf(401, 404)) {
            answer = { page(status) }
            assertNull("goes on trying after a stranger's $status", runBlocking { withTimeoutOrNull(1500) { Live.run(api) } })
            answer = { json(status, """{"error":"No"}""") }
            assertNotNull("ends after Cloudy's $status", runBlocking { withTimeoutOrNull(1500) { Live.run(api) } })
        }
    }

    @Test fun `only Cloudy's own answers count as connected`() {
        for (status in listOf(200, 302, 401, 403, 404, 500, 503)) {
            Connection.answered()
            answer = { page(status) }
            assertFalse("$status", refused { api.home() }.said)
            assertEquals("a stranger's $status", Connection.State.OFFLINE, Connection.state.value)
            assertEquals(0, signedOut)
        }
        for ((status, body) in listOf(200 to """{"recent":[]}""", 404 to """{"error":"Not found"}""", 500 to """{"error":"Internal error"}""")) {
            Connection.failed()
            answer = { json(status, body) }
            runBlocking { runCatching { api.home() } }
            assertEquals("Cloudy's $status", Connection.State.CONNECTED, Connection.state.value)
        }
    }

    @Test fun `only an event stream opens the live updates`() {
        var open = 0
        for (other in listOf(page(200), json(200, "{}"))) {
            answer = { other }
            assertFalse(refused { api.streamEvents(onOpen = { open++ }) { } }.said)
        }
        assertEquals(0, open)
        answer = { MockResponse.Builder().code(200).addHeader("Content-Type", "text/event-stream; charset=utf-8").body("retry: 5000\n\n").build() }
        runBlocking { api.streamEvents(onOpen = { open++ }) { } }
        assertEquals(1, open)
    }

    @Test fun `a sign-in page is not saved as the file`() {
        answer = { MockResponse.Builder().code(200).addHeader("Content-Type", "text/html").body("<html>Welcome</html>").build() }
        val to = tmp.root.resolve("file")
        assertFalse(refused { api.download(1, to) }.said)
        assertFalse(refused { api.downloadBytes(1) }.said)
        assertFalse(to.exists())
        // A real one, as servers before 2.0 send it.
        answer = { MockResponse.Builder().code(200).addHeader("Content-Type", "text/html").addHeader("Content-Disposition", "attachment; filename=\"a.html\"").body("<html>Mine</html>").build() }
        runBlocking { api.download(1, to) }
        assertEquals("<html>Mine</html>", to.readText())
        assertEquals("<html>Mine</html>", runBlocking { api.downloadBytes(1) }.decodeToString())
    }

    @Test fun `a proxy that takes no large file is not offline`() {
        Connection.answered()
        answer = { page(413) }
        refused { api.home() }
        assertEquals(Connection.State.CONNECTED, Connection.state.value)
    }

    @Test fun `a text file is not mistaken for a stranger's page`() {
        Connection.answered()
        answer = { page(200) }
        assertEquals("<html>Welcome to the hotel</html>", runBlocking { api.downloadBytes(1) }.decodeToString())
        assertEquals(Connection.State.CONNECTED, Connection.state.value)
    }

    // ---- redirects

    @Test fun `a redirect is not followed and says where it leads`() {
        val other = MockWebServer()
        val seen = AtomicInteger()
        other.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse { seen.incrementAndGet(); return json(200, "{}") }
        }
        other.start()
        try {
            for (code in listOf(301, 302, 303, 307, 308)) {
                answer = { MockResponse.Builder().code(code).addHeader("Location", other.url("/api/auth/token?x=1").toString()).build() }
                val e = refused { api.login(address(server), "sarah", "secret", "Phone") }
                assertEquals(code, e.status)
                assertFalse(e.said)
                assertTrue(e.message, e.message!!.contains("redirects to ${address(other)}. "))
                refused { api.me() }
                refused { api.exchangeCode(address(server), "code", "verifier", "Phone") }
                refused { api.streamEvents { } }
                refused { api.download(1, tmp.root.resolve("file")) }
            }
            assertEquals("nothing reached the other address", 0, seen.get())
            assertEquals(0, signedOut)
        } finally { other.close() }
    }

    // ---- chunks

    /** A server that takes uploads: [chunkSize] as announced, [received] = what it says after a piece of n bytes at an offset. */
    private fun uploads(chunkSize: Long, size: Long, sizes: MutableList<Long> = mutableListOf(), received: (Long, Long) -> Long = { at, n -> at + n }) {
        answer = { r ->
            when (r.method) {
                "POST" -> json(200, """{"id":"u","chunkSize":$chunkSize}""")
                "PUT" -> {
                    sizes += r.bodySize
                    val now = received(r.headers["Upload-Offset"]!!.toLong(), r.bodySize)
                    val done = now >= size
                    json(200, """{"received":$now,"done":$done${if (done) ""","node":{"id":9,"name":"a","size":0}""" else ""}}""")
                }
                else -> json(200, "{}")
            }
        }
    }

    private fun send(size: Int) = runBlocking { withTimeoutOrNull(20_000) { api.upload(1, "a", size.toLong(), { ByteArray(size).inputStream() }) } }

    @Test fun `the server's piece size is used`() {
        val sizes = mutableListOf<Long>()
        uploads(1000, 2500, sizes)
        assertEquals(9L, send(2500))
        assertEquals(listOf(1000L, 1000L, 500L), sizes)
    }

    @Test fun `a piece is never larger than 64 MB`() {
        val sizes = mutableListOf<Long>()
        val size = 65 * 1024 * 1024
        uploads(Long.MAX_VALUE, size.toLong(), sizes)
        assertEquals(9L, send(size))
        assertEquals(listOf(64L * 1024 * 1024, 1024L * 1024), sizes)
    }

    @Test fun `a piece size of nothing is refused`() {
        for (chunk in listOf(0L, -1L)) {
            uploads(chunk, 10)
            val e = refused { if (send(10) == null) fail("went on for ever") }
            assertFalse("not tried again by itself", api.passes(e))
        }
    }

    @Test fun `an upload that does not advance fails`() {
        for (received in listOf<(Long, Long) -> Long>({ at, _ -> at }, { at, n -> at + n / 2 }, { _, _ -> -1 })) {
            uploads(1000, 5000, received = received)
            val e = refused { if (send(5000) == null) fail("went on for ever") }
            assertFalse(api.passes(e))
        }
    }

    @Test fun `an empty file arrives`() {
        uploads(1000, 0)
        assertEquals(9L, send(0))
    }
}
