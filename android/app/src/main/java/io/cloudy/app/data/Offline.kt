package io.cloudy.app.data

import android.content.Context
import androidx.compose.runtime.mutableStateOf
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File

/**
 * Keeps pinned files and folders on the device.
 * Layout under filesDir/offline:
 *   files/<nodeId>/<name>     downloaded content
 *   dirs/<nodeId>.json        cached folder listing (for browsing without network)
 *   state.json                pinned ids + etag and details of each downloaded file (to open it offline)
 *   tmp/<nodeId>/<name>       a new version while it downloads
 *   old/<nodeId>/<name>       the previous version while the new one is put in its place (see [commit])
 * Disk work runs on Dispatchers.IO, one change at a time ([lock]); the getters only read the in-memory state.
 * `nodes` holds, for a file, the version whose bytes are on the device (written only when they are), so a refresh
 * that fails half-way never hides the last good copy. [account]: the signed-in user's id, to check that a "not
 * found" came from the server these copies belong to.
 */
class Offline(context: Context, private val api: Api, private val account: () -> String? = { null }) {
    private val root = File(context.filesDir, "offline")
    private val json = Json { ignoreUnknownKeys = true }

    @kotlinx.serialization.Serializable
    private data class State(
        val pinned: Set<Long> = emptySet(),
        val etags: Map<Long, String> = emptyMap(),
        val nodes: Map<Long, FileNode> = emptyMap(),
    )

    private val stateFile = File(root, "state.json")
    /** The pinned ids once more, as Compose state: lists showing the "available offline" mark redraw when they change. */
    private val pinnedSeen = mutableStateOf<Set<Long>>(emptySet())
    @Volatile private var state: State = State()
        set(v) { field = v; pinnedSeen.value = v.pinned }
    private val stateLock = Any()
    private val lock = Mutex()
    // state.json grows with the pinned folders (thousands of files), so it is no longer read on the UI thread while
    // the app starts. Until it is loaded nothing counts as offline; [ready] waits for it.
    private val loading = CoroutineScope(Dispatchers.IO).launch {
        recoverReplaced()
        runCatching { json.decodeFromString<State>(stateFile.readText()) }.getOrNull()?.let { read -> update { read } }
    }

    /**
     * A stop between moving the previous version aside and putting the new one in place (see [commit]) leaves the
     * previous one in old/: it goes back, since the saved state still names it. Anything else there is finished.
     */
    private fun recoverReplaced() {
        File(root, "old").listFiles()?.forEach { o ->
            val dir = File(root, "files/${o.name}")
            if (!dir.exists()) { dir.parentFile?.mkdirs(); o.renameTo(dir) }
        }
        File(root, "old").deleteRecursively()
    }

    /** Changes the state in one step: pinning and unpinning don't wait for a running download, and nothing is lost. */
    private fun update(change: (State) -> State) = synchronized(stateLock) { state = change(state) }

    /** Written next to the file and renamed: a stop in the middle of writing can't leave half a file (and no pins). */
    private fun save() {
        root.mkdirs()
        val tmp = File(root, "state.json.tmp")
        tmp.writeText(json.encodeToString(state))
        if (!tmp.renameTo(stateFile)) stateFile.writeText(tmp.readText())
    }

    /** Returns once the saved state is in memory. */
    suspend fun ready() = loading.join()

    fun isPinned(id: Long) = id in pinnedSeen.value
    /** The pinned ids as Compose state: a screen that reads it redraws (and can reload) when pins come or go. */
    val pinnedNow: Set<Long> get() = pinnedSeen.value
    val pinned: Set<Long> get() = state.pinned

    // The in-memory check comes first, so files that aren't offline never touch the disk (called while drawing lists).
    fun localFile(node: FileNode): File? =
        if (state.etags[node.id] != node.etag) null else File(root, "files/${node.id}/${SafeName.segment(node.name)}").takeIf { it.exists() }

    /** The node as last seen online, if its content is on the device: lets the app open it without network. */
    fun savedNode(id: Long): FileNode? {
        val n = state.nodes[id] ?: return null
        if (localFile(n) != null) return n
        // Saved by an older version of the app, which noted a refresh's new version before its download had worked:
        // the bytes on the device are the version in `etags`.
        val kept = state.etags[id]?.let { n.copy(etag = it) } ?: return null
        return kept.takeIf { localFile(it) != null }
    }

    /**
     * A pinned file or folder as last seen online, when it can be opened without network: a file with its content
     * here, a folder with its saved listing. Reads the disk (folders): call it off the UI thread.
     */
    fun savedItem(id: Long): FileNode? = state.nodes[id]?.let { if (it.isDir) it.takeIf { hasCachedListing(id) } else savedNode(id) }

    fun hasCachedListing(id: Long): Boolean = File(root, "dirs/$id.json").exists()

    fun cachedListing(id: Long): NodeListing? =
        runCatching { json.decodeFromString<NodeListing>(File(root, "dirs/$id.json").readText()) }.getOrNull()

