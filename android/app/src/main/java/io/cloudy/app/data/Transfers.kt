package io.cloudy.app.data

import android.os.SystemClock
import android.webkit.MimeTypeMap
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.withContext

/**
 * One upload or download the app does or did while it is running (kept in memory only: after the app is closed the
 * list starts empty). The code that moves the bytes fills it in; the Transfers screen only shows it and calls the
 * controls the owner offers ([pause], [resume], [cancel], [retry]: null = not possible for this one right now).
 */
class Transfer(val upload: Boolean, name: String, private val knownMime: String?, /** The folder it goes to (uploads). */ val folder: String?) {
    enum class Status { WAITING, ACTIVE, PAUSED, FAILED, CANCELLED, DONE }

    val id = next++
    var name by mutableStateOf(name)
    /** Its type for the icon: as given, else from the name's extension (the name can still change, see [name]). */
    val mime: String get() = knownMime?.takeIf { it.isNotEmpty() } ?: guessMime(name)
    /** -1: not known yet. */
    var size by mutableLongStateOf(-1L)
    var sent by mutableLongStateOf(0L)
    /** Bytes a second over the last moments; 0 = not known yet. */
    var rate by mutableLongStateOf(0L)
    var status by mutableStateOf(Status.WAITING)
    var error by mutableStateOf<String?>(null)
    /** When it ended (done, failed, cancelled), System.currentTimeMillis(). */
    var endedAt by mutableLongStateOf(0L)

    var pause by mutableStateOf<(() -> Unit)?>(null)
    var resume by mutableStateOf<(() -> Unit)?>(null)
    var cancel by mutableStateOf<(() -> Unit)?>(null)
    var retry by mutableStateOf<(() -> Unit)?>(null)
    /** Called when the entry leaves the list (Clear, or removing a failed one): e.g. deletes a copy kept for Retry. */
    var onForget: (() -> Unit)? = null
    /** An upload's note on disk ([KeptUpload.id]), and what to do with it once the server has the file or it was cancelled. */
    @Volatile var kept: String? = null
    var onOver: (() -> Unit)? = null
    /** The server ended the sign-in while it was open: its note and copy stay for the next one. */
    @Volatile var left = false
    /** It failed only for want of a connection: tried again by itself ([io.cloudy.app.work.UploadWorker]). */
    var again = false

    /** The job moving this file's bytes, while it runs on its own (so it can be stopped without stopping others). */
    @Volatile internal var job: Job? = null
    /** When bytes last moved (SystemClock.elapsedRealtime()): a speed older than a few seconds is no longer true. */
    @Volatile var lastProgressAt = 0L
        private set
    @Volatile private var markAt = 0L
    @Volatile private var markSent = 0L

    val ended get() = status == Status.DONE || status == Status.FAILED || status == Status.CANCELLED

    fun started() {
        status = Status.ACTIVE; error = null; rate = 0
        markAt = SystemClock.elapsedRealtime(); markSent = sent; lastProgressAt = markAt
    }

    /** [now] bytes of [size] have gone; the speed is worked out from it every half second. */
    fun progress(now: Long) {
        sent = now
        val t = SystemClock.elapsedRealtime()
        lastProgressAt = t
        val dt = t - markAt
        if (dt >= 500) {
            val r = (now - markSent).coerceAtLeast(0) * 1000 / dt
            rate = if (rate == 0L) r else (rate * 2 + r) / 3
            markAt = t; markSent = now
        }
    }

    fun done() {
        if (size >= 0) sent = size
        end(Status.DONE)
    }

    fun failed(why: String?) { error = why; end(Status.FAILED) }

    fun end(s: Status) {
        status = s; rate = 0; endedAt = System.currentTimeMillis()
        pause = null; resume = null; cancel = null
        if (s != Status.FAILED) { retry = null; onOver?.invoke() }
    }

    private companion object {
        var next = 1L
        fun guessMime(name: String) =
            MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase()) ?: ""
    }
}

/** The uploads and downloads of this run of the app (see [Transfer]); newest first. Changed on the main thread only. */
object Transfers {
    val all = mutableStateListOf<Transfer>()

    /** Finished entries kept at most; older ones are dropped. */
    private const val KEEP = 200

    fun add(t: Transfer): Transfer = addAll(listOf(t))[0]

    /** Adds [list] on top, in its own order (the files of one upload as they were picked). */
    fun addAll(list: List<Transfer>): List<Transfer> {
        all.addAll(0, list)
        val ended = all.filter { it.ended }
        if (ended.size > KEEP) ended.drop(KEEP).forEach { forget(it) }
        return list
    }

    fun forget(t: Transfer) {
        all.remove(t)
        t.onForget?.invoke()
        t.onForget = null
    }

    /** Takes the finished ones (done or cancelled) off the list. Failed ones stay until retried or removed. */
    fun clearCompleted() = all.filter { it.status == Transfer.Status.DONE || it.status == Transfer.Status.CANCELLED }.forEach { forget(it) }

    /**
     * Runs [block] (a download) as a transfer of its own, which the Transfers screen shows and can cancel. A cancel
     * from there ends [block] with a [CancellationException] that is passed on, like any other cancel.
     */
    suspend fun <T> download(name: String, mime: String?, size: Long, block: suspend (onProgress: (Long) -> Unit) -> T): T {
        val t = withContext(kotlinx.coroutines.Dispatchers.Main) { add(Transfer(upload = false, name, mime, null)) }
        t.size = size
        t.started()
        val job = Job(currentCoroutineContext()[Job])
        t.job = job
        t.cancel = { t.end(Transfer.Status.CANCELLED); job.cancel() }
        try {
            val r = withContext(job) { block { t.progress(it) } }
            t.done()
            return r
        } catch (e: Throwable) {
            if (e is CancellationException) { if (!t.ended) t.end(Transfer.Status.CANCELLED) }
            else t.failed(e.message)
            throw e
        } finally {
            job.complete()
            t.job = null
        }
    }
}
