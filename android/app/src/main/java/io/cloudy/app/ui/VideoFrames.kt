package io.cloudy.app.ui

import android.content.Context
import android.graphics.Bitmap
import android.media.MediaDataSource
import android.media.MediaMetadataRetriever
import android.net.ConnectivityManager
import android.os.Build
import io.cloudy.app.Services
import io.cloudy.app.data.FileNode
import io.cloudy.app.data.SafeName
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import okhttp3.Request

/**
 * Pictures of videos for the lists and grids. The server makes thumbnails of pictures and PDFs only, so the app takes
 * a frame itself (Android's MediaMetadataRetriever, no extra library): from the copy kept for offline use when there
 * is one, else from the server, which answers byte ranges, so only the parts needed for one frame are fetched — and
 * that only on Wi-Fi or another unmetered network, never on mobile data. Frames are kept in the cache
 * (`video-frames/<id>-<etag>.jpg`, ≤ 480 px, [MAX_BYTES] in all, the oldest go first); a video without a usable frame
 * gets a `.none` mark and its icon.
 */
object VideoFrames {
    /** Two at a time: a grid of videos asks for all of them at once. */
    private val gate = Semaphore(2)
    /** Videos the server could not give a frame of in this run (the network, a format Android can't read): not asked again. */
    private val failedRemote = ConcurrentHashMap.newKeySet<String>()

    /** Frames found or made in this run, by key: [cached] answers from memory (no disk on the main thread). */
    private val known = ConcurrentHashMap<String, File>()
    private const val MAX_BYTES = 100L * 1024 * 1024
    private val written = AtomicInteger()

    private fun dir(context: Context) = File(context.cacheDir, "video-frames")

    /** The frame already found in this run, if there is one (no work, no waiting, no disk). */
    @Suppress("UNUSED_PARAMETER")
    fun cached(context: Context, node: FileNode): File? = known[key(node)]

    private fun key(node: FileNode) = "${node.id}-${SafeName.etag(node.etag)}"

    /** A frame of [node] as a JPEG file, or null (none can be had now). Never on the main thread. */
    suspend fun frame(context: Context, node: FileNode): File? = withContext(Dispatchers.IO) {
        val d = dir(context)
        val key = key(node)
        val file = File(d, "$key.jpg")
        val none = File(d, "$key.none")
        if (file.exists()) { known[key] = file; return@withContext file }
        if (none.exists() || key in failedRemote) return@withContext null
        val local = Services.offline.localFile(node)
        val token = Services.session.token
        if (local == null && (token == null || metered(context))) return@withContext null
        gate.withPermit {
            val mmr = MediaMetadataRetriever()
            try {
                if (local != null) mmr.setDataSource(local.path)
                // Read through the app's own HTTP client, not setDataSource(url, headers): Android's player follows
                // redirects to any host and sent our sign-in along; OkHttp drops it when a redirect leaves the server.
                else mmr.setDataSource(RangeSource(Services.api.downloadUrl(node.id, inline = true)))
                // A second in (the first frame is often black); short clips fall back to their start.
                val at = 1_000_000L
                val frame = if (Build.VERSION.SDK_INT >= 27) mmr.getScaledFrameAtTime(at, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, 480, 480)
                else mmr.getFrameAtTime(at, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)?.let { scaled(it) }
                if (frame == null) {
                    if (local != null) { d.mkdirs(); none.createNewFile() } else failedRemote += key
                    return@withPermit null
                }
                d.mkdirs()
                // Old frames of this video (an earlier version) go.
                d.listFiles()?.filter { it.name.startsWith("${node.id}-") }?.forEach { it.delete() }
                val tmp = File(d, "$key.tmp")
                tmp.outputStream().use { frame.compress(Bitmap.CompressFormat.JPEG, 82, it) }
                frame.recycle()
                if (tmp.renameTo(file)) { known[key] = file; if (written.getAndIncrement() % 20 == 0) prune(d); file } else null
            } catch (e: Exception) {
                if (local != null) { d.mkdirs(); runCatching { none.createNewFile() } } else failedRemote += key
                null
            } finally {
                runCatching { mmr.release() }
            }
        }
    }

    /** Keeps the folder under [MAX_BYTES]: the oldest frames go first (down to three quarters of it). */
    private fun prune(d: File) {
        val files = d.listFiles()?.filter { it.isFile } ?: return
        var total = files.sumOf { it.length() }
        if (total <= MAX_BYTES) return
        for (f in files.sortedBy { it.lastModified() }) {
            if (total <= MAX_BYTES * 3 / 4) break
            val n = f.length()
            if (f.delete()) { total -= n; known.values.remove(f) }
        }
    }

    /**
     * A video on the server read in pieces with range requests, as MediaMetadataRetriever asks for them (a frame needs
     * the file's index and a few hundred KB around one second in, not the whole video). Called on the retriever's
     * thread, which waits for each piece.
     */
    private class RangeSource(private val url: String) : MediaDataSource() {
        private val block = 256 * 1024
        /** The pieces read so far, the least recently used dropped beyond 16 (4 MB). */
        private val blocks = object : LinkedHashMap<Long, ByteArray>(16, 0.75f, true) {
            override fun removeEldestEntry(eldest: MutableMap.MutableEntry<Long, ByteArray>?) = size > 16
        }
        private var total = -1L

        @Synchronized override fun getSize(): Long {
            if (total < 0) piece(0)
            return total
        }

        @Synchronized override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
            if (total < 0) piece(0)
            if (position >= total) return -1
            var done = 0
            while (done < size && position + done < total) {
                val at = position + done
                val start = at / block * block
                val data = piece(start)
                val from = (at - start).toInt()
                if (from >= data.size) break
                val n = minOf(size - done, data.size - from)
                System.arraycopy(data, from, buffer, offset + done, n)
                done += n
            }
            return if (done == 0) -1 else done
        }

        private fun piece(start: Long): ByteArray {
            blocks[start]?.let { return it }
            val req = Request.Builder().url(url).header("Range", "bytes=$start-${start + block - 1}").build()
            Services.api.http.newCall(req).execute().use { res ->
                // Without byte ranges the whole video would come: not worth it for a picture.
                if (res.code != 206) throw IOException("No byte ranges (HTTP ${res.code})")
                val length = res.header("Content-Range")?.substringAfterLast('/')?.toLongOrNull() ?: throw IOException("No length")
                total = length
                val data = res.body.bytes()
                blocks[start] = data
                return data
            }
        }

        override fun close() { blocks.clear() }
    }

    private fun scaled(b: Bitmap): Bitmap {
        val side = maxOf(b.width, b.height)
        if (side <= 480) return b
        val f = 480f / side
        return Bitmap.createScaledBitmap(b, (b.width * f).toInt().coerceAtLeast(1), (b.height * f).toInt().coerceAtLeast(1), true).also { if (it !== b) b.recycle() }
    }

    private fun metered(context: Context) =
        (context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager)?.isActiveNetworkMetered ?: true
}