    /**
     * Held while saved listings are written or removed. Not [lock]: a screen that loaded a folder would wait for every
     * download of a running sync.
     */
    private val listings = Any()

    /** A folder was loaded: when it is one of those kept for offline browsing, its saved listing follows. */
    fun cacheListing(listing: NodeListing) = synchronized(listings) { if (hasCachedListing(listing.node.id)) writeListing(listing) }

    /** Written next to the file and renamed: a stop in the middle of writing leaves the previous listing. */
    private fun writeListing(listing: NodeListing) = synchronized(listings) {
        val file = File(root, "dirs/${listing.node.id}.json")
        file.parentFile?.mkdirs()
        val tmp = File(root, "dirs/${listing.node.id}.json.tmp")
        try {
            tmp.writeText(json.encodeToString(listing))
            if (!tmp.renameTo(file)) throw java.io.IOException("Could not save ${shownName(listing.node.name)}")
        } finally {
            tmp.delete() // still there only when it failed
        }
    }

    suspend fun pin(node: FileNode) {
        ready()
        update { it.copy(pinned = it.pinned + node.id) } // marked at once, also while another download is running
        io { save() }
        sync()
    }

    suspend fun unpin(id: Long) {
        ready()
        update { it.copy(pinned = it.pinned - id) } // at once: a running download of it stops at its next file
        io {
            save()
            cleanup()
        }
    }

    private suspend fun <T> io(block: suspend () -> T): T = withContext(Dispatchers.IO) {
        ready()
        lock.withLock { block() }
    }

    /** Downloads everything pinned that changed on the server. Returns the number of files fetched. */
    suspend fun sync(onProgress: (String) -> Unit = {}): Int = io {
        var fetched = 0
        val keep = mutableSetOf<Long>()
        // False once the server refused something for a reason other than "gone" (a proxy's 502 while the server
        // restarts, a 500): what is on the server is then not known, and nothing is removed from the device this
        // time. Every copy that was not reached used to be deleted, so one bad answer emptied a pinned folder.
        var complete = true
        // "Not found" costs a pin or a copy only once the server shows it is the one answering for this account
        // (see [confirmGone]): a reverse proxy that says 404 for every address used to empty everything kept offline.
        val gone = mutableSetOf<Long>()
        var sawGone = false
        // What has been downloaded is written down every few seconds and when the run is cut short. It used to be
        // saved only at the very end, so after a stop (the background job's time limit, the app closed) every file
        // was downloaded again.
        var savedAt = System.nanoTime()
        fun fetchedOne(name: String) {
            fetched++
            onProgress(name)
            if (System.nanoTime() - savedAt > 5_000_000_000L) { save(); savedAt = System.nanoTime() }
        }
        /**
         * One item; a failure skips only that item, so one bad file no longer stops the files after it. That includes
         * a download cut off half-way (it used to end the whole run); only "the server can't be reached" ends it.
         */
        suspend fun each(block: suspend () -> Unit) {
            try {
                block()
            } catch (e: ApiException) {
                // Deleted since the listing: its copy goes with the clean-up (after [confirmGone]).
                if (isGone(e)) sawGone = true else complete = false
            } catch (e: java.io.IOException) {
                if (unreachable(e)) throw e
                complete = false
            }
        }
        /** [pin]: the pinned item this belongs to. */
        suspend fun visit(id: Long, pin: Long) {
            val listing = api.node(id)
            val n = listing.node
            keep += n.id
            if (n.isDir) {
                update { it.copy(nodes = it.nodes + (n.id to n)) }
                writeListing(listing)
                for (c in listing.children.orEmpty()) {
                    // Unpinned meanwhile: leave the rest of it (this run then removes nothing; the next one tidies up).
                    if (pin !in state.pinned) { complete = false; return }
                    each { if (c.isDir) visit(c.id, pin) else if (fetchFile(c, keep) != null) fetchedOne(c.name) }
                }
            } else if (fetchFile(n, keep) != null) {
                fetchedOne(n.name)
            }
        }
        val pins = state.pinned
        try {
            for (id in pins) {
                if (id !in state.pinned) continue // unpinned while the ones before it were fetched
                try {
                    visit(id, id)
                } catch (e: ApiException) {
                    if (isGone(e)) gone += id else complete = false
                } catch (e: java.io.IOException) {
                    if (unreachable(e)) throw e
                    complete = false
                }
            }
            if (sawGone || gone.isNotEmpty()) {
                if (confirmGone()) update { it.copy(pinned = it.pinned - gone) } else complete = false
            }
        } finally {
            save() // also when cancelled or the connection is lost
        }
        if (complete) cleanup(keep, pins)
        fetched
    }

    /** No connection to the server at all: the rest of the run would fail the same way. */
    private fun unreachable(e: java.io.IOException) =
        e is java.net.UnknownHostException || e is java.net.ConnectException || e is java.net.NoRouteToHostException ||
            e is java.net.SocketTimeoutException || e is javax.net.ssl.SSLException

