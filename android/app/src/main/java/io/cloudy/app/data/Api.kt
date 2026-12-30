package io.cloudy.app.data

import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.encodeToString
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.net.URLEncoder
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * [twoFactor] is true when the server asks for (or rejected) a two-factor code. [said]: the answer was Cloudy's own
 * JSON error (`{"error": …}`), not whatever else answered at the address (a proxy's HTML page, a captive portal).
 */
class ApiException(val status: Int, message: String, val twoFactor: Boolean = false, val said: Boolean = false) : Exception(message) {
    /**
     * The server was not reached: a reverse proxy's 502 to 504 while it is down, or something else answered at its
     * address (a Wi-Fi's sign-in page).
     */
    val unreached get() = status in 502..504 || !said
}

/** The file being uploaded could not be read to its end: a problem of that file, not of the network. */
class SourceException(message: String) : IOException(message)

/** One file of [Api.uploadBatch]: [open] is read only while the batch is sent, and must give at least [size] bytes. */
class BatchFile(val parentId: Long, val name: String, val size: Long, val keepBoth: Boolean, val open: () -> InputStream)

/**
 * Gathers files for [Api.uploadBatch] up to the server's limits ([UploadBatch]) and the size of its manifest
 * (512 KiB on the server; names are counted generously).
 */
class BatchPlan(private val limits: UploadBatch) {
    private companion object { const val MANIFEST = 480 * 1024 }
    var count = 0; private set
    private var bytes = 0L
    private var manifest = 0
    /** Whether a file of [size] can go in a batch at all (it fits the byte limit). */
    fun small(size: Long) = size in 0..limits.bytes
    /** Whether the file still fits in the batch being gathered; [take] then counts it in. */
    fun fits(name: String, size: Long) = count < limits.files && bytes + size <= limits.bytes && manifest + entry(name) <= MANIFEST
    fun take(name: String, size: Long) { count++; bytes += size; manifest += entry(name) }
    fun clear() { count = 0; bytes = 0; manifest = 0 }
    private fun entry(name: String) = name.toByteArray(Charsets.UTF_8).size * 2 + 96
}

/** Client for the Cloudy JSON API. All calls run on the IO dispatcher. */
class Api(private val session: Session) {
    private companion object {
        const val CHUNK_FALLBACK = 8L * 1024 * 1024
        /** The largest piece sent at once, whatever the server asks for: each is held in memory. */
        const val CHUNK_MAX = 64L * 1024 * 1024
        /** 409s of `PUT /api/uploads/:id` that mean "check the position and go on" (server/src/api/files.ts). */
        val RETRY_409 = setOf("Offset mismatch", "Chunk already in progress")
        /** How every JSON answer of the server begins. */
        val JSON_START = listOf('{'.code.toByte(), '['.code.toByte())
        /** Numbers the temporary files of downloads, so no two downloads ever write into the same one. */
        val partNumber = AtomicLong()
    }
    val json = Json { ignoreUnknownKeys = true; explicitNulls = false; encodeDefaults = true }
    var onUnauthorized: () -> Unit = {}

    val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(5, TimeUnit.MINUTES)
        .writeTimeout(5, TimeUnit.MINUTES)
        // Cloudy itself never redirects. Followed, a 307 or 308 sent the password on to whatever address it named.
        .followRedirects(false)
        .followSslRedirects(false)
        .addInterceptor { chain ->
            val b = chain.request().newBuilder().header("X-Cloudy-Request", "1")
            val token = session.token
            if (token != null && chain.request().header("Authorization") == null) b.header("Authorization", "Bearer $token")
            chain.proceed(b.build())
        }
        .build()

    private val jsonType = "application/json".toMediaType()
    private val binType = "application/octet-stream".toMediaType()

    fun url(path: String, server: String = session.server) = server.trimEnd('/') + path

    // Chunks are never resent by OkHttp itself: after a lost answer, putChunk first asks the server how far it got.
    private val uploadHttp: OkHttpClient by lazy { http.newBuilder().retryOnConnectionFailure(false).build() }

    private suspend fun send(method: String, path: String, body: RequestBody? = null, headers: Map<String, String> = emptyMap(), server: String = session.server, client: OkHttpClient = http): String =
        sendBytes(method, path, body, headers, server, client).decodeToString()

    /** [send], answering the body's bytes as they came (a text file may not be UTF-8). */
    private suspend fun sendBytes(method: String, path: String, body: RequestBody? = null, headers: Map<String, String> = emptyMap(), server: String = session.server, client: OkHttpClient = http): ByteArray =
        withContext(Dispatchers.IO) {
            val req = Request.Builder().url(url(path, server)).method(method, body ?: if (method in listOf("POST", "PUT", "PATCH")) ByteArray(0).toRequestBody(null) else null)
            headers.forEach { (k, v) -> req.header(k, v) }
            val sentToken = session.token
            val ours = server == session.server
            // Cancellable (see execute): pausing an upload used to leave its chunk running until it was stored.
            try {
                execute(client.newCall(req.build())) { res ->
                    val bytes = res.body.bytes()
                    // Cloudy answers in JSON, or with nothing (204); only a file's own bytes can be anything.
                    val strange = res.isSuccessful && res.code != 204 &&
                        (isPage(res) || !path.contains("/download") && bytes.firstOrNull { it > ' '.code } !in JSON_START)
                    val e = if (strange) stranger(res) else if (res.isSuccessful) null else refusal(res, bytes.decodeToString())
                    // (A proxy that takes no request of this size says nothing about the server behind it.)
                    if (ours && res.code != 413) { if (e?.unreached == true) Connection.failed() else Connection.answered() }
                    if (e != null) {
                        // Signed out only on the server's own word: a 401 from whatever else answers at this address (a
                        // Wi-Fi's sign-in page, another device) used to sign out, and the uploads still waiting were lost.
                        // And only when the rejected token is still the current one: a late answer to a request sent
                        // before logging out and in again must not sign the new session out.
                        if (e.status == 401 && e.said && !path.startsWith("/api/auth/") && sentToken != null && sentToken == session.token) onUnauthorized()
                        throw e
                    }
                    bytes
                }
            } catch (e: IOException) {
                if (ours && unreachable(e)) Connection.failed()
                throw e
            }
        }

    /** A web page that is not a file of the user's: Cloudy names the file it sends (servers before 2.0 with its own type). */
    private fun isPage(res: Response) = res.body.contentType()?.subtype == "html" && res.header("Content-Disposition") == null

    /** A success, but something else's (a Wi-Fi's sign-in page). */
    private fun stranger(res: Response) = ApiException(res.code, "The answer did not come from a Cloudy server")

    /** An answer that is not a success ([text] = its body): the server's own refusal, or something else's ([ApiException.said]). */
    private fun refusal(res: Response, text: String): ApiException {
        val body = runCatching { json.parseToJsonElement(text).jsonObject }.getOrNull()
        val error = body?.get("error") as? kotlinx.serialization.json.JsonPrimitive
        val msg = error?.takeIf { it.isString }?.content
        val twoFactor = body?.get("twoFactor")?.jsonPrimitive?.content == "true"
        val elsewhere = if (res.code in 300..399) res.header("Location")?.let { res.request.url.resolve(it) } else null
        val why = msg ?: elsewhere?.let { "This address redirects to ${it.resolve("/").toString().trimEnd('/')}. If that is your Cloudy server, sign in with that address." }
        return ApiException(res.code, why ?: "HTTP ${res.code}", twoFactor, said = msg != null)
    }

    /**
     * The server could not be reached at all: no name, no connection, no answer in time, no secure connection. A
     * cancel or a file that could not be read says nothing about the server, and doesn't count it offline.
     */
    private fun unreachable(e: IOException): Boolean =
        e is java.net.UnknownHostException || e is java.net.ConnectException || e is java.net.SocketTimeoutException ||
            e is java.net.NoRouteToHostException || e is javax.net.ssl.SSLException

    private suspend fun sendJson(method: String, path: String, body: JsonObject? = null): String =
        send(method, path, (body ?: JsonObject(emptyMap())).toString().toRequestBody(jsonType))

    private inline fun <reified T> decode(text: String): T = json.decodeFromString(text)
    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8").replace("+", "%20")

    // ---------------------------------------------------------------- auth
    suspend fun checkServer(server: String) { send("GET", "/status", server = server) }

    suspend fun login(server: String, user: String, password: String, device: String, code: String? = null): TokenResponse {
        val body = buildJsonObject {
            put("user", user); put("password", password); put("deviceName", device)
            if (!code.isNullOrBlank()) put("code", code.trim())
        }
        return decode(send("POST", "/api/auth/token", body.toString().toRequestBody(jsonType), server = server))
    }

    /** What the server offers on its sign-in page (no sign-in needed). */
    suspend fun authOptions(server: String): AuthOptions = decode(send("GET", "/api/auth/options", server = server))

    /**
     * Swaps the one-time [code] from the passkey sign-in page (+ the PKCE [verifier] only this app holds) for a device
     * token: the same answer as [login]. Sent once: the server drops a code at its first use.
     */
    suspend fun exchangeCode(server: String, code: String, verifier: String, device: String): TokenResponse {
        val body = buildJsonObject { put("code", code); put("verifier", verifier); put("deviceName", device) }
        return decode(send("POST", "/api/auth/code", body.toString().toRequestBody(jsonType), server = server))
    }

    /** Revokes [token] (already removed from the session, so signing out never waits for the network). */
    suspend fun revoke(server: String, token: String) {
        runCatching { send("POST", "/api/auth/revoke", headers = mapOf("Authorization" to "Bearer $token"), server = server) }
    }
    suspend fun me(): User = decode(send("GET", "/api/me"))
    suspend fun appPasswords(): List<AppPassword> = decode(send("GET", "/api/me/app-passwords"))
    suspend fun revokeAppPassword(id: Long) { send("DELETE", "/api/me/app-passwords/$id") }
    /** Changes the account password. The device token stays valid; the server signs out the account's browser sessions. */
    suspend fun changePassword(current: String, password: String) {
        sendJson("POST", "/api/me/password", buildJsonObject { put("current", current); put("password", password) })
    }
    /** Deletes the account and all its data on the server for good (needs the account password). */
    suspend fun deleteAccount(password: String) { sendJson("POST", "/api/me/delete", buildJsonObject { put("password", password) }) }

    // ---------------------------------------------------------------- files
    suspend fun node(id: Long): NodeListing = decode(send("GET", "/api/nodes/$id"))
    suspend fun mkdir(parentId: Long, name: String): FileNode = decode(sendJson("POST", "/api/nodes/$parentId/folders", buildJsonObject { put("name", name) }))
    suspend fun rename(id: Long, name: String): FileNode = decode(sendJson("PATCH", "/api/nodes/$id", buildJsonObject { put("name", name) }))
    suspend fun move(id: Long, parentId: Long): FileNode = decode(sendJson("PATCH", "/api/nodes/$id", buildJsonObject { put("parentId", parentId) }))
    suspend fun copy(id: Long, parentId: Long): FileNode = decode(sendJson("POST", "/api/nodes/$id/copy", buildJsonObject { put("parentId", parentId) }))
    suspend fun delete(id: Long) { send("DELETE", "/api/nodes/$id") }
    suspend fun setFavorite(id: Long, fav: Boolean) { send(if (fav) "POST" else "DELETE", "/api/nodes/$id/favorite") }
    suspend fun favorites(): List<FileNode> = decode(send("GET", "/api/favorites"))
    /** The person opened this file in the viewer: it goes to the top of Recent (server 2.8+; older servers answer 404).
     *  Sync, offline copies and photo backup never call it. */
    suspend fun noteOpened(id: Long) { send("POST", "/api/nodes/$id/opened") }
    suspend fun recent(): List<FileNode> = decode(send("GET", "/api/recent"))
    /** Takes a file out of the person's Recent only; the file stays where it is (server 2.13+). */
    suspend fun removeRecent(id: Long) { send("DELETE", "/api/recent/$id") }
    /** Empties the person's Recent; no file is touched (server 2.13+). */
    suspend fun clearRecent() { send("DELETE", "/api/recent") }
    /** Home (server 2.6+; 404 before): recent files and favorites with where they are. */
    suspend fun home(): HomeData = decode(send("GET", "/api/home"))
    /** Every picture and video of the account, newest first by the date taken (server 2.6+); [after] = the previous page's `next`. */
    suspend fun photos(after: String? = null, limit: Int = 120): PhotoPage =
        decode(send("GET", "/api/photos?limit=$limit" + (after?.let { "&after=${enc(it)}" } ?: "")))
    /** The server's own status line (no sign-in needed): it answers, and its version. */
    suspend fun status(): ServerStatus = decode(send("GET", "/status"))
    suspend fun search(q: String): List<FileNode> = decode(send("GET", "/api/search?q=${enc(q)}"))
    suspend fun sharedWithMe(): List<FileNode> = decode(send("GET", "/api/shares/incoming"))
    suspend fun sharedByMe(): List<Share> = decode(send("GET", "/api/shares/outgoing"))

    suspend fun trash(): List<TrashItem> = decode(send("GET", "/api/trash"))
    suspend fun restore(id: Long) { send("POST", "/api/trash/$id/restore") }
    suspend fun purge(id: Long) { send("DELETE", "/api/trash/$id") }
    suspend fun emptyTrash() { send("DELETE", "/api/trash") }

    // ---------------------------------------------------------------- shares
    suspend fun shares(nodeId: Long): List<Share> = decode(send("GET", "/api/nodes/$nodeId/shares"))
    /**
     * [expiresAt]: last day the link works (YYYY-MM-DD), until the end of that day where this phone is: sent with the
     * phone's offset (a time without one was read in the server's zone, UTC in the container); [canEdit]: visitors may
     * upload (folders only).
     */
    suspend fun createLink(nodeId: Long, password: String?, expiresAt: String? = null, canEdit: Boolean = false): Share =
        decode(sendJson("POST", "/api/nodes/$nodeId/shares", buildJsonObject {
            put("type", "link")
            if (!password.isNullOrBlank()) put("password", password)
            if (expiresAt != null) put("expiresAt", endOfDay(expiresAt))
            if (canEdit) put("canEdit", true)
        }))

    private fun endOfDay(day: String): String =
        DateTimeFormatter.ISO_OFFSET_DATE_TIME.format(LocalDate.parse(day).atTime(23, 59, 59).atZone(ZoneId.systemDefault()))

    suspend fun shareWith(nodeId: Long, target: String, canEdit: Boolean): Share {
        val group = target.startsWith("group:")
        return decode(sendJson("POST", "/api/nodes/$nodeId/shares", buildJsonObject {
            put("type", if (group) "group" else "user")
            put("shareWith", target.removePrefix("group:"))
            put("canEdit", canEdit)
        }))
    }
    suspend fun deleteShare(id: Long) { send("DELETE", "/api/shares/$id") }
    /** A person's or group's access (edit or view), or whether a folder's link takes uploads. */
    suspend fun setShareEdit(id: Long, canEdit: Boolean): Share = decode(sendJson("PATCH", "/api/shares/$id", buildJsonObject { put("canEdit", canEdit) }))
    /** A link's password; null removes it. */
    suspend fun setLinkPassword(id: Long, password: String?): Share =
        decode(sendJson("PATCH", "/api/shares/$id", buildJsonObject { if (password == null) put("password", JsonNull) else put("password", password) }))
    /** A link's last day (YYYY-MM-DD, until the end of that day here, as for [createLink]); null: it no longer ends. */
    suspend fun setLinkExpiry(id: Long, day: String?): Share =
        decode(sendJson("PATCH", "/api/shares/$id", buildJsonObject { if (day == null) put("expiresAt", JsonNull) else put("expiresAt", endOfDay(day)) }))
    suspend fun sharees(q: String): Sharees = decode(send("GET", "/api/sharees?q=${enc(q)}"))

    // ---------------------------------------------------------------- profile pictures (server 1.20+)
    /** The version in the address makes it immutable: a new picture has a new address, so caches never go stale. */
    fun avatarUrl(userId: String, version: String) = url("/api/users/${enc(userId)}/avatar?v=${enc(version)}")

    /** Stores [jpeg] as the signed-in user's picture; answers its new version. */
    suspend fun setAvatar(jpeg: ByteArray): String =
        json.parseToJsonElement(send("PUT", "/api/me/avatar", jpeg.toRequestBody("image/jpeg".toMediaType()))).jsonObject["avatar"]!!.jsonPrimitive.content
    suspend fun removeAvatar() { send("DELETE", "/api/me/avatar") }

    // ---------------------------------------------------------------- transfer
    /**
     * [version]: the file's etag, for addresses that are cached (Coil keeps pictures by address): a new version of the
     * file then has a new address, instead of showing the old picture. The server ignores it.
     */
    fun downloadUrl(id: Long, inline: Boolean = false, version: String? = null) = url(
        "/api/nodes/$id/download" + (if (inline) "?inline" else "") +
            (version?.let { (if (inline) "&" else "?") + "v=" + java.net.URLEncoder.encode(it, "UTF-8") } ?: ""),
    )

    /**
     * A small WebP preview of a picture or PDF (server 1.19+, [User.thumbnails]; 404 when the file has none). The etag
     * in the address gives a changed file a new address, so cached previews never go stale.
     */
    fun thumbUrl(node: FileNode) = url("/api/nodes/${node.id}/thumb?v=${enc(node.etag)}")

    /** Streams a file (or a folder as ZIP) to [dest]. */
    suspend fun download(id: Long, dest: File, onProgress: (Long) -> Unit = {}) = downloadUrlTo(downloadUrl(id), dest, onProgress = onProgress)

    /** Text files: create and save (the server keeps the previous content as a version). */
    suspend fun createTextFile(parentId: Long, name: String): FileNode =
        decode(sendJson("POST", "/api/nodes/$parentId/files", buildJsonObject { put("name", name); put("content", "") }))
    /**
     * [etag]: the version the editor opened. The server then refuses the save with 412 when someone saved a newer one
     * meanwhile (or renamed, moved or deleted the file), instead of replacing it; null saves whatever is there.
     */
    suspend fun saveText(id: Long, text: String, etag: String? = null): FileNode =
        decode(send("PUT", "/api/nodes/$id/content", text.toRequestBody("text/plain; charset=utf-8".toMediaType()),
            if (etag != null) mapOf("If-Match" to "\"$etag\"") else emptyMap()))

    /**
     * Runs [call] and hands its answer to [block], both on an IO thread, and closes the connection as soon as the
     * coroutine is cancelled. A blocking read doesn't notice a cancel by itself: a download went on to its end after
     * its screen was left, and the live-update stream stayed open for good, holding a thread and a server connection.
     */
    private suspend fun <T> execute(call: Call, block: (Response) -> T): T = withContext(Dispatchers.IO) {
        val done = AtomicBoolean()
        // Started at once (not dispatched), so it is already waiting when the request begins.
        val watch = launch(start = CoroutineStart.UNDISPATCHED) {
            try { awaitCancellation() } finally { if (!done.get()) call.cancel() }
        }
        try {
            call.execute().use(block)
        } catch (e: IOException) {
            ensureActive() // closed by the cancel above: that is a cancel, not a network error
            throw e
        } finally {
            done.set(true)
            watch.cancel()
        }
    }

    /**
     * Downloads a Cloudy server URL (sends our credentials, so never use it for other hosts). Stops when the
     * coroutine is cancelled. [dest] appears only when complete: the data goes to a temporary file next to it, which
     * is removed when the download fails or is cancelled.
     */
    suspend fun downloadUrlTo(absoluteUrl: String, dest: File, onProgress: (Long) -> Unit = {}) {
        execute(http.newCall(Request.Builder().url(absoluteUrl).build())) { res ->
            if (!res.isSuccessful) throw ApiException(res.code, "Download failed (HTTP ${res.code})")
            if (isPage(res)) throw stranger(res)
            dest.parentFile?.mkdirs()
            // Its own temporary file: two downloads of one file (a preview closed and opened again) shared a single
            // ".part" and spoiled each other.
            val tmp = File(dest.path + ".${partNumber.incrementAndGet()}.part")
            var saved = false
            try {
                res.body.byteStream().use { input ->
                    tmp.outputStream().use { out ->
                        val buf = ByteArray(64 * 1024)
                        var total = 0L
                        while (true) {
                            val n = input.read(buf)
                            if (n < 0) break
                            out.write(buf, 0, n)
                            total += n
                            onProgress(total)
                        }
                    }
                }
                if (!tmp.renameTo(dest)) throw IOException("Could not save file")
                saved = true
            } finally {
                if (!saved) tmp.delete()
            }
        }
    }

    // ---- office previews (LibreOffice → PDF on the server)
    suspend fun office(): OfficeInfo = decode(send("GET", "/api/office"))
    fun previewUrl(id: Long) = url("/api/nodes/$id/preview")

    // ---- live updates (Server-Sent Events); returns when the stream ends, and closes it when cancelled
    suspend fun streamEvents(onOpen: () -> Unit = {}, onEvent: (ChangeEvent) -> Unit) {
        val client = http.newBuilder().readTimeout(70, TimeUnit.SECONDS).build() // server pings every 25 s
        val call = client.newCall(Request.Builder().url(url("/api/events")).header("Accept", "text/event-stream").build())
        execute(call) { res ->
            if (!res.isSuccessful) throw refusal(res, res.peekBody(64 * 1024).string())
            if (res.body.contentType()?.subtype != "event-stream") throw stranger(res)
            onOpen()
            val src = res.body.source()
            var event = ""
            val data = StringBuilder()
            while (true) {
                val line = src.readUtf8Line() ?: break
                when {
                    line.isEmpty() -> {
                        if (event == "change" && data.isNotEmpty()) runCatching { onEvent(json.decodeFromString<ChangeEvent>(data.toString())) }
                        // Server 2.12+: a file opened on one of the person's devices; only their Recent changed.
                        if (event == "recent") onEvent(ChangeEvent(recent = true))
                        event = ""
                        data.clear()
                    }
                    line.startsWith("event:") -> event = line.substring(6).trim()
                    line.startsWith("data:") -> data.append(line.substring(5).trim())
                }
            }
        }
    }

    suspend fun downloadText(id: Long): String = send("GET", "/api/nodes/$id/download?inline")

    /** A file's bytes (the text editor checks they are UTF-8 before it lets anyone change them). */
    suspend fun downloadBytes(id: Long): ByteArray = sendBytes("GET", "/api/nodes/$id/download?inline")

    /**
     * Resumable chunked upload; returns the new node id (0 when the last chunk landed but its answer was lost).
     * [resumeId]: an upload session from an earlier, interrupted attempt ([onSession] reports each new one), so a
     * big file that outlasts a background job continues where it stopped instead of starting over.
     * When the upload fails or is cancelled, the server's partial upload is deleted, unless [keepOnFailure] (the
     * photo backup keeps it to resume on its next run; the server drops sessions a day after their last chunk).
     * [keepBoth]: a file that already has this name stays, and the upload is stored as "name (2)". Without it the
     * upload replaces that file (the old content becomes a version).
     */
    suspend fun upload(
        parentId: Long, name: String, size: Long, open: () -> InputStream, onProgress: (Long) -> Unit = {},
        resumeId: String? = null, onSession: (String) -> Unit = {}, keepOnFailure: Boolean = false, keepBoth: Boolean = false,
        onLastChunk: () -> Unit = {},
    ): Long {
        // A new session only when the server itself says it no longer has this one (Cloudy's own 404: stored,
        // expired or dropped). No connection, a stop of the job or any other answer is not a reason to start the
        // file again from its first byte: that goes to the caller, which tries again later.
        val resumed = resumeId?.let { id ->
            try { decode<UploadStatus>(send("GET", "/api/uploads/$id")) } catch (e: ApiException) { if (e.status == 404 && e.said) null else throw e }
        }?.takeIf { it.size == size }?.let { resumeId to it.received }
        val sessionId: String
        val chunkSize: Long
        var offset: Long
        if (resumed != null) {
            sessionId = resumed.first; offset = resumed.second; chunkSize = CHUNK_FALLBACK
        } else {
            val s: UploadSession = decode(sendJson("POST", "/api/uploads", buildJsonObject {
                put("parentId", parentId); put("name", name); put("size", size)
                if (keepBoth) put("onConflict", "rename")
            }))
            sessionId = s.id; offset = 0; chunkSize = s.chunkSize
            onSession(s.id)
        }
        try {
            return uploadChunks(sessionId, chunkSize, offset, size, open, onProgress, onLastChunk)
        } catch (e: Throwable) {
            if (!keepOnFailure) withContext(kotlinx.coroutines.NonCancellable) { runCatching { send("DELETE", "/api/uploads/$sessionId") } }
            throw e
        }
    }

    /**
     * The server's upload session [id]: how much has arrived, or null when the server no longer has it (it was
     * stored after its last chunk, refused, cancelled, or expired a day after its last chunk).
     */
    suspend fun uploadState(id: String): UploadStatus? =
        try { decode(send("GET", "/api/uploads/$id")) } catch (e: ApiException) { if (e.status == 404 && e.said) null else throw e }

    /** Drops the server's partial upload [id] (a paused upload that was cancelled, or one that failed). */
    suspend fun discardUpload(id: String) { send("DELETE", "/api/uploads/$id") }

    // ---------------------------------------------------------------- many small files in one request (server 2.3+)
    /** Servers that answered 404 to `POST /api/uploads/batch` (older than 2.3): their files go one by one. */
    private val noBatch = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

    /** The limits of [uploadBatch] on this server, or null: send every file on its own ([upload]). */
    fun batchLimits(): UploadBatch? =
        session.user.value?.uploadBatch?.takeIf { it.files > 1 && it.bytes > 0 && session.server !in noBatch }

    /**
     * Uploads many small files in one request: a JSON manifest, a newline, then the files' bytes back to back
     * (`POST /api/uploads/batch`). Each file used to cost two requests of its own, so a folder of small files took
     * minutes. Answers each file's outcome in the same order: its [BatchResult], or null when it was not stored and
     * must go through [upload] on its own.
     *
     * The batch carries a random id. When no answer comes (the network, a proxy that gave up waiting, a busy server),
     * the same bytes go again with the same id, twice at most: the server answers a batch it already stored with
     * its first answer (and makes a repeat that arrives while the first is still being stored wait for it), so
     * nothing is stored twice. All are null when the batch fails as a whole: an older server without the route
     * (then remembered), a file that could not be read to exactly its declared size, a refusal (400/413/507), or
     * still no answer after the retries; in that last case the folder listings first tell which files landed.
     * [onProgress]: the file being sent (its index) and the bytes sent of the whole batch (from 0 on each try).
     */
    suspend fun uploadBatch(files: List<BatchFile>, onProgress: (Int, Long) -> Unit = { _, _ -> }): List<BatchResult?> {
        if (files.isEmpty()) return emptyList()
        val server = session.server
        val id = ByteArray(18).also { java.security.SecureRandom().nextBytes(it) }
            .let { android.util.Base64.encodeToString(it, android.util.Base64.URL_SAFE or android.util.Base64.NO_PADDING or android.util.Base64.NO_WRAP) }
        val manifest = buildJsonObject {
            put("batch", id)
            put("files", kotlinx.serialization.json.buildJsonArray {
                for (f in files) add(buildJsonObject {
                    put("parentId", f.parentId); put("name", f.name); put("size", f.size)
                    if (f.keepBoth) put("keepBoth", true)
                })
            })
        }.toString().toByteArray(Charsets.UTF_8)
        val started = System.currentTimeMillis()
        val none = List<BatchResult?>(files.size) { null }
        var unsure = false // a try may have been stored without its answer reaching us
        for (attempt in 0..2) {
            if (attempt > 0) delay(1000L shl (attempt - 1)) // 1 s, then 2 s
            // A new body for every try: the files are opened and read again, the bytes are the same.
            val body = BatchBody(manifest, files, onProgress)
            val answer: List<BatchResult?>? = try {
                execute(uploadHttp.newCall(Request.Builder().url(url("/api/uploads/batch", server)).post(body).build())) { res ->
                    val text = res.body.string()
                    when {
                        res.isSuccessful -> decode<BatchAnswer>(text).results.takeIf { it.size == files.size }.also { if (it == null) unsure = true }
                        res.code == 404 -> { noBatch += server; none }
                        // Busy, or a failure on the way (a proxy's 502/504 can come while the server is still storing
                        // the batch): the same batch again.
                        res.code == 429 || (res.code >= 500 && res.code != 507) -> { if (res.code == 502 || res.code == 504) unsure = true; null }
                        else -> none // refused as a whole (400, 401, 413, 507): nothing of it was stored
                    }
                }
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: SourceException) {
                // A file is unreadable, shorter or longer than its size said: the server got an incomplete batch and
                // stored nothing. One by one, that file's upload says what is wrong and the others go through.
                return none
            } catch (e: Exception) {
                if (body.complete) unsure = true // all of it went out: it may have been stored
                null
            }
            if (answer != null) return answer
        }
        return if (unsure) landed(files, started) else none
    }

    /**
     * The request body of [uploadBatch], streamed: the files are read while they are sent, never all in memory. Each
     * file must give exactly its declared size, else writing stops with a [SourceException].
     */
    private inner class BatchBody(val manifest: ByteArray, val files: List<BatchFile>, val onProgress: (Int, Long) -> Unit) : RequestBody() {
        /** Every byte was handed to the connection: the server may have stored the batch even if no answer comes. */
        @Volatile var complete = false
        override fun contentType() = binType
        override fun contentLength() = manifest.size + 1L + files.sumOf { it.size }
        override fun isOneShot() = true
        override fun writeTo(sink: okio.BufferedSink) {
            sink.write(manifest)
            sink.writeByte('\n'.code)
            val buf = ByteArray(64 * 1024)
            var sent = 0L
            for ((i, f) in files.withIndex()) {
                onProgress(i, sent)
                reading(f.open).use { input ->
                    var left = f.size
                    while (left > 0) {
                        val n = reading { input.read(buf, 0, minOf(buf.size.toLong(), left).toInt()) }
                        if (n < 0) throw SourceException("File ended before the declared size")
                        sink.write(buf, 0, n)
                        left -= n
                        sent += n
                        onProgress(i, sent)
                    }
                    // A size that is out of date (a photo edited in place) would store the file cut short.
                    if (reading { input.read() } >= 0) throw SourceException("File is longer than its declared size")
                }
            }
            sink.flush()
            complete = true
        }
    }

    /**
     * After a batch whose answer was still lost after its retries: which of its files the server stored. A batch is stored in one transaction,
     * so its files are in their folders now with a time from after the request began, or none of them is. Files not
     * found (also ones the server refused on their own) are null: they go one by one. When the folders can't be
     * read either, all are null (a duplicate "name (2)" is better than a lost file).
     */
    suspend fun landed(files: List<BatchFile>, started: Long): List<BatchResult?> {
        val out = arrayOfNulls<BatchResult>(files.size)
        for (parentId in files.map { it.parentId }.distinct()) {
            var attempt = 0
            val (listing, serverNow) = run {
                while (true) {
                    try {
                        return@run execute(http.newCall(Request.Builder().url(url("/api/nodes/$parentId")).build())) { res ->
                            if (!res.isSuccessful) throw ApiException(res.code, "HTTP ${res.code}")
                            decode<NodeListing>(res.body.string()) to (res.headers.getDate("Date")?.time ?: System.currentTimeMillis())
                        }
                    } catch (e: Exception) {
                        if (e is kotlinx.coroutines.CancellationException) throw e
                        if (++attempt > 3) return out.toList()
                        delay(2000L shl attempt)
                    }
                }
                @Suppress("UNREACHABLE_CODE")
                error("unreachable")
            }
            // The server's clock when the batch began (its Date header is whole seconds, hence the margin).
            val since = serverNow - (System.currentTimeMillis() - started) - 2000
            val fresh = listing.children.orEmpty().filter { n ->
                !n.isDir && (runCatching { java.time.Instant.parse(n.mtime).toEpochMilli() }.getOrNull() ?: 0) >= since
            }.toMutableList()
            for ((i, f) in files.withIndex()) {
                if (f.parentId != parentId) continue
                val name = java.text.Normalizer.normalize(f.name, java.text.Normalizer.Form.NFC)
                val dot = name.lastIndexOf('.')
                val (base, ext) = if (dot > 0) name.substring(0, dot) to name.substring(dot) else name to ""
                val renamed = Regex(Regex.escape(base) + " \\(\\d+\\)" + Regex.escape(ext))
                val hit = fresh.firstOrNull { it.size == f.size && (it.name == name || (f.keepBoth && renamed.matches(it.name))) } ?: continue
                fresh.remove(hit)
                out[i] = BatchResult(node = hit)
            }
        }
        return out.toList()
    }

    /** Failures of reading the file itself become a [SourceException]: callers tell them from network failures. */
    private inline fun <T> reading(block: () -> T): T =
        try { block() } catch (e: SourceException) { throw e } catch (e: IOException) { throw SourceException(e.message ?: "Cannot read the file").apply { initCause(e) } }

    private suspend fun uploadChunks(sessionId: String, chunkSize: Long, start: Long, size: Long, open: () -> InputStream, onProgress: (Long) -> Unit, onLastChunk: () -> Unit = {}): Long {
        // The server's own answer (said), so not one that passes by itself.
        if (chunkSize <= 0) throw ApiException(500, "The server's answer to this upload makes no sense", said = true)
        var offset = start
        return withContext(Dispatchers.IO) {
            reading(open).use { input ->
                reading {
                    var skip = offset
                    while (skip > 0) {
                        val k = input.skip(skip)
                        if (k <= 0) { if (input.read() < 0) throw SourceException("File ended before the declared size") else skip-- } else skip -= k
                    }
                }
                val buf = ByteArray(minOf(chunkSize, CHUNK_MAX).toInt())
                while (true) {
                    // Never past the declared size: a file that grew since its size was taken (a photo edited in
                    // place) sent a last chunk longer than the upload, which the server refused (400).
                    val want = minOf(buf.size.toLong(), size - offset).coerceAtLeast(0).toInt()
                    var n = 0
                    reading {
                        while (n < want) {
                            val r = input.read(buf, n, want - n)
                            if (r < 0) break
                            n += r
                        }
                        // All of it read and still more there: stored, the file would be cut short (same as a batch).
                        if (offset + n >= size && input.read() >= 0) throw SourceException("File is longer than its declared size")
                    }
                    // From here the server may store the file even if this request is stopped (see Uploads.storedAlready).
                    if (offset + n >= size) onLastChunk()
                    val result = putChunk(sessionId, buf, n, offset, size)
                    if (!result.done) {
                        if (n == 0) throw SourceException("File ended before the declared size")
                        // It took the piece but does not count it: sent on, the same would go out for ever, or the file
                        // would arrive with a gap (it is read from front to back).
                        if (result.received != offset + n) throw ApiException(500, "The server's answer to this upload makes no sense", said = true)
                    }
                    offset = result.received
                    onProgress(offset)
                    if (result.done) return@withContext result.node?.id ?: 0L
                }
                @Suppress("UNREACHABLE_CODE")
                error("unreachable")
            }
        }
    }

    /**
     * A failure that passes by itself: the connection, a server that is starting or busy with this very upload, or an
     * answer that is not Cloudy's own (a proxy, a Wi-Fi sign-in page). Not a proxy's 413: it takes no request of that size.
     */
    fun passes(e: Exception) = when (e) {
        is SourceException -> false
        is IOException -> true
        is ApiException -> e.status in setOf(502, 503, 504) || (e.status == 409 && e.message in RETRY_409) || (!e.said && e.status != 413)
        else -> false
    }

    /**
     * Sends one chunk, retrying transient failures. When an answer is lost the chunk may still have landed, so the
     * session's real position (`GET /api/uploads/:id`) decides whether to send it again or move on. Only network
     * errors, 502/503/504 and the two "try again" 409s are retried; any other 409 (e.g. "Target folder no longer
     * exists" after the last chunk) is a real failure.
     */
    private suspend fun putChunk(id: String, buf: ByteArray, n: Int, offset: Long, size: Long): ChunkResult {
        var attempt = 0
        var saw409 = false
        while (true) {
            try {
                return decode(send("PUT", "/api/uploads/$id", buf.toRequestBody(binType, 0, n), mapOf("Upload-Offset" to offset.toString()), client = uploadHttp))
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                val transient = e is IOException || (e is ApiException && e.status in setOf(502, 503, 504))
                val retry409 = e is ApiException && e.status == 409 && e.message in RETRY_409
                if (retry409) saw409 = true
                if (!(transient || retry409) || ++attempt > 5) throw e
                var status: UploadStatus? = null
                while (status == null) {
                    delay(1000L shl attempt.coerceAtMost(5))
                    try {
                        status = decode<UploadStatus>(send("GET", "/api/uploads/$id"))
                    } catch (g: ApiException) {
                        // Gone after the last chunk: it was stored, and its answer lost. Not after a 409, though: the
                        // server also drops the session when it refuses the finished file.
                        if (g.status == 404 && g.said && !saw409 && offset + n == size) return ChunkResult(size, true, null)
                        throw e
                    } catch (g: IOException) {
                        if (++attempt > 8) throw e // network still down: ask again (resending could not tell the difference)
                    }
                }
                when (status.received) {
                    offset -> continue // not received: send it again
                    offset + n -> return ChunkResult(status.received, status.received >= size, null)
                    else -> throw e
                }
            }
        }
    }
}
