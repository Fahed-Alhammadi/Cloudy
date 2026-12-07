package io.cloudy.app.ui

import android.content.Context
import android.graphics.Bitmap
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
import java.util.concurrent.ConcurrentHashMap

/**
 * Pictures of videos for the lists and grids. The server makes thumbnails of pictures and PDFs only, so the app takes
 * a frame itself (Android's MediaMetadataRetriever, no extra library): from the copy kept for offline use when there
 * is one, else from the server, which answers byte ranges, so only the parts needed for one frame are fetched — and
 * that only on Wi-Fi or another unmetered network, never on mobile data. Frames are kept in the cache
 * (`video-frames/<id>-<etag>.jpg`, ≤ 480 px); a video without a usable frame gets a `.none` mark and its icon.
 */
object VideoFrames {
    /** Two at a time: a grid of videos asks for all of them at once. */
    private val gate = Semaphore(2)
    /** Videos the server could not give a frame of in this run (the network, a format Android can't read): not asked again. */
    private val failedRemote = ConcurrentHashMap.newKeySet<String>()

    private fun dir(context: Context) = File(context.cacheDir, "video-frames")

    /** The frame already in the cache, if there is one (no work, no waiting). */
    fun cached(context: Context, node: FileNode): File? = File(dir(context), key(node) + ".jpg").takeIf { it.exists() }

    private fun key(node: FileNode) = "${node.id}-${SafeName.etag(node.etag)}"

    /** A frame of [node] as a JPEG file, or null (none can be had now). Never on the main thread. */
    suspend fun frame(context: Context, node: FileNode): File? = withContext(Dispatchers.IO) {
        val d = dir(context)
        val key = key(node)
        val file = File(d, "$key.jpg")
        val none = File(d, "$key.none")
        if (file.exists()) return@withContext file
        if (none.exists() || key in failedRemote) return@withContext null
        val local = Services.offline.localFile(node)
        val token = Services.session.token
        if (local == null && (token == null || metered(context))) return@withContext null
        gate.withPermit {
            val mmr = MediaMetadataRetriever()
            try {
                if (local != null) mmr.setDataSource(local.path)
                else mmr.setDataSource(Services.api.downloadUrl(node.id, inline = true), mapOf("Authorization" to "Bearer $token"))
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
                if (tmp.renameTo(file)) file else null
            } catch (e: Exception) {
                if (local != null) { d.mkdirs(); runCatching { none.createNewFile() } } else failedRemote += key
                null
            } finally {
                runCatching { mmr.release() }
            }
        }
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