    /** "Not found" in the server's own words. A 404 from whatever else answers at the address is no such thing. */
    private fun isGone(e: ApiException) = e.status == 404 && e.said

    /** The server answers for the signed-in account: its "not found" can be believed. */
    private suspend fun confirmGone(): Boolean {
        val want = account() ?: return false
        return try {
            api.me().id == want
        } catch (e: ApiException) {
            false
        } catch (e: kotlinx.serialization.SerializationException) {
            false
        }
    }

    private suspend fun fetchFile(n: FileNode, keep: MutableSet<Long>): File? {
        keep += n.id
        if (localFile(n) != null) {
            update { it.copy(nodes = it.nodes + (n.id to n)) }
            return null
        }
        // The new version goes to a side folder first: if the download fails (network lost), the previous copy
        // stays, and so does its entry in `nodes`, so it can still be opened offline.
        val tmp = File(root, "tmp/${n.id}")
        tmp.deleteRecursively()
        val file = File(tmp, SafeName.segment(n.name))
        api.download(n.id, file)
        // Whatever answers 200 at the address (a Wi-Fi's sign-in page) is not the file unless it has its length.
        if (file.length() != n.size) {
            tmp.deleteRecursively()
            throw ApiException(502, "Download failed (HTTP 502)")
        }
        return commit(n, tmp)
    }

    /**
     * Puts the complete new version in `tmp` in place of the previous one, then notes it. The previous one is moved
     * aside first and removed only after the new one is in place; a stop in between is undone at the next start
     * ([recoverReplaced]). [persist]: save the state before the previous version goes (a sync saves every few
     * seconds instead: state.json can be large).
     */
    private fun commit(n: FileNode, tmp: File, persist: Boolean = false): File {
        val dir = File(root, "files/${n.id}")
        val old = File(root, "old/${n.id}")
        old.deleteRecursively()
        dir.parentFile?.mkdirs()
        if (dir.exists()) {
            old.parentFile?.mkdirs()
            if (!dir.renameTo(old)) throw java.io.IOException("Could not save ${shownName(n.name)}")
        }
        if (!tmp.renameTo(dir)) {
            old.renameTo(dir) // the previous version back
            throw java.io.IOException("Could not save ${shownName(n.name)}")
        }
        update { it.copy(etags = it.etags + (n.id to n.etag), nodes = it.nodes + (n.id to n)) }
        if (persist) save()
        old.deleteRecursively()
        return File(dir, SafeName.segment(n.name))
    }

    /**
     * The text editor saved [bytes] as [saved] on the server: a file kept on the device gets these bytes at once,
     * so reopening it without a connection shows the edit (it used to show the version before it until the next
     * sync). Files that are not kept offline are left alone.
     */
    suspend fun savedEdit(saved: FileNode, bytes: ByteArray) {
        ready()
        if (state.etags[saved.id] == null) return
        io {
            if (state.etags[saved.id] == null) return@io // unpinned meanwhile
            val tmp = File(root, "tmp/${saved.id}")
            tmp.deleteRecursively()
            tmp.mkdirs()
            File(tmp, SafeName.segment(saved.name)).writeBytes(bytes)
            commit(saved, tmp, persist = true)
        }
    }

    /**
     * Deletes content no longer reachable from a pinned item. [keep]: what a sync of [seen] (the pins it began with)
     * found; something pinned since was not looked at, so then nothing goes: its own sync tidies up.
     */
    private fun cleanup(keep: Set<Long>? = null, seen: Set<Long> = emptySet()) {
        val live = keep ?: return run {
            if (state.pinned.isEmpty()) {
                File(root, "files").deleteRecursively()
                synchronized(listings) { File(root, "dirs").deleteRecursively() }
                update { if (it.pinned.isEmpty()) State() else it } // something pinned meanwhile keeps its pin
                save()
            }
        }
        var tidy = false
        update {
            tidy = seen.containsAll(it.pinned)
            if (tidy) it.copy(etags = it.etags.filterKeys { id -> id in live }, nodes = it.nodes.filterKeys { id -> id in live }) else it
        }
        if (!tidy) return
        File(root, "tmp").deleteRecursively() // downloads that were interrupted
        File(root, "old").deleteRecursively()
        File(root, "files").listFiles()?.forEach { f -> if (f.name.toLongOrNull() !in live) f.deleteRecursively() }
        synchronized(listings) { File(root, "dirs").listFiles()?.forEach { f -> if (f.nameWithoutExtension.toLongOrNull() !in live) f.delete() } }
        save()
    }

    /** Removes every offline copy and listing (the account was deleted). */
    suspend fun clearAll() = io {
        synchronized(listings) { root.deleteRecursively() }
        update { State() }
    }

    /** Walks the whole offline folder: call from a background thread. */
    fun usedBytes(): Long = File(root, "files").walkBottomUp().filter { it.isFile }.sumOf { it.length() }
}
