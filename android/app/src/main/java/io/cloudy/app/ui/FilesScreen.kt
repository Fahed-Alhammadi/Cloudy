package io.cloudy.app.ui

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.webkit.MimeTypeMap
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.Crossfade
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyItemScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.DriveFileMove
import androidx.compose.material.icons.automirrored.outlined.Logout
import androidx.compose.material.icons.automirrored.outlined.NoteAdd
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.automirrored.outlined.Send
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.outlined.CheckBox
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.CreateNewFolder
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.DocumentScanner
import androidx.compose.material.icons.outlined.DriveFolderUpload
import androidx.compose.material.icons.outlined.Download
import androidx.compose.material.icons.outlined.DownloadForOffline
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.FileUpload
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.FolderOpen
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.HistoryToggleOff
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.People
import androidx.compose.material.icons.outlined.PhotoLibrary
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.SelectAll
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material.icons.outlined.Star
import androidx.compose.material.icons.outlined.StarOutline
import androidx.compose.material.icons.outlined.SwapVert
import androidx.compose.material.icons.outlined.UploadFile
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.FloatingActionButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import io.cloudy.app.R
import io.cloudy.app.Services
import io.cloudy.app.data.ApiException
import io.cloudy.app.data.BatchFile
import io.cloudy.app.data.BatchPlan
import io.cloudy.app.data.Connection
import io.cloudy.app.data.FileNode
import io.cloudy.app.data.KeptUpload
import io.cloudy.app.data.ListCache
import io.cloudy.app.data.Live
import io.cloudy.app.data.NodeListing
import io.cloudy.app.data.SafeName
import io.cloudy.app.data.Transfer
import io.cloudy.app.data.Transfers
import io.cloudy.app.data.shownName
import io.cloudy.app.ui.theme.CloudyTokens as T
import java.io.File
import java.io.IOException
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/** Upload progress shown above the file list. */
class UploadState {
    var name by mutableStateOf<String?>(null)
    var progress by mutableStateOf(0f)
    var remaining by mutableIntStateOf(0)
}

/**
 * The type to save [name] under with the system "Save" screen. Android adds the type's own extension to a name whose
 * extension it does not link to that type: "app.ini" saved as text/plain (the server's type for .ini, .conf, .log …)
 * became "app.ini.txt". So only the type Android itself links to the name's extension is given; for any other name
 * it gets plain bytes, which it never renames.
 */
fun saveType(name: String): String {
    val ext = name.substringAfterLast('.', "").lowercase()
    return ext.takeIf { it.isNotEmpty() && '/' !in it }?.let { MimeTypeMap.getSingleton().getMimeTypeFromExtension(it) }
        ?: "application/octet-stream"
}

fun queryName(context: Context, uri: Uri): Pair<String, Long> {
    var name: String? = null
    var size = -1L
    runCatching {
        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                c.getString(0)?.takeIf { it.isNotBlank() }?.let { name = it }
                if (!c.isNull(1)) size = c.getLong(1)
            }
        }
    }
    return uploadName(context, uri, name) to size
}

/**
 * The name to upload [uri] under: the app's own name for it ([given], DISPLAY_NAME) as it is. Without one, the last
 * part of its address, which can be "1000012345" or "image:1234": only the part after any "/" or ":" is kept, and it
 * gets the extension Android links to the content's type, so the file still opens elsewhere. A name the app gave is
 * never changed ("Makefile" stays "Makefile").
 */
fun uploadName(context: Context, uri: Uri, given: String?): String {
    given?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }
    val base = uri.lastPathSegment.orEmpty().substringAfterLast('/').substringAfterLast(':').trim().ifEmpty { "file" }
    if ('.' in base.drop(1)) return base
    val ext = runCatching { context.contentResolver.getType(uri) }.getOrNull()?.let { MimeTypeMap.getSingleton().getExtensionFromMimeType(it) }
    return if (ext.isNullOrEmpty()) base else "$base.$ext"
}

/**
 * One thing to upload. [name] replaces the item's own name (e.g. a scan saved under the name the user typed).
 * [copy]: its content, already copied into the app's cache (see [Uploads.startShared]); deleted once it is uploaded
 * or cancelled (kept while it failed or is paused, for Retry and Resume). [transfer]: its entry on the Transfers
 * screen; [ticket]: the transfer's ticket when this item was queued (paused, resumed or retried meanwhile = a newer
 * item carries it on, this one is skipped). [resumeId]: the server's upload session of a paused upload.
 */
class UploadItem(
    val uri: Uri, val name: String? = null, val copy: File? = null,
    val transfer: Transfer = Transfer(upload = true, name ?: uri.lastPathSegment?.substringAfterLast('/') ?: "file", null, null),
    val ticket: Int = 0, val resumeId: String? = null,
) {
    /** Still to be sent by this run: not paused, cancelled or handed to a newer run meanwhile. */
    val current get() = transfer.status == Transfer.Status.WAITING && Uploads.ticket(transfer) == ticket
}

/** An [UploadItem] with its name and size looked up ([size] -1: unknown). */
private class Prepared(val item: UploadItem, val name: String, val size: Long) {
    fun open(context: Context): java.io.InputStream = item.copy?.inputStream()
        ?: context.contentResolver.openInputStream(item.uri) ?: throw IOException(context.getString(R.string.cannot_read, shownName(name)))
}

private suspend fun prepare(context: Context, item: UploadItem): Prepared {
    val uri = item.uri
    // Content-provider queries can take seconds (cloud-backed pickers): never on the UI thread.
    val (queried, knownSize) = try {
        withContext(Dispatchers.IO) { item.copy?.let { (item.name ?: uploadName(context, uri, null)) to it.length() } ?: queryName(context, uri) }
    } catch (e: Exception) { uploadName(context, uri, null) to -1L }
    return Prepared(item, item.name ?: queried, knownSize).also {
        item.transfer.name = it.name
        item.transfer.size = it.size
    }
}

/**
 * Uploads [items] into [parentId]; answers how many arrived. Small files go many in one request when the server
 * can take them so ([Api.uploadBatch], server 2.3+): one by one, each cost two requests, and a folder of a few hundred
 * small files took minutes. Bigger files, files of unknown size and anything a batch could not store go one by one.
 * Items paused or cancelled on the Transfers screen before their turn are skipped.
 */
suspend fun uploadUris(context: Context, parentId: Long, items: List<UploadItem>, state: UploadState): Int {
    var ok = 0
    val plan = Services.api.batchLimits()?.takeIf { items.size > 1 }?.let { BatchPlan(it) }
    val batch = ArrayList<Prepared>()
    var batching = true
    suspend fun flush() {
        if (batch.isEmpty()) return
        // Paused or cancelled while they waited for the batch: not sent.
        val files = batch.filter { it.item.current }
        state.remaining -= batch.size - files.size
        batch.clear()
        plan?.clear()
        // A batch that failed as a whole (an older server, the network) is not tried again in this run.
        if (files.size > 1 && batching && Services.api.batchLimits() != null) {
            val (stored, whole) = uploadBatch(context, parentId, files, state)
            ok += stored
            if (whole) batching = false
        } else {
            for (p in files) if (uploadOne(context, parentId, p, state)) ok++
        }
    }
    for (item in items) {
        if (!item.current) { state.remaining--; continue }
        val p = prepare(context, item)
        if (plan != null && p.size >= 0 && item.resumeId == null && plan.small(p.size)) {
            if (!plan.fits(p.name, p.size)) flush()
            plan.take(p.name, p.size)
            batch += p
        } else {
            flush() // in the order they were picked
            if (uploadOne(context, parentId, p, state)) ok++
        }
    }
    flush()
    if (state.remaining <= 0) state.name = null
    return ok
}

/**
 * One file on its own (chunked, resumable); failures are shown. It runs in a job of its own, so the Transfers screen
 * can pause it (the server keeps what arrived, and Resume goes on from there) or cancel it without stopping the rest.
 */
private suspend fun uploadOne(context: Context, parentId: Long, p: Prepared, state: UploadState): Boolean {
    val t = p.item.transfer
    if (!p.item.current) { state.remaining--; return false }
    var temp: File? = null
    var keepCopy = false // a failed or paused upload keeps its copy for Retry / Resume
    val name = p.name
    state.name = name
    state.progress = 0f
    t.started()
    val job = Job(currentCoroutineContext()[Job])
    t.job = job
    // The button goes at once: the stop may take a moment (it asks the server whether the file arrived after all).
    t.pause = { t.status = Transfer.Status.PAUSED; t.pause = null; job.cancel() }
    t.cancel = { t.end(Transfer.Status.CANCELLED); job.cancel() }
    try {
        // Resumed after a pause that came while the last chunk was on its way: the server may have stored the file
        // meanwhile. Asked first, else a new upload session would add it a second time as "name (2)". The same when
        // the app was ended at that moment.
        if (p.item.resumeId != null && Uploads.storedAlready(t)) { t.done(); return true }
        // Unknown size: copy to cache first so the server gets an exact length.
        var source: () -> java.io.InputStream = { p.open(context) }
        var size = p.size
        if (size < 0) {
            val open = source
            val tmp = withContext(Dispatchers.IO) { File(context.cacheDir, "up-${System.nanoTime()}") }.also { temp = it }
            size = withContext(job + Dispatchers.IO) { open().use { i -> tmp.outputStream().use { i.copyTo(it) } }; tmp.length() }
            source = { tmp.inputStream() }
            t.size = size
        }
        // keepBoth: a second "image.jpg" shared from another app, or a second scan in the same minute, is added
        // next to the first. It used to replace it without a question. keepOnFailure: a pause keeps the server's
        // partial upload; a cancel or a failure removes it below.
        withContext(job) {
            Services.api.upload(parentId, name, size, source, { sent ->
                state.progress = if (size > 0) sent.toFloat() / size else 1f
                t.progress(sent)
            }, resumeId = p.item.resumeId, onSession = { Uploads.session(t, it) }, keepOnFailure = true, keepBoth = true,
                onLastChunk = { Uploads.lastChunk(t) })
        }
        Uploads.session(t, null)
        t.done()
        return true
    } catch (e: Exception) {
        if (e is kotlinx.coroutines.CancellationException) {
            // The whole upload run was stopped (not this file from the Transfers screen): pass it on.
            if (!currentCoroutineContext().isActive) { Uploads.discard(t); if (!t.ended) t.end(Transfer.Status.CANCELLED); throw e }
            // Stopped while the last chunk was on its way: the server may have stored the file all the same.
            if (Uploads.storedAlready(t, settle = true)) {
                val cancelled = t.status == Transfer.Status.CANCELLED
                t.done()
                if (cancelled) toast(context, context.getString(R.string.already_uploaded, shownName(name)))
                return true
            }
            if (t.left) keepCopy = true
            else if (t.status == Transfer.Status.PAUSED) {
                keepCopy = true
                Uploads.paused(context, parentId, p.item, name)
            } else Uploads.discard(t)
            return false
        }
        // For want of a connection, or while the server still holds a piece sent before the app ended: what is there stays,
        // and the next try goes on from it. The same when the server has just ended the sign-in.
        keepCopy = true
        if (t.left) return false
        val ended = Uploads.signInEnded(e)
        val again = ended || Services.api.passes(e)
        if (!again) Uploads.discard(t)
        Uploads.failed(context, parentId, p.item, name, e.message, again)
        if (!ended) toast(context, "${shownName(name)}: ${e.message}")
        return false
    } finally {
        job.complete()
        t.job = null
        withContext(Dispatchers.IO + kotlinx.coroutines.NonCancellable) {
            temp?.delete()
            if (!keepCopy) p.item.copy?.delete()
        }
        state.remaining--
    }
}

/**
 * Small files in one request. The progress bar runs over the batch's bytes and the banner names the file being
 * sent; a file the server refused is shown like a failed single upload, and files the batch did not store (an older
 * server, the network) are sent one by one, so nothing is lost. Answers how many arrived, and whether the batch
 * failed as a whole. Files in a batch can't be paused or cancelled on their own.
 */
private suspend fun uploadBatch(context: Context, parentId: Long, files: List<Prepared>, state: UploadState): Pair<Int, Boolean> {
    val total = files.sumOf { it.size }
    // Where each file starts in the batch's bytes, to show each one's own progress.
    val starts = LongArray(files.size).also { var at = 0L; files.forEachIndexed { i, p -> it[i] = at; at += p.size } }
    var ok = 0
    var counted = 0
    var whole = false
    try {
        state.name = files[0].name
        state.progress = 0f
        // A file inside a running batch can't be stopped on its own (the batch reads its copy): no buttons for it.
        files.forEach { val t = it.item.transfer; t.started(); t.pause = null; t.cancel = null }
        var shown = 0
        Uploads.batched(files.map { it.item.transfer to it.size })
        val results = Services.api.uploadBatch(files.map { p -> BatchFile(parentId, p.name, p.size, keepBoth = true) { p.open(context) } }) { i, sent ->
            if (i != shown) { shown = i; state.name = files[i].name }
            state.progress = if (total > 0) sent.toFloat() / total else 1f
            files[i].item.transfer.progress((sent - starts[i]).coerceIn(0, files[i].size))
        }
        whole = results.all { it == null }
        for ((i, p) in files.withIndex()) {
            val r = results[i]
            val t = p.item.transfer
            // Paused or cancelled meanwhile (not from the batch's own buttons: it has none): left as the user set it.
            if (t.status == Transfer.Status.PAUSED || t.status == Transfer.Status.CANCELLED) { counted++; state.remaining--; continue }
            if (r == null) {
                counted++ // uploadOne counts it off itself
                t.status = Transfer.Status.WAITING // sent on its own now
                if (uploadOne(context, parentId, p, state)) ok++
                continue
            }
            if (r.node != null) { ok++; t.done() } else {
                val why = r.error ?: "HTTP ${r.status}"
                Uploads.failed(context, parentId, p.item, p.name, why)
                toast(context, "${shownName(p.name)}: $why")
            }
            counted++
            state.remaining--
        }
    } catch (e: Exception) {
        if (e is kotlinx.coroutines.CancellationException) throw e
        // Not expected (the batch answers per file), but nothing may stay "uploading" for ever.
        for (p in files) if (p.item.transfer.status == Transfer.Status.ACTIVE) Uploads.failed(context, parentId, p.item, p.name, e.message)
        toast(context, e.message ?: context.getString(R.string.failed))
    } finally {
        // Copies of stored files go; failed ones keep theirs for Retry (uploadOne cleaned up after the ones it sent).
        withContext(Dispatchers.IO + kotlinx.coroutines.NonCancellable) {
            files.forEach { if (it.item.transfer.status == Transfer.Status.DONE) it.item.copy?.delete() }
        }
        state.remaining -= files.size - counted
    }
    return ok to whole
}

/** Forgets what the screens kept of the account that signs out (Session.onSignOut, on the main thread). */
fun forgetAccount(byServer: Boolean) {
    Uploads.signedOut(byServer)
    SharingWork.signedOut()
    forgetPhotos()
}

/**
 * Uploads started from the folder screens. They run in the app's scope, one batch after the other, so going back,
 * opening another folder or rotating the phone doesn't stop them; every folder screen shows the progress, and the
 * Transfers screen each file.
 */
object Uploads {
    var state by mutableStateOf(UploadState())
        private set
    /** Folder ids whose upload batch finished (their screens reload, also without live updates). */
    val finished = kotlinx.coroutines.flow.MutableSharedFlow<Long>(extraBufferCapacity = 8)
    private val queue = kotlinx.coroutines.sync.Mutex()
    /** The notes on disk are written one after the other. */
    private val disk = Dispatchers.IO.limitedParallelism(1)
    /** Folders being listed and made now, by their notes. */
    private val walking = HashSet<String>()
    /** What an earlier run of the app or an ended sign-in left was taken up. */
    private var resumed = false
    private val resuming = kotlinx.coroutines.sync.Mutex()
    /** Uploads being prepared (their entries wait already). */
    private var preparing = 0

    /** Something is waiting, being prepared or on its way. */
    val busy get() = preparing > 0 || Transfers.all.any { it.upload && (it.status == Transfer.Status.WAITING || it.status == Transfer.Status.ACTIVE) }
    /** Some failed only for want of a connection. */
    val lostConnection get() = Transfers.all.any { it.upload && it.status == Transfer.Status.FAILED && it.again }

    fun retryLost() = Transfers.all.filter { it.upload && it.status == Transfer.Status.FAILED && it.again }.reversed().forEach { it.retry?.invoke() }
    /** Each transfer's ticket (see [UploadItem.ticket]) and the server's upload session of a running or paused upload. */
    private val tickets = java.util.concurrent.ConcurrentHashMap<Long, Int>()
    private val sessions = java.util.concurrent.ConcurrentHashMap<Long, String>()

    fun ticket(t: Transfer) = tickets[t.id] ?: 0

    /** The server's own "not signed in": the upload is not at fault and goes on after the next sign-in. */
    internal fun signInEnded(e: Exception) = e is ApiException && e.status == 401 && e.said

    /**
     * Signed out: every running, waiting and paused transfer stops, and the list starts empty for the next account.
     * Nothing is asked of the server any more (the token is gone); it drops unfinished uploads a day later.
     * [byServer]: the user did not ask for it, so the notes and copies stay, and [resume] goes on with them once the
     * same account is signed in again.
     */
    fun signedOut(byServer: Boolean) {
        if (byServer) for (t in Transfers.all) if (t.upload && t.status != Transfer.Status.DONE && t.status != Transfer.Status.CANCELLED) {
            t.left = true; t.kept = null; t.onOver = null; t.onForget = null
        }
        sessions.clear(); lastSent.clear(); tickets.clear(); unsure.clear(); walking.clear()
        resumed = false
        for (t in Transfers.all.toList()) {
            if (!t.ended) { t.end(Transfer.Status.CANCELLED); t.job?.cancel() }
            Transfers.forget(t)
        }
        Transfers.all.clear()
        state = UploadState() // what still winds down counts on its own
        val app = Services.app
        io.cloudy.app.work.Jobs.stopUploads(app)
        if (!byServer) Services.appScope.launch(disk) { Services.kept.clear().forEach { release(app, it) } }
    }

    // ---- kept on disk, so that an upload survives the end of the app

    /** Changes what is kept of [t] on disk. */
    private fun note(t: Transfer, change: (KeptUpload) -> KeptUpload) {
        val id = t.kept ?: return
        Services.appScope.launch(disk) { runCatching { Services.kept.update(id, change) } }
    }

    /** [t] is stored or was cancelled or removed: nothing of it stays on the phone. */
    private fun over(t: Transfer) {
        val id = t.kept ?: return
        t.kept = null
        Services.appScope.launch(disk) { Services.kept.drop(id)?.let { release(Services.app, it) } }
    }

    private fun attach(t: Transfer, id: String) {
        if (t.left) return // its note stays, this run of it is over
        t.kept = id
        t.onOver = { over(t) }
    }

    private fun release(app: Context, grant: String) {
        runCatching { app.contentResolver.releasePersistableUriPermission(Uri.parse(grant), Intent.FLAG_GRANT_READ_URI_PERMISSION) }
    }

    /** Lets a later run of the app read [uri] too. Android allows 512 such permissions; a few are left for others. */
    private fun mayReadLater(app: Context, uri: Uri): Boolean = uri.scheme == "content" && runCatching {
        app.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }.isSuccess

    /** Whose uploads: taken when they are started, the sign-in may end while they are prepared. */
    private class Account(val server: String, val user: String)
    private fun account() = Services.session.user.value?.let { Account(Services.session.server, it.id) }

    private fun newNote(account: Account?, parentId: Long, t: Transfer, uri: Uri, name: String?) = account?.let {
        KeptUpload(server = it.server, user = it.user, parentId = parentId, folder = t.folder, uri = uri.toString(), name = name)
    }

    /**
     * Notes a picked file before anything is sent. The picker's own permission to read it ends with the app: a lasting one
     * is asked for, and where there is none (a scan, too many files) the content is copied.
     */
    private fun keep(app: Context, account: Account?, parentId: Long, uri: Uri, name: String?, t: Transfer, lasting: Boolean): UploadItem {
        val plain = UploadItem(uri, name, transfer = t)
        val note = newNote(account, parentId, t, uri, name) ?: return plain
        if (stopped(t)) return plain
        return runCatching {
            if (lasting && mayReadLater(app, uri)) {
                attach(t, Services.kept.save(note.copy(grant = uri.toString())).id)
                return plain
            }
            val (given, size) = queryName(app, uri)
            // No room for a copy: it is sent as before, for as long as the app lives.
            if (size > app.filesDir.usableSpace / 2) return plain
            val copy = File(Services.kept.copies.apply { mkdirs() }, note.id)
            val copied = runCatching { app.contentResolver.openInputStream(uri)!!.use { i -> copy.outputStream().use { i.copyTo(it) } } }
            if (copied.isFailure) { copy.delete(); return plain }
            attach(t, Services.kept.save(note.copy(name = name ?: given, copy = copy.path)).id)
            UploadItem(uri, name ?: given, copy, t)
        }.getOrDefault(plain)
    }

    /** Cancelled, or gone with the account that signed out; not one that only waits for the next sign-in. */
    private fun stopped(t: Transfer) = t.status == Transfer.Status.CANCELLED && !t.left

    /** These go together in one request: its answer can get lost with the app. */
    internal suspend fun batched(files: List<Pair<Transfer, Long>>) = withContext(disk) {
        val now = System.currentTimeMillis()
        for ((t, size) in files) t.kept?.let { id -> runCatching { Services.kept.update(id) { it.copy(batch = now, size = size) } } }
    }

    /**
     * Goes on with the uploads that were not through when the app or the sign-in ended: paused ones stay paused, those
     * that failed for a reason of their own are listed with it. What another account left goes. Runs once per sign-in,
     * before any new upload is noted. Main thread.
     */
    suspend fun resume(context: Context) = resuming.withLock {
        if (resumed) return@withLock
        val user = Services.session.user.value?.id ?: return@withLock
        val app = context.applicationContext
        val server = Services.session.server
        val generation = Services.session.generation
        resumed = true
        val notes = withContext(disk) {
            val (mine, gone) = Services.kept.of(server, user)
            gone.forEach { e -> Services.kept.drop(e.id)?.let { release(app, it) } }
            mine
        }
        if (generation != Services.session.generation) return@withLock
        // Asked again (see [leftOver]): not those already under way.
        val live = Transfers.all.mapNotNullTo(HashSet()) { it.kept } + walking
        val found = notes.filter { it.id !in live }
        if (found.isEmpty()) return@withLock
        found.filter { it.tree }.forEach { folder(app, it.parentId, Uri.parse(it.uri), it, later = true) }
        val files = found.filter { !it.tree }
        val transfers = Transfers.addAll(files.map { Transfer(upload = true, it.name ?: it.shown ?: Uri.parse(it.uri).lastPathSegment?.substringAfterLast('/') ?: "file", null, it.folder) })
        val open = files.mapIndexedNotNull { i, e ->
            val t = transfers[i]
            attach(t, e.id)
            t.size = e.size
            e.session?.let { sessions[t.id] = it }
            if (e.batch > 0) unsure[t.id] = e.batch
            // So long ago that the server may have dropped it unstored: the folder tells.
            if (e.last) e.unsureSince(System.currentTimeMillis())?.let { unsure[t.id] = it } ?: run { lastSent += t.id }
            val item = UploadItem(Uri.parse(e.uri), e.name, e.copy?.let { File(it) }, t, 0, e.session)
            when {
                e.paused -> { t.status = Transfer.Status.PAUSED; paused(app, e.parentId, item, t.name); null }
                e.failed != null && !e.again -> { failed(app, e.parentId, item, t.name, e.failed); null }
                else -> { waiting(app, e.parentId, item); e to item }
            }
        }
        if (open.isEmpty()) return@withLock
        state.remaining += open.size
        io.cloudy.app.work.Jobs.uploads(app)
        Services.appScope.launch {
            for ((parentId, group) in open.groupBy { it.first.parentId }) run(app, parentId, group.map { it.second })
        }
    }

    /** Files whose notes were only written after the sign-in had ended: if somebody is signed in again, they go on now. */
    private suspend fun leftOver(app: Context, transfers: List<Transfer>) {
        if (transfers.none { it.left }) return
        resumed = false
        resume(app)
    }

    /** Sent when the app or the sign-in ended (together with others, or long ago), and when: their answer never came. */
    private val unsure = java.util.concurrent.ConcurrentHashMap<Long, Long>()

    /** The folder tells which of the [unsure] ones arrived. Without a connection they wait: sent again they would be there twice. */
    private suspend fun settle(app: Context, parentId: Long, items: List<UploadItem>) {
        for ((started, group) in items.filter { it.current && unsure.containsKey(it.transfer.id) }.groupBy { unsure.getValue(it.transfer.id) }) {
            val there = try {
                Services.api.node(parentId)
                val files = group.map { item ->
                    val name = item.name ?: withContext(Dispatchers.IO) { queryName(app, item.uri).first }
                    BatchFile(parentId, name, item.transfer.size, keepBoth = true) { throw IOException() }
                }
                Services.api.landed(files, started)
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                val again = signInEnded(e) || Services.api.passes(e)
                group.forEach { if (!it.transfer.left) failed(app, parentId, it, it.transfer.name, e.message, again) }
                continue
            }
            group.forEachIndexed { i, item ->
                unsure.remove(item.transfer.id)
                if (there[i] != null && item.current) item.transfer.done()
            }
        }
    }

    /** Transfers whose last chunk has been sent: stopping them now may come too late (see [storedAlready]). */
    private val lastSent = java.util.concurrent.ConcurrentHashMap.newKeySet<Long>()

    internal fun session(t: Transfer, id: String?) {
        if (id == null) { sessions.remove(t.id); lastSent.remove(t.id) } else sessions[t.id] = id
        if (id != null) note(t) { it.copy(session = id, last = false, batch = 0) }
    }

    /** Called on a background thread: written down before the chunk goes, or a resumed upload would be stored twice. */
    internal fun lastChunk(t: Transfer) {
        lastSent += t.id
        t.kept?.let { id -> runCatching { Services.kept.update(id) { it.copy(session = sessions[t.id], last = true, lastAt = System.currentTimeMillis(), batch = 0) } } }
    }

    /**
     * True when [t] was paused or cancelled after its last chunk had gone out and the server stored the file anyway
     * (its upload session is gone: a stored upload ends it). The request is stopped on this side only; the server
     * may already have the whole chunk. [settle]: give the server a moment to finish storing it before asking.
     */
    internal suspend fun storedAlready(t: Transfer, settle: Boolean = false): Boolean {
        if (t.id !in lastSent) return false
        val id = sessions[t.id] ?: return false
        return withContext(kotlinx.coroutines.NonCancellable) {
            if (settle) delay(1000)
            val gone = runCatching { Services.api.uploadState(id) == null }.getOrDefault(false)
            if (gone) session(t, null)
            gone
        }
    }

    /** Removes the server's partial upload of [t], if there is one (cancelled, failed). */
    internal suspend fun discard(t: Transfer) {
        lastSent.remove(t.id)
        note(t) { it.copy(session = null, last = false) }
        val id = sessions.remove(t.id) ?: return
        withContext(kotlinx.coroutines.NonCancellable) { runCatching { Services.api.discardUpload(id) } }
    }

    /** The folder's name for "Uploading to …": the Files tab for the top folder. */
    private fun folderName(app: Context, parentId: Long): String? =
        if (parentId == Services.session.user.value?.rootId) app.getString(R.string.tab_files) else ListCache.node(parentId)?.name

    private fun newTransfers(app: Context, parentId: Long, uris: List<Uri>, names: List<String?>): List<Transfer> {
        val folder = folderName(app, parentId)
        return Transfers.addAll(uris.mapIndexed { i, uri -> Transfer(upload = true, names[i] ?: uri.lastPathSegment?.substringAfterLast('/') ?: "file", null, folder) })
    }

    /** Offers what a waiting upload can do: pause (it is skipped when its turn comes) or cancel. */
    private fun waiting(app: Context, parentId: Long, item: UploadItem) {
        val t = item.transfer
        t.status = Transfer.Status.WAITING
        t.error = null
        t.retry = null
        t.resume = null
        t.pause = { t.status = Transfer.Status.PAUSED; paused(app, parentId, item, item.name ?: t.name) }
        t.cancel = { forgetCopy(item); t.end(Transfer.Status.CANCELLED) }
        t.onForget = { forgetCopy(item) }
    }

    /** [t] paused: Resume sends it again (going on where it stopped when the server still has the partial upload). */
    internal fun paused(app: Context, parentId: Long, item: UploadItem, name: String) {
        val t = item.transfer
        t.rate = 0
        t.pause = null
        note(t) { it.copy(paused = true) }
        t.resume = { again(app, parentId, item, name, sessions[t.id]) }
        t.cancel = {
            t.end(Transfer.Status.CANCELLED)
            forgetCopy(item)
            Services.appScope.launch {
                // Paused just as its last chunk arrived: it is on the server already, and stays there.
                if (storedAlready(t)) { t.done(); toast(app, app.getString(R.string.already_uploaded, shownName(name))) } else discard(t)
            }
        }
        t.onForget = { forgetCopy(item) }
    }

    /** [t] failed: Retry sends it again from the start; removing it from the list drops the copy kept for that. */
    internal fun failed(app: Context, parentId: Long, item: UploadItem, name: String, why: String?, again: Boolean = false) {
        val t = item.transfer
        t.again = again
        note(t) { it.copy(failed = why ?: "", again = again) }
        t.retry = { again(app, parentId, item, name, if (t.again) sessions[t.id] else null) }
        t.onForget = { forgetCopy(item) }
        t.failed(why)
    }

    private fun forgetCopy(item: UploadItem) {
        over(item.transfer)
        item.copy?.let { f -> Services.appScope.launch(Dispatchers.IO) { f.delete() } }
    }

    /** Queues [item] again as a new item carrying its transfer (resume or retry). */
    private fun again(app: Context, parentId: Long, item: UploadItem, name: String, resumeId: String?) {
        val t = item.transfer
        val ticket = ticket(t) + 1
        tickets[t.id] = ticket
        t.again = false
        note(t) { it.copy(paused = false, failed = null, again = false) }
        val next = UploadItem(item.uri, name, item.copy, t, ticket, resumeId)
        waiting(app, parentId, next)
        state.remaining++
        io.cloudy.app.work.Jobs.uploads(app)
        Services.appScope.launch { run(app, parentId, listOf(next)) }
    }

    /** [nameFor] can rename an item (e.g. a scan saved under the name the user typed). */
    fun start(context: Context, parentId: Long, uris: List<Uri>, nameFor: (Uri) -> String? = { null }) {
        if (uris.isEmpty()) return
        val app = context.applicationContext
        val names = uris.map(nameFor)
        val transfers = newTransfers(app, parentId, uris, names)
        transfers.forEach { t -> t.cancel = { t.end(Transfer.Status.CANCELLED) } } // until they are noted
        state.remaining += uris.size
        preparing++
        val account = account()
        Services.appScope.launch {
            val items = try {
                resume(app)
                withContext(Dispatchers.IO) {
                    val free = 480 - app.contentResolver.persistedUriPermissions.size
                    uris.mapIndexed { i, uri -> keep(app, account, parentId, uri, names[i], transfers[i], lasting = i < free) }
                }
            } finally { preparing-- }
            if (transfers.any { it.left }) return@launch leftOver(app, transfers)
            for (item in items) if (item.transfer.status == Transfer.Status.CANCELLED) forgetCopy(item) else waiting(app, parentId, item)
            io.cloudy.app.work.Jobs.uploads(app)
            // Their real names and sizes for the Transfers screen at once (the upload looks them up again when it gets to them).
            launch(Dispatchers.IO) {
                for (item in items) if (item.name == null && item.transfer.status == Transfer.Status.WAITING)
                    runCatching { queryName(app, item.uri) }.getOrNull()?.let { (n, size) -> item.transfer.name = n; item.transfer.size = size; note(item.transfer) { it.copy(shown = n, size = size) } }
            }
            run(app, parentId, items)
        }
    }

    /**
     * Files another app handed over ("Share to Cloudy"). Android lets us read them only as long as the screen that
     * received them is open: after Back, the rest of a batch failed with permission errors. So their content is
     * copied right away and the uploads read the copies. Files picked in the app don't need this.
     */
    fun startShared(context: Context, parentId: Long, uris: List<Uri>) {
        if (uris.isEmpty()) return
        val app = context.applicationContext
        val transfers = newTransfers(app, parentId, uris, uris.map { null })
        transfers.forEach { t -> t.cancel = { t.end(Transfer.Status.CANCELLED) } } // until the copies are made
        state.remaining += uris.size
        preparing++
        val account = account()
        Services.appScope.launch {
            val items = try {
                resume(app)
                withContext(Dispatchers.IO) { copyShared(app, account, parentId, uris, transfers) }
            } finally { preparing-- }
            if (transfers.any { it.left }) return@launch leftOver(app, transfers)
            for (item in items) {
                if (item.transfer.status == Transfer.Status.CANCELLED) forgetCopy(item) else waiting(app, parentId, item)
            }
            io.cloudy.app.work.Jobs.uploads(app)
            run(app, parentId, items)
        }
    }

    /**
     * A folder picked on this phone ("Upload folder"): made in [parentId] under its own name, or "Name (2)", "(3)"…
     * when that is taken (never mixed into a folder that is already there), then every folder inside it, then the
     * files into their folders. Hidden items (names starting with ".") are left out, as file managers hide them.
     * Picked in the app, so the files stay readable for the whole upload (no copies, unlike [startShared]).
     */
    fun startFolder(context: Context, parentId: Long, tree: Uri) {
        val app = context.applicationContext
        Services.appScope.launch {
            preparing++
            val note = try {
                resume(app)
                withContext(Dispatchers.IO) {
                    val user = Services.session.user.value?.id
                    if (user == null || !mayReadLater(app, tree)) null
                    else runCatching { Services.kept.save(KeptUpload(server = Services.session.server, user = user, parentId = parentId, uri = tree.toString(), grant = tree.toString(), tree = true)) }.getOrNull()
                }
            } finally { preparing-- }
            folder(app, parentId, tree, note)
        }
    }

    /**
     * [note]: what is kept of it on disk; with [KeptUpload.top] when an earlier run of the app made the folder already.
     * [later]: nobody just asked for it, so without a connection it waits for the next start of the app.
     */
    private fun folder(app: Context, parentId: Long, tree: Uri, note: KeptUpload?, later: Boolean = false) {
        preparing++
        val account = account()
        note?.let { walking += it.id }
        io.cloudy.app.work.Jobs.uploads(app)
        // Kept until its files have notes of their own; not after a failure the user is told about.
        suspend fun noted() { if (note != null) withContext(disk) { Services.kept.drop(note.id)?.let { release(app, it) } } }
        var ready = false
        val generation = Services.session.generation
        Services.appScope.launch {
            val walked = try {
                withContext(Dispatchers.IO) { walkTree(app, tree) }
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                noted()
                toast(app, app.getString(R.string.cannot_read, e.message ?: "")); return@launch
            }
            toast(app, app.getString(R.string.upload_folder_started, shownName(walked.folders.first().name)))
            // Folder on this phone (document id) → folder on the server.
            val made = HashMap<String, FileNode>()
            try {
                for (f in walked.folders) {
                    if (generation != Services.session.generation) return@launch
                    val parent = f.parent?.let { made.getValue(it).id } ?: parentId
                    made[f.docId] = if (f.parent != null) makeFolderIn(parent, f.name)
                        else note?.top?.takeIf { it != 0L }?.let { madeBefore(it) }
                            ?: makeTopFolder(parent, f.name, note?.asked) { name -> noteFolder(note) { it.copy(asked = name) } }
                                .also { top -> noteFolder(note) { it.copy(top = top.id) } }
                }
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                if (signInEnded(e) || (later && Services.api.passes(e))) return@launch // the note stays
                noted()
                if (made.isNotEmpty()) finished.tryEmit(parentId)
                toast(app, e.message ?: app.getString(R.string.failed)); return@launch
            }
            val top = made.getValue(walked.folders.first().docId)
            finished.tryEmit(parentId)
            if (walked.files.isEmpty()) { noted(); toast(app, app.getString(R.string.upload_folder_done, shownName(top.name))); return@launch }
            val groups = walked.files.groupBy { it.folder }.map { (folder, files) ->
                val node = made.getValue(folder)
                val transfers = Transfers.addAll(files.map { Transfer(upload = true, it.name, null, node.name) })
                node.id to files.mapIndexed { i, f ->
                    transfers[i].size = f.size
                    UploadItem(f.uri, f.name, transfer = transfers[i]).also { waiting(app, node.id, it) }
                }
            }
            withContext(disk) {
                if (note != null) for ((folderId, items) in groups) for (item in items) runCatching {
                    val t = item.transfer
                    if (!stopped(t)) newNote(account, folderId, t, item.uri, item.name)
                        ?.let { attach(t, Services.kept.save(it.copy(size = t.size, grant = note.grant)).id) }
                }
            }
            noted()
            val transfers = groups.flatMap { (_, items) -> items.map { it.transfer } }
            if (transfers.any { it.left }) return@launch leftOver(app, transfers)
            val total = walked.files.size
            state.remaining += total
            ready = true
            preparing--
            var n = 0
            queue.withLock {
                for ((folderId, items) in groups) {
                    if (generation != Services.session.generation) break
                    n += uploadUris(app, folderId, items, state)
                    finished.tryEmit(folderId)
                }
            }
            if (generation != Services.session.generation) return@launch
            toast(app, app.getString(R.string.uploaded_n_of_m, n, total))
        }.invokeOnCompletion { Services.appScope.launch { if (!ready) preparing--; if (generation == Services.session.generation) note?.let { walking -= it.id } } }
    }

    /** The folder an earlier run of the app made for this upload; null when it was deleted since. */
    private suspend fun madeBefore(id: Long): FileNode? =
        try { Services.api.node(id).node } catch (e: ApiException) { if (e.status == 404 && e.said) null else throw e }

    private suspend fun noteFolder(note: KeptUpload?, change: (KeptUpload) -> KeptUpload) {
        if (note != null) withContext(disk) { runCatching { Services.kept.update(note.id, change) } }
    }

    /**
     * The picked folder at the top: its own name, or the next free "Name (n)". [asked]: the name an earlier run of the app
     * sent without hearing the answer; a folder of that name that is still empty is the one made then. [asking] notes it.
     */
    private suspend fun makeTopFolder(parentId: Long, name: String, asked: String?, asking: suspend (String) -> Unit): FileNode {
        var n = 1
        while (true) {
            val candidate = if (n == 1) name else "$name ($n)"
            try {
                asking(candidate)
                return Services.api.mkdir(parentId, candidate)
            } catch (e: ApiException) {
                if (e.status != 409 || n >= 1000) throw e
                if (candidate == asked) Services.api.node(parentId).children.orEmpty().firstOrNull { it.isDir && it.name == candidate }
                    ?.takeIf { Services.api.node(it.id).children.isNullOrEmpty() }?.let { return it }
                n++
            }
        }
    }

    /**
     * A folder inside one made just now. Its name can only be taken when the server counts two names on this phone
     * as the same (letter case, accents written two ways): those go into one folder.
     */
    private suspend fun makeFolderIn(parentId: Long, name: String): FileNode = try {
        Services.api.mkdir(parentId, name)
    } catch (e: ApiException) {
        if (e.status != 409) throw e
        Services.api.node(parentId).children.orEmpty().firstOrNull { it.isDir && it.name.equals(name, ignoreCase = true) } ?: throw e
    }

    private suspend fun run(app: Context, parentId: Long, items: List<UploadItem>) {
        val generation = Services.session.generation
        val n = queue.withLock { if (generation == Services.session.generation) { settle(app, parentId, items); uploadUris(app, parentId, items, state) } else 0 }
        if (generation != Services.session.generation) return // signed out meanwhile: nothing to report
        finished.tryEmit(parentId)
        // A single file resumed or retried from the Transfers screen says so there; no toast for it.
        if (items.size > 1 || items.firstOrNull()?.ticket == 0) toast(app, app.getString(R.string.uploaded_n_of_m, n, items.size))
    }

    /** [uri] when it is a copy the app made of a shared file (in cache/incoming), as a file. */
    private fun keptCopy(app: Context, uri: Uri): File? {
        if (uri.scheme != "file") return null
        val f = File(uri.path ?: return null)
        val incoming = File(app.cacheDir, io.cloudy.app.MainActivity.INCOMING).canonicalPath + File.separator
        return f.takeIf { it.canonicalPath.startsWith(incoming) && it.isFile }
    }

    private fun copyShared(app: Context, account: Account?, parentId: Long, uris: List<Uri>, transfers: List<Transfer>): List<UploadItem> {
        val dir = Services.kept.copies.apply { mkdirs() }
        val out = ArrayList<UploadItem>()
        fun noted(uri: Uri, name: String?, copy: File, t: Transfer) {
            val note = newNote(account, parentId, t, uri, name ?: t.name) ?: return
            runCatching { attach(t, Services.kept.save(note.copy(copy = copy.path)).id) }
        }
        // A group at a time is opened first and copied after: an open file stays readable when the permission ends,
        // and opening takes a moment where copying videos can take long.
        for ((g, group) in uris.chunked(50).withIndex()) {
            val opened = group.map { uri ->
                Triple(uri, runCatching { queryName(app, uri).first }.getOrNull(),
                    if (keptCopy(app, uri) != null) null else runCatching { app.contentResolver.openInputStream(uri) }.getOrNull())
            }
            for ((i, o) in opened.withIndex()) {
                val (uri, name, input) = o
                val t = transfers[g * 50 + i]
                // Copied when it was shared (MainActivity.keepCopies): moved into this upload's folder, not copied again.
                keptCopy(app, uri)?.let { kept ->
                    val copy = File(dir, java.util.UUID.randomUUID().toString())
                    val ok = !stopped(t) && kept.renameTo(copy)
                    if (name != null) t.name = name
                    if (ok) noted(uri, name, copy, t)
                    out += UploadItem(uri, name, copy.takeIf { ok }, t)
                    continue
                }
                name?.let { t.name = it }
                // The banner already names what is being prepared, unless it is busy showing another batch.
                if (name != null && !queue.isLocked) { state.name = name; state.progress = 0f }
                val copy = File(dir, java.util.UUID.randomUUID().toString())
                val ok = !stopped(t) && input != null && runCatching { input.use { i -> copy.outputStream().use { i.copyTo(it) } } }.isSuccess
                if (!ok) { copy.delete(); runCatching { input?.close() } } else noted(uri, name, copy, t)
                // No copy (unreadable, or no room for it): the upload tries the original and says what is wrong.
                out += UploadItem(uri, name, copy.takeIf { ok }, t)
            }
        }
        return out
    }
}

/** A picked folder: the folders in it (each after the folder it is in; the first is the picked one) and its files. */
private class PickedTree(val folders: List<Folder>, val files: List<File>) {
    class Folder(val docId: String, val name: String, val parent: String?)
    class File(val uri: Uri, val name: String, val size: Long, val folder: String)
}

/** Lists a folder picked with the system's folder picker ([tree] = its tree address), level by level. */
private fun walkTree(context: Context, tree: Uri): PickedTree {
    val resolver = context.contentResolver
    val rootId = DocumentsContract.getTreeDocumentId(tree)
    val rootName = resolver.query(DocumentsContract.buildDocumentUriUsingTree(tree, rootId),
        arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME), null, null, null)?.use { c -> if (c.moveToFirst()) c.getString(0) else null }
        ?: context.getString(R.string.folder)
    val folders = arrayListOf(PickedTree.Folder(rootId, rootName, null))
    val files = ArrayList<PickedTree.File>()
    val columns = arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME,
        DocumentsContract.Document.COLUMN_MIME_TYPE, DocumentsContract.Document.COLUMN_SIZE)
    var i = 0
    while (i < folders.size) {
        val folder = folders[i++]
        resolver.query(DocumentsContract.buildChildDocumentsUriUsingTree(tree, folder.docId), columns, null, null, null)?.use { c ->
            while (c.moveToNext()) {
                val id = c.getString(0) ?: continue
                val name = c.getString(1)?.takeIf { it.isNotEmpty() && !it.startsWith(".") } ?: continue
                if (c.getString(2) == DocumentsContract.Document.MIME_TYPE_DIR) folders += PickedTree.Folder(id, name, folder.docId)
                else files += PickedTree.File(DocumentsContract.buildDocumentUriUsingTree(tree, id), name, if (c.isNull(3)) -1 else c.getLong(3), folder.docId)
            }
        }
    }
    return PickedTree(folders, files)
}

/**
 * The file as the server has it now: a list can be older than the server (a change it missed), and a copy on the
 * device must not open a file that was deleted meanwhile, nor an older version of it. A file the server says is gone
 * throws its 404 ([actionError] names it). Without an answer from the server within 5 seconds (a home server out of
 * reach, a server error, a Wi-Fi sign-in page): the listed file, so a copy on the phone opens without a long wait.
 * Folders are not asked.
 */
internal suspend fun currentNode(node: FileNode): FileNode {
    if (node.isDir) return node
    return try {
        kotlinx.coroutines.withTimeoutOrNull(5_000) { Services.api.node(node.id).node } ?: node
    } catch (e: io.cloudy.app.data.ApiException) {
        if (e.said && e.status < 500) throw e
        node
    } catch (_: java.io.IOException) {
        node
    } catch (_: IllegalArgumentException) {
        node // not the server's JSON (kotlinx's SerializationException): something else answered at that address
    }
}

/** The file on the device for handing to another app: the offline copy, or a download into the cache. */
internal suspend fun localCopy(context: Context, listed: FileNode): Uri {
    val node = currentNode(listed)
    val offline = withContext(Dispatchers.IO) { Services.offline.localFile(node) }
    val file = offline ?: File(context.cacheDir, "open/${node.id}-${SafeName.etag(node.etag)}/${SafeName.segment(node.name)}").also {
        if (!withContext(Dispatchers.IO) { it.exists() }) {
            if (node.size > 5_000_000) toast(context, context.getString(R.string.downloading_name, shownName(node.name)))
            withContext(Dispatchers.IO) {
                it.parentFile?.parentFile?.listFiles()?.filter { d -> d.name.startsWith("${node.id}-") }?.forEach { d -> d.deleteRecursively() }
            }
            Transfers.download(node.name, node.mime, node.size) { progress -> Services.api.download(node.id, it, progress) }
        }
    }
    return FileProvider.getUriForFile(context, "${context.packageName}.files", file)
}

/** Sends the file itself (not a link) to another app: WhatsApp, Telegram, email, Bluetooth… */
suspend fun sendToApp(context: Context, node: FileNode) {
    val uri = localCopy(context, node)
    val intent = Intent(Intent.ACTION_SEND).setType(node.mime.ifEmpty { "application/octet-stream" })
        .putExtra(Intent.EXTRA_STREAM, uri)
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        .apply { clipData = ClipData.newRawUri(node.name, uri) } // grants read access to the chosen app
    context.startActivity(Intent.createChooser(intent, context.getString(R.string.send_name, shownName(node.name))))
}

/** Downloads (or reuses the offline copy) and opens a file in another app. */
suspend fun openExternally(context: Context, node: FileNode) {
    val uri = localCopy(context, node)
    val intent = Intent(Intent.ACTION_VIEW).setDataAndType(uri, node.mime.ifEmpty { "*/*" }).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    try {
        context.startActivity(Intent.createChooser(intent, context.getString(R.string.open_with)))
    } catch (_: ActivityNotFoundException) {
        toast(context, context.getString(R.string.no_app_can_open))
    }
}

// ---------------------------------------------------------------- adding files (the folder screens)

/**
 * The + button with its menu, and everything the entries start: the pickers, the document scanner and the questions
 * for a new folder or text file, all for [folderId]. [onChanged]: something was added here.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AddButton(folderId: Long, folderName: String, nav: NavController, visible: Boolean, onChanged: () -> Unit, pickRequest: MutableState<Boolean>? = null) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var menuOpen by rememberSaveable { mutableStateOf(false) }
    // Open dialogs survive rotation (TextPrompt keeps what was typed).
    var newFolder by rememberSaveable { mutableStateOf(false) }
    var newTextFile by rememberSaveable { mutableStateOf(false) }
    var scanned by rememberSaveable { mutableStateOf<Uri?>(null) } // a scanned PDF waiting for its name

    fun startUpload(uris: List<Uri>, nameFor: (Uri) -> String? = { null }) = Uploads.start(context, folderId, uris, nameFor)
    // Outside the part that hides: a picker that is open while the button goes away (the folder turned read-only,
    // the server dropped out) still delivers what was picked.
    val pickFiles = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { startUpload(it) }
    val pickMedia = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia()) { startUpload(it) }
    val pickFolder = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { tree ->
        if (tree != null) Uploads.startFolder(context, folderId, tree)
    }
    val scan = rememberDocumentScanner { scanned = it }
    // Asked from outside (the empty folder's "Upload files"): the same picker, once per tap.
    if (pickRequest != null) LaunchedEffect(pickRequest.value) {
        if (pickRequest.value) { pickRequest.value = false; pickFiles.launch(arrayOf("*/*")) }
    }

    // The button moves up while a snackbar is shown under it (board 15), instead of being covered.
    val lift by animateDpAsState(if (Snacks.host.currentSnackbarData != null) 64.dp else 0.dp, label = "fab lift")
    AnimatedVisibility(visible, Modifier.padding(bottom = lift), enter = scaleIn() + fadeIn(), exit = scaleOut() + fadeOut()) {
        // The brand blue with white on it, in both themes: the tonal default was a pale button in light mode.
        val shape = RoundedCornerShape(18.dp)
        FloatingActionButton(onClick = { menuOpen = true }, modifier = Modifier.shadow(8.dp, shape).background(PrimaryBrush, shape), shape = shape,
            elevation = FloatingActionButtonDefaults.elevation(0.dp, 0.dp, 0.dp, 0.dp),
            containerColor = androidx.compose.ui.graphics.Color.Transparent, contentColor = androidx.compose.ui.graphics.Color.White) {
            Icon(Icons.Filled.Add, stringResource(R.string.add))
        }
    }
    // What can be added here (board 08). The pickers are Android's own: neither asks for a permission.
    if (menuOpen) ModalBottomSheet(onDismissRequest = { menuOpen = false }, sheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 16.dp)) {
            Text(stringResource(R.string.add_to, shownName(folderName)), Modifier.padding(start = 24.dp, end = 24.dp, bottom = 12.dp).semantics { heading() },
                style = MaterialTheme.typography.headlineSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
            CreateAction(stringResource(R.string.new_folder), null, Icons.Outlined.CreateNewFolder) { menuOpen = false; newFolder = true }
            CreateAction(stringResource(R.string.upload_files), stringResource(R.string.upload_files_detail), Icons.Outlined.FileUpload) {
                menuOpen = false; pickFiles.launch(arrayOf("*/*"))
            }
            CreateAction(stringResource(R.string.upload_folder), stringResource(R.string.upload_folder_detail), Icons.Outlined.DriveFolderUpload) {
                menuOpen = false
                runCatching { pickFolder.launch(null) }.onFailure { toast(context, context.getString(R.string.no_app_can_open)) }
            }
            CreateAction(stringResource(R.string.upload_media), stringResource(R.string.upload_media_detail), Icons.Outlined.PhotoLibrary) {
                menuOpen = false; pickMedia.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo))
            }
            CreateAction(stringResource(R.string.scan_document), stringResource(R.string.scan_document_detail), Icons.Outlined.DocumentScanner) {
                menuOpen = false; scan()
            }
            CreateAction(stringResource(R.string.new_text_file), stringResource(R.string.new_text_file_detail), Icons.AutoMirrored.Outlined.NoteAdd) {
                menuOpen = false; newTextFile = true
            }
        }
    }

    if (newFolder) TextPrompt(stringResource(R.string.new_folder), stringResource(R.string.new_folder), confirm = stringResource(R.string.create), onDismiss = { newFolder = false }) { name ->
        newFolder = false
        scope.launch {
            runCatching { Services.api.mkdir(folderId, name) }.onFailure { toast(context, it.message ?: context.getString(R.string.failed)) }
            onChanged()
        }
    }
    scanned?.let { pdf ->
        val stamp = rememberSaveable { LocalDateTime.now().format(DateTimeFormatter.ofPattern("yyyy-MM-dd HH.mm")) }
        TextPrompt(stringResource(R.string.scan_save_title), stringResource(R.string.scan_default_name, stamp), confirm = stringResource(R.string.upload),
            onDismiss = { scanned = null }) { name ->
            scanned = null
            startUpload(listOf(pdf)) { if (name.endsWith(".pdf", ignoreCase = true)) name else "$name.pdf" }
        }
    }
    if (newTextFile) TextPrompt(stringResource(R.string.new_text_file), "Notes.txt", confirm = stringResource(R.string.create), onDismiss = { newTextFile = false }) { name ->
        newTextFile = false
        // Same rule as the web and iPhone: an extension is 1 to 10 characters after the last dot, no spaces.
        val base = name.trimEnd('.')
        val fileName = if (Regex("\\.[^.\\s]{1,10}$").containsMatchIn(base)) base else "$base.txt"
        scope.launch {
            runCatching { Services.api.createTextFile(folderId, fileName) }
                .onSuccess { onChanged(); nav.navigate("preview/${it.id}") }
                .onFailure { toast(context, it.message ?: context.getString(R.string.failed)) }
        }
    }
}

/** The running upload above the list: the file being sent, how many are left, and a bar. */
@Composable
fun UploadBanner() {
    val uploads = Uploads.state
    AnimatedVisibility(uploads.name != null, enter = expandVertically() + fadeIn(), exit = shrinkVertically() + fadeOut()) {
        // The last name stays while the banner closes (uploads.name is already null then).
        val last = remember { arrayOf<Any>("", 1) }
        uploads.name?.let { last[0] = it; last[1] = uploads.remaining }
        val lastName = last[0] as String
        // A new file starts its bar at zero (keyed by name) instead of sweeping back from the last one's end.
        val progress by androidx.compose.runtime.key(lastName) { animateFloatAsState(uploads.progress, label = "upload") }
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).panel(radius = 18.dp).padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Outlined.UploadFile, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(22.dp))
            Column(Modifier.padding(start = 12.dp).weight(1f)) {
                Text(stringResource(R.string.uploading_name, shownName(lastName), last[1] as Int), style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                LinearProgressIndicator(progress = { progress }, modifier = Modifier.fillMaxWidth().padding(top = 6.dp).clip(RoundedCornerShape(2.dp)), drawStopIndicator = {}, gapSize = 0.dp)
            }
        }
    }
}

/** Files another app handed over ("Share to Cloudy"), waiting for a place: offers to upload them into [folderId]. */
@Composable
fun SharedUploadRow(sharedUris: MutableState<List<Uri>>, folderId: Long) {
    val context = LocalContext.current
    if (sharedUris.value.isEmpty()) return
    ListItem(
        modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp).panel(radius = 18.dp), colors = settingsRowColors(),
        headlineContent = { Text(stringResource(R.string.upload_shared_here, sharedUris.value.size)) },
        leadingContent = { Icon(Icons.Outlined.UploadFile, null) },
        trailingContent = {
            Row {
                TextButton(onClick = {
                    sharedUris.value = emptyList()
                    // The copies made when the files were shared are not needed any more.
                    val incoming = File(context.cacheDir, io.cloudy.app.MainActivity.INCOMING)
                    Services.appScope.launch(Dispatchers.IO) { incoming.deleteRecursively() }
                }) { Text(stringResource(R.string.dismiss)) }
                TextButton(onClick = { val u = sharedUris.value; sharedUris.value = emptyList(); Uploads.startShared(context, folderId, u) }) { Text(stringResource(R.string.upload)) }
            }
        },
    )
}

// ---------------------------------------------------------------- folder screen

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FolderScreen(nav: NavController, folderId: Long, sharedUris: MutableState<List<Uri>>) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    // Last known contents show at once; load() refreshes them.
    var listing by remember { mutableStateOf(ListCache.folder(folderId)) }
    var offlineMode by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    /** The last load failed for want of a connection (not an answer of the server). */
    var noConnection by remember { mutableStateOf(false) }
    var refreshing by remember { mutableStateOf(false) }
    var selecting by remember { mutableStateOf(false) }
    val viewPrefs = remember { ViewPrefs(context) }
    var grid by remember { mutableStateOf(viewPrefs.grid) }
    var sort by remember { mutableStateOf(viewPrefs.sort) }
    /** "Upload files" in the empty folder: opens the + button's file picker. */
    val pickFiles = remember { mutableStateOf(false) }

    /** The server can't be reached: show the folder as it was saved for offline use, if it was. */
    suspend fun unreachable(why: String?) {
        val cached = withContext(Dispatchers.IO) { Services.offline.cachedListing(folderId) }
        noConnection = true
        if (cached != null) { listing = cached; offlineMode = true } else error = context.getString(R.string.offline_error, why ?: "")
    }
    suspend fun load() {
        try {
            val l = Services.api.node(folderId)
            listing = l
            ListCache.putFolder(l)
            offlineMode = false
            noConnection = false
            error = null
            withContext(Dispatchers.IO) { runCatching { Services.offline.cacheListing(l) } }
        } catch (e: ApiException) {
            // 502, 503 and 504 come from a reverse proxy while the server behind it restarts or is down: the server
            // can't be reached, the same as without a network. They used to show an error instead of the offline copy.
            // So is an answer that is not Cloudy's own (a Wi-Fi's sign-in page): it says nothing about this folder.
            if (e.unreached) unreachable(e.message)
            else {
                error = e.message
                if (e.status == 404) listing = null // deleted (or unshared) meanwhile: say so instead of the old contents
            }
        } catch (e: IOException) {
            unreachable(e.message)
        }
    }
    LaunchedEffect(folderId) { load() }
    // Live updates: reload when this folder changes on any device (short delay batches bursts like uploads).
    LaunchedEffect(folderId) { Live.events.filter { Live.affects(it, folderId) }.collectLatest { delay(400); load() } }
    LaunchedEffect(folderId) { Uploads.finished.filter { it == folderId }.collect { load() } }
    val reload: () -> Unit = { scope.launch { load() } }
    val canEdit = listing?.perm != "read" && !offlineMode

    val known = listing?.node ?: ListCache.node(folderId)
    // The Files tab keeps its title also before anything has loaded (first start without a connection).
    val isRoot = folderId == Services.session.user.value?.rootId
    val title = known?.let { n -> if (n.parentId == null) stringResource(R.string.tab_files) else shownName(n.name) } ?: if (isRoot) stringResource(R.string.tab_files) else ""
    val selection = remember { SelectionHost() }
    val refresh: () -> Unit = { scope.launch { refreshing = true; load(); refreshing = false } }
    GlassScaffold(
        topBar = {
            Column {
                val actions: @Composable RowScope.() -> Unit = {
                    IconButton(onClick = { nav.navigate("search") }) { Icon(Icons.Outlined.Search, stringResource(R.string.search)) }
                    FolderMenu(
                        onSelectAll = if (listing?.children.isNullOrEmpty()) null else ({ selection.selectAll.tryEmit(Unit) }),
                        onRefresh = refresh, onTransfers = { nav.navigate("transfers") })
                }
                // While files are selected their bar takes the header's place. Otherwise the Files tab's first screen
                // has the large tab header, a folder inside it the bar with the back arrow.
                val selected = selection.actions
                when {
                    selected != null -> SelectionTopBar(selected)
                    isRoot -> TabHeader(title, actions = actions)
                    else -> BackTopBar(title, nav, actions = actions)
                }
                // Nothing to sort in an empty folder (board 15b).
                if (listing?.children?.isEmpty() != true) SortRow(grid, sort, onGrid = { grid = it; viewPrefs.grid = it }, onSort = { sort = it; viewPrefs.sort = it },
                    onSelectAll = selected?.onSelectAll)
            }
        },
        floatingActionButton = { AddButton(folderId, title.ifEmpty { stringResource(R.string.tab_files) }, nav, visible = canEdit && !selecting, onChanged = reload, pickRequest = pickFiles) },
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize()) {
            // The server can't be reached: say what is shown instead (board "offline").
            if (offlineMode) OfflineBanner(stringResource(R.string.offline_banner_saved), onRetry = reload)
            else if (error != null && listing != null) OfflineBanner(stringResource(R.string.offline_banner_stale), onRetry = reload)
            if (listing?.perm == "read") Text(stringResource(R.string.read_only_folder), Modifier.padding(horizontal = 22.dp, vertical = 4.dp),
                color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.labelMedium)
            UploadBanner()
            if (canEdit) SharedUploadRow(sharedUris, folderId)
            PullToRefreshBox(isRefreshing = refreshing, onRefresh = refresh) {
                val l = listing
                val empty: @Composable () -> Unit = {
                    // Board 15b: the next step offered; the + button stays.
                    if (canEdit) EmptyState(Icons.Outlined.FolderOpen, stringResource(R.string.empty_folder_add), title = stringResource(R.string.empty_folder_title),
                        action = stringResource(R.string.upload_files), actionIcon = Icons.Outlined.FileUpload, onAction = { pickFiles.value = true })
                    else EmptyState(Icons.Outlined.FolderOpen, stringResource(R.string.empty_folder_read_only), title = stringResource(R.string.empty_folder_title))
                }
                when {
                    // No connection and no saved copy: say so plainly, and where the offline files are.
                    error != null && l == null && noConnection -> EmptyState(Icons.Outlined.CloudOff, stringResource(R.string.offline_folder_text),
                        title = stringResource(R.string.offline_title), onRetry = reload)
                    error != null && l == null -> EmptyState(Icons.Outlined.CloudOff, error!!, onRetry = reload)
                    l == null -> Loading()
                    l.children.isNullOrEmpty() -> empty()
                    else -> {
                        // Sorted once per listing and order, not on every redraw (upload progress redraws this often).
                        val sorted = remember(l.children, sort) { sortNodes(l.children, sort) }
                        NodeList(sorted, nav, canModify = { canEdit }, reload = reload, scope = scope, grid = grid, onSelecting = { selecting = it }, empty = empty, host = selection)
                    }
                }
            }
        }
    }
}

/** The folder header's ⋮: select everything, load the folder again, and the Transfers screen. */
@Composable
private fun FolderMenu(onSelectAll: (() -> Unit)?, onRefresh: () -> Unit, onTransfers: () -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        IconButton(onClick = { open = true }) { Icon(Icons.Outlined.MoreVert, stringResource(R.string.folder_menu)) }
        GlassMenu(open, { open = false }) {
            DropdownMenuItem({ Text(stringResource(R.string.select_all)) }, leadingIcon = { Icon(Icons.Outlined.SelectAll, null) },
                enabled = onSelectAll != null, onClick = { open = false; onSelectAll?.invoke() })
            DropdownMenuItem({ Text(stringResource(R.string.refresh)) }, leadingIcon = { Icon(Icons.Outlined.Refresh, null) },
                onClick = { open = false; onRefresh() })
            DropdownMenuItem({ Text(stringResource(R.string.transfers)) }, leadingIcon = { Icon(Icons.Outlined.SwapVert, null) },
                onClick = { open = false; onTransfers() })
        }
    }
}

// ---------------------------------------------------------------- shared list + actions

fun openNode(nav: NavController, node: FileNode) {
    when {
        node.isDir -> nav.navigate("files/${node.id}")
        else -> nav.navigate("preview/${node.id}")
    }
}

/**
 * Files as a list or grid. Tap opens; long-press (or ⋮) shows the actions, whose first entry "Select" starts
 * multi-select: then taps tick files and the bar at the bottom acts on all of them. [onSelecting] lets the screen
 * hide its + button meanwhile.
 *
 * A deleted file leaves the list in the same step, before the server has answered and the list was read again (it
 * comes back when the server refuses); with [unstarLeaves] (the Favorites list) so does one that loses its star.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun NodeList(
    items: List<FileNode>,
    nav: NavController,
    canModify: (FileNode) -> Boolean,
    reload: () -> Unit,
    scope: CoroutineScope,
    subtitle: (FileNode) -> String? = { null },
    /** A small picture of the person before the subtitle (the owner on "Shared with you"). */
    subtitlePerson: ((FileNode) -> Triple<String, String, String?>?)? = null,
    grid: Boolean = false,
    onSelecting: (Boolean) -> Unit = {},
    unstarLeaves: Boolean = false,
    /** The Recent list: "Remove from Recent" in the file's sheet and the selection's ⋮ (server 2.13+). */
    fromRecent: Boolean = false,
    /** Shown instead of a blank screen when the last row is on its way out (deleted, or its star removed). */
    empty: @Composable () -> Unit = {},
    /** The screen shows the selection in its own top bar (see [SelectionHost] and [SelectionTopBar]). */
    host: SelectionHost,
) {
    val context = LocalContext.current
    val haptics = LocalHapticFeedback.current
    // The open actions sheet (and its dialog, see NodeActions) survives rotation.
    var sheetFor by rememberSaveable(stateSaver = jsonSaver<FileNode>()) { mutableStateOf<FileNode?>(null) }
    // Rows on their way out (see above). Once a newer list no longer has them, they are forgotten here.
    var leaving by remember { mutableStateOf(emptySet<Long>()) }
    val shown = remember(items, leaving) { if (leaving.isEmpty()) items else items.filter { it.id !in leaving } }
    LaunchedEffect(items) { if (leaving.isNotEmpty()) leaving = leaving intersect items.mapTo(HashSet()) { it.id } }
    // Selected ids survive rotation; files that disappear (deleted on another device) drop out by themselves.
    var selectedIds by rememberSaveable { mutableStateOf(listOf<Long>()) }
    // As a set: looking every row up in the list made "Select all" slow in a big folder (rows × selected).
    val selectedSet = remember(selectedIds) { selectedIds.toHashSet() }
    val selected = remember(selectedSet, shown) { shown.filter { it.id in selectedSet } }
    val selecting = selected.isNotEmpty()
    var bulk by rememberSaveable { mutableStateOf<String?>(null) }
    LaunchedEffect(selecting) { onSelecting(selecting) }
    BackHandler(selecting) { selectedIds = emptyList() }

    fun toggle(n: FileNode) { selectedIds = if (n.id in selectedSet) selectedIds - n.id else selectedIds + n.id }
    fun longPress(n: FileNode) {
        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
        if (selecting) toggle(n) else sheetFor = n
    }
    val open: (FileNode) -> Unit = { if (selecting) toggle(it) else openNode(nav, it) }
    /**
     * Runs [action] on each node, then clears the selection and reloads; failures are counted, not fatal. [leave]:
     * the action removes the files, so their rows go at once (and those it fails for come back).
     */
    fun bulkAct(nodes: List<FileNode>, leave: Boolean = false, then: ((List<FileNode>, Int) -> Unit)? = null, action: suspend (FileNode) -> Unit) {
        selectedIds = emptyList()
        if (leave) leaving = leaving + nodes.map { it.id }
        // In the app's scope: in the screen's own, rotating the phone or leaving the folder stopped it half-way.
        // reload() does nothing once the screen is gone.
        val app = context.applicationContext
        Services.appScope.launch {
            val done = nodes.filter { n -> runCatching { action(n) }.onFailure { if (leave) leaving = leaving - n.id }.isSuccess }
            val failed = nodes.size - done.size
            // [then] also when only some went through (it names the failures): the Undo of a delete is for those.
            if (then != null && done.isNotEmpty()) then(done, failed)
            else if (failed > 0) toast(app, app.getString(R.string.n_failed, failed))
            reload()
        }
    }
    /** Undo after a delete: the rows come back (they may still be marked as leaving when the list hasn't reloaded yet). */
    fun trashed(nodes: List<FileNode>, failed: Int = 0) = Snacks.trashed(context, nodes, failed) { leaving = leaving - nodes.map { it.id }.toSet(); reload() }
    val modifiable = selected.filter(canModify)
    val barCanModify = modifiable.isNotEmpty()
    val onSend = {
        val files = selected.filter { !it.isDir }
        if (files.isEmpty()) toast(context, context.getString(R.string.send_files_only))
        else scope.launch { runCatching { sendManyToApp(context, files) }.onFailure { if (it !is kotlinx.coroutines.CancellationException) toast(context, actionError(context, it)) } }
        Unit
    }
    val onFavorite = { bulkAct(selected.filter { !it.favorite }) { star(it, true) } }
    val onMove: (() -> Unit)? = if (!barCanModify) null else ({ if (modifiable.isNotEmpty()) bulk = "move" })
    // Straight to the trash, no question: it can be restored from Deleted files (only deleting from there asks).
    val onDelete: (() -> Unit)? = if (!barCanModify) null else ({ if (modifiable.isNotEmpty()) bulkAct(modifiable, leave = true, then = ::trashed) { trash(it) } })
    run {
        val starred = selected.filter { it.favorite }
        SideEffect {
            host.actions = if (!selecting) null else SelectionActions(
                count = selected.size, onClose = { selectedIds = emptyList() }, onSelectAll = { selectedIds = shown.map { it.id } },
                onSend = onSend, onFavorite = onFavorite,
                onUnfavorite = if (starred.isEmpty()) null else ({ bulkAct(starred, leave = unstarLeaves) { star(it, false) } }),
                onMove = onMove, onDelete = onDelete,
                onRemoveRecent = if (fromRecent && Services.session.user.value?.recentRemove == true)
                    ({ bulkAct(selected, leave = true, then = { done, _ -> Snacks.removedFromRecent(context, done.size) }) { Services.api.removeRecent(it.id) } }) else null)
        }
        DisposableEffect(host) { onDispose { host.actions = null } }
        // The list as it is now (a refresh may have added files since this started collecting).
        val current by rememberUpdatedState(shown)
        LaunchedEffect(host) { host.selectAll.collect { selectedIds = current.map { it.id } } }
    }

    @Composable
    fun LazyItemScope.FileRow(node: FileNode, first: Boolean, last: Boolean) {
        val isSelected = node.id in selectedSet
        val rowColor by animateColorAsState(if (isSelected) glass.selected else glass.selected.copy(alpha = 0f), label = "row")
        PanelRow(
            modifier = Modifier.animateItem().panel(first, last).drawBehind { if (rowColor.alpha > 0f) drawRect(rowColor) }.combinedClickable(onClick = { open(node) }, onLongClick = { longPress(node) }),
            leading = { FileLead(node) },
            // Everything in "Shared with you" is shared: no mark there (the owner says it). A ticked row's name is blue.
            title = { NameWithBadges(node, sharedMark = subtitlePerson == null, color = if (isSelected) MaterialTheme.colorScheme.primary else Color.Unspecified) },
            detail = {
                val text = subtitle(node) ?: rowDetails(context, node)
                val person = subtitlePerson?.invoke(node)
                if (person == null) Text(text, maxLines = 1, overflow = TextOverflow.Ellipsis)
                // One Text with the picture inside it, so a long name is cut like any other line.
                else Text(buildAnnotatedString { appendInlineContent("person", "\u200B"); append(" "); append(text) },
                    maxLines = 1, overflow = TextOverflow.Ellipsis,
                    inlineContent = mapOf("person" to InlineTextContent(Placeholder(18.sp, 18.sp, PlaceholderVerticalAlign.TextCenter)) {
                        Avatar(person.first, 18.dp, person.second, person.third)
                    }))
            },
            // While selecting, a checkbox at the end takes the place of ⋮ (the same 48 dp, so nothing shifts).
            trailing = {
                Crossfade(selecting, label = "menu or checkbox") { on ->
                    if (on) Checkbox(isSelected, onCheckedChange = { toggle(node) })
                    else IconButton(onClick = { sheetFor = node }) { Icon(Icons.Outlined.MoreVert, stringResource(R.string.actions_for, shownName(node.name)), tint = MaterialTheme.colorScheme.onSurfaceVariant) }
                }
            },
        )
    }

    Box(Modifier.fillMaxSize()) {
        if (shown.isEmpty()) empty()
        // Switching between list and grid cross-fades; rows glide to their new place when files come, go or are re-sorted.
        else AnimatedContent(grid, transitionSpec = { (fadeIn(tween(220, delayMillis = 90)) + scaleIn(tween(220, delayMillis = 90), initialScale = 0.98f)) togetherWith fadeOut(tween(90)) },
            label = "list or grid") { asGrid ->
        if (asGrid) NodeGrid(shown, onOpen = open, onActions = { longPress(it) }, selected = if (selecting) selectedSet else null)
        // Room at the end so the last row's ⋮ is never stuck under the + button or the selection bar.
        // One panel made of its rows (see [panel]): it stays a lazy list, however long.
        else LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 96.dp + LocalEndSpace.current)) {
            itemsIndexed(shown, key = { _, it -> it.id }, contentType = { _, _ -> "file" }) { i, node -> FileRow(node, i == 0, i == shown.lastIndex) }
        }
        }
    }
    sheetFor?.let { node ->
        NodeActions(node, nav, canModify(node), reload, scope, onSelect = { selectedIds = listOf(node.id) }, unstarLeaves = unstarLeaves, fromRecent = fromRecent,
            onLeaving = { on -> leaving = if (on) leaving + node.id else leaving - node.id }, onTrashed = { trashed(listOf(node)) }) { sheetFor = null }
    }
    when (bulk) {
        "move" -> FolderPicker(stringResource(R.string.move_copy_n, modifiable.size), modifiable.map { it.id }.toSet(), onDismiss = { bulk = null }) { dest, copy ->
            bulk = null
            bulkAct(modifiable) { if (copy) Services.api.copy(it.id, dest) else Services.api.move(it.id, dest) }
        }
    }
}

/** A row's leading picture: a 40 dp thumbnail for pictures (when there is one), else the file's type icon. */
@Composable
fun FileLead(node: FileNode, size: Dp = 40.dp) {
    if (!node.isDir && THUMB_TYPES.matches(node.mime) && node.mime.startsWith("image/"))
        NodePicture(node, Modifier.size(size).clip(RoundedCornerShape(8.dp)), iconFraction = 1f)
    else if (!node.isDir && node.mime.startsWith("video/")) {
        // A frame of the video with a small play mark, once the app has one (else the video icon).
        val picture = rememberPicture(node)
        Box(Modifier.size(size), contentAlignment = Alignment.Center) {
            NodePicture(node, Modifier.fillMaxSize().clip(RoundedCornerShape(8.dp)), iconFraction = 1f, picture = picture)
            if (picture.model != null) PlayMark(Modifier.align(Alignment.Center), 18.dp)
        }
    }
    else FileTile(node, size)
}

/** The play mark on a video's picture: a white triangle on a dark disc, readable on any frame. */
@Composable
fun PlayMark(modifier: Modifier = Modifier, size: Dp = 24.dp) =
    Box(modifier.size(size).clip(androidx.compose.foundation.shape.CircleShape).background(Color.Black.copy(alpha = 0.55f)), contentAlignment = Alignment.Center) {
        Icon(Icons.Filled.PlayArrow, null, tint = Color.White, modifier = Modifier.size(size * 0.7f))
    }

/** The name, then small marks for a favourite, a shared item and one kept offline (each spoken by TalkBack). */
@Composable
fun NameWithBadges(node: FileNode, sharedMark: Boolean = true, color: Color = Color.Unspecified) = Row(verticalAlignment = Alignment.CenterVertically) {
    Text(shownName(node.name), Modifier.weight(1f, fill = false), color = color, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
    val mark = Modifier.padding(start = 6.dp).size(16.dp)
    if (node.favorite) Icon(Icons.Filled.Star, stringResource(R.string.favorite), mark, tint = FavoriteColor)
    if (sharedMark && node.shared) Icon(Icons.Outlined.People, stringResource(R.string.shared), mark, tint = MaterialTheme.colorScheme.onSurfaceVariant)
    if (Services.offline.isPinned(node.id)) Icon(Icons.Outlined.DownloadForOffline, stringResource(R.string.available_offline), mark, tint = MaterialTheme.colorScheme.onSurfaceVariant)
}

/** Moves a file or folder to the trash, and takes it out of the lists the app has in memory (no screen shows it again before it has reloaded). */
private suspend fun trash(node: FileNode) {
    Services.api.delete(node.id)
    ListCache.forget(node.id)
}

/** Sets or removes a star, and tells the Favorites list (see [ListCache.starred]). */
private suspend fun star(node: FileNode, on: Boolean) {
    Services.api.setFavorite(node.id, on)
    ListCache.starred(node.id, on)
}

/**
 * The actions of one file or folder, as a sheet. In a list, [onLeaving] takes the row out at once (true) when an
 * action removes the file from that list (delete, leaving a share, and with [unstarLeaves] removing the star), and
 * puts it back (false) when the server refused.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NodeActions(
    node: FileNode, nav: NavController, canModify: Boolean, reload: () -> Unit, scope: CoroutineScope, onSelect: (() -> Unit)? = null,
    unstarLeaves: Boolean = false, onLeaving: (Boolean) -> Unit = {},
    /** Shown from Recent: offers "Remove from Recent" (only Recent changes, the file stays; server 2.13+). */
    fromRecent: Boolean = false,
    /** After a delete went through: the snackbar (with Undo). By default it reloads with [reload]. */
    onTrashed: (() -> Unit)? = null, onClose: () -> Unit,
) {
    val context = LocalContext.current
    val app = context.applicationContext // for work that goes on after this screen is gone
    val me by Services.session.user.collectAsStateWithLifecycle()
    val isOwner = node.owner == me?.id
    var dialog by rememberSaveable { mutableStateOf<String?>(null) }
    // The sheet stays open while the system "Save" screen is up and closes when it answers: this launcher lives in the
    // sheet, so closing the sheet first unregistered it and the answer was lost — the picker had already created the
    // file, which then stayed empty (0 KB).
    val saveAs = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument(saveType(if (node.isDir) node.name + ".zip" else node.name))) { uri ->
        onClose()
        // App scope, like uploads: leaving the screen mid-download must not leave an empty file behind either.
        if (uri != null) Services.appScope.launch {
            // Its own name per save: two saves of the same item at once shared one file, and the first to end
            // deleted it under the other.
            val tmp = File(app.cacheDir, "save-${node.id}-${java.util.UUID.randomUUID()}")
            try {
                Transfers.download(node.name + if (node.isDir) ".zip" else "", if (node.isDir) "application/zip" else node.mime, if (node.isDir) -1 else node.size) { progress ->
                    Services.api.download(node.id, tmp, progress)
                }
                withContext(Dispatchers.IO) {
                    val out = app.contentResolver.openOutputStream(uri) ?: error(app.getString(R.string.failed))
                    out.use { o -> tmp.inputStream().use { it.copyTo(o) } }
                }
                toast(app, app.getString(R.string.saved))
            } catch (e: Exception) {
                // Don't leave the empty file the picker created behind.
                withContext(Dispatchers.IO + kotlinx.coroutines.NonCancellable) {
                    runCatching { android.provider.DocumentsContract.deleteDocument(app.contentResolver, uri) }
                }
                if (e !is kotlinx.coroutines.CancellationException) toast(app, e.message ?: app.getString(R.string.failed))
            } finally {
                withContext(Dispatchers.IO + kotlinx.coroutines.NonCancellable) { tmp.delete() }
            }
        }
    }

    /** [leave]: the action takes the file out of the list it is shown in. */
    fun act(leave: Boolean = false, done: (() -> Unit)? = null, block: suspend () -> Unit) {
        onClose()
        if (leave) onLeaving(true)
        // In the app's scope: in the screen's own, rotating the phone or leaving the folder stopped the action (making
        // a folder available offline ended half-way). reload() does nothing once the screen is gone.
        Services.appScope.launch {
            try { block(); done?.invoke() } catch (e: Exception) {
                if (leave) onLeaving(false)
                toast(app, actionError(app, e))
            }
            reload()
        }
    }

    // The actions in four groups (board 09): Select; sharing, getting and keeping the file; changing it; deleting it.
    // Fully open at once (board 09): half-open, Delete was below the screen's edge.
    if (dialog == null) ModalBottomSheet(onDismissRequest = onClose, sheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        val failed = stringResource(R.string.failed)
        Column(Modifier.verticalScroll(rememberScrollState())) {
            SheetFileHeader(node)
            onSelect?.let { select ->
                SheetDivider()
                SheetAction(stringResource(R.string.select), Icons.Outlined.CheckBox) { onClose(); select() }
            }
            SheetDivider()
            // Links and people in one sheet (it replaced "Share link", "Share with people" and "Manage sharing").
            if (isOwner) {
                SheetAction(stringResource(R.string.share), Icons.Outlined.Share) { dialog = "share" }
                // Copies the file's public link, making one first when it has none: "public" says who can open it.
                SheetAction(stringResource(R.string.copy_public_link), Icons.Outlined.Link) { dialog = "copylink" }
            }
            SheetAction(stringResource(if (node.isDir) R.string.download_zip else R.string.download), Icons.Outlined.Download) { saveAs.launch(node.name + if (node.isDir) ".zip" else "") }
            if (!node.isDir) SheetAction(stringResource(R.string.send_to), Icons.AutoMirrored.Outlined.Send) { onClose(); scope.launch { runCatching { sendToApp(context, node) }.onFailure { if (it is kotlinx.coroutines.CancellationException) throw it; toast(context, actionError(context, it)) } } }
            if (!node.isDir) SheetAction(stringResource(R.string.open_with), Icons.AutoMirrored.Outlined.OpenInNew) { onClose(); scope.launch { runCatching { openExternally(context, node) }.onFailure { if (it is kotlinx.coroutines.CancellationException) throw it; toast(context, actionError(context, it)) } } }
            if (Services.offline.isPinned(node.id)) SheetAction(stringResource(R.string.remove_offline), Icons.Outlined.CloudOff) { act { Services.offline.unpin(node.id) } }
            else SheetAction(stringResource(R.string.make_offline), Icons.Outlined.DownloadForOffline) { act { Services.offline.pin(node); toast(app, app.getString(R.string.available_offline)) } }
            SheetAction(stringResource(if (node.favorite) R.string.remove_favorite else R.string.add_favorite), if (node.favorite) Icons.Filled.Star else Icons.Outlined.StarOutline) {
                act(leave = unstarLeaves && node.favorite) { star(node, !node.favorite) }
            }
            // Recent only: out of Recent, nothing else happens to the file (Delete, below, is the one that trashes it).
            if (fromRecent && me?.recentRemove == true) SheetAction(stringResource(R.string.remove_from_recent), Icons.Outlined.HistoryToggleOff) {
                act(leave = true, done = { Snacks.removedFromRecent(app, 1) }) { Services.api.removeRecent(node.id) }
            }
            SheetDivider()
            if (canModify) {
                SheetAction(stringResource(R.string.rename), Icons.Outlined.Edit) { dialog = "rename" }
                SheetAction(stringResource(R.string.move_or_copy), Icons.AutoMirrored.Outlined.DriveFileMove) { dialog = "move" }
            }
            SheetAction(stringResource(R.string.details), Icons.Outlined.Info) { dialog = "details" }
            val leave = node.shareId?.takeIf { node.shareType == "user" }
            if (canModify || leave != null) SheetDivider()
            // Straight to the trash, no question: it can be restored from Deleted files (only deleting from there asks),
            // and the snackbar offers Undo.
            if (canModify) SheetAction(stringResource(R.string.delete), Icons.Outlined.Delete, danger = true) {
                act(leave = true, done = { onTrashed?.invoke() ?: Snacks.trashed(app, listOf(node), reload = reload) }) { trash(node) }
            }
            leave?.let { sid ->
                SheetAction(stringResource(R.string.leave_share), Icons.AutoMirrored.Outlined.Logout, danger = true) { act(leave = true) { Services.api.deleteShare(sid) } }
            }
            Spacer(Modifier.height(16.dp))
        }
    }

    when (dialog) {
        "rename" -> TextPrompt(stringResource(R.string.rename), node.name, confirm = stringResource(R.string.rename), keepExtension = !node.isDir, onDismiss = onClose) { name -> act { Services.api.rename(node.id, name) } }
        "move" -> FolderPicker(stringResource(R.string.move_copy_title, shownName(node.name)), setOf(node.id), onDismiss = onClose) { dest, copy -> act { if (copy) Services.api.copy(node.id, dest) else Services.api.move(node.id, dest) } }
        "share" -> SharingSheet(node) { act {} } // reloads: the row's "shared" mark may have changed
        "details" -> DetailsDialog(node, onClose)
        // The file's link to the clipboard: the one it has, else a new one when this server's rules allow a link
        // without a password or end date; else the sharing sheet, where those are filled in.
        "copylink" -> LaunchedEffect(node.id) {
            when (val r = SharingWork.quickLink(app, node).await()) {
                is QuickLink.Url -> {
                    // A link made just now is news (the file is shared from now on): a snackbar says so on every version.
                    copyText(context, r.url, say = !r.created)
                    if (r.created) toast(app, app.getString(R.string.link_created_copied))
                    act {}
                }
                QuickLink.NeedsSheet -> dialog = "share"
                is QuickLink.Failed -> { onClose(); toast(app, r.message) }
            }
        }
    }
}

@Composable
fun FolderPicker(title: String, exclude: Set<Long>, onDismiss: () -> Unit, onPick: (Long, Boolean) -> Unit) {
    val rootId = Services.session.user.value?.rootId ?: return
    var current by remember { mutableStateOf(rootId) }
    var listing by remember { mutableStateOf<NodeListing?>(null) }
    LaunchedEffect(current) { listing = runCatching { Services.api.node(current) }.getOrNull() }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
        text = {
            Column {
                val files = stringResource(R.string.tab_files)
                Text(listing?.breadcrumb?.joinToString(" / ") { shownName(it.name).ifEmpty { files } } ?: "…", style = MaterialTheme.typography.labelLarge)
                LazyColumn(Modifier.heightIn(max = 320.dp)) {
                    listing?.node?.parentId?.let { parent ->
                        item { ListItem(modifier = Modifier.clickable { current = parent }, colors = settingsRowColors(), headlineContent = { Text("..") }, leadingContent = { Icon(Icons.Outlined.Folder, null) }) }
                    }
                    items(listing?.children.orEmpty().filter { it.isDir && it.id !in exclude }, key = { it.id }) { d ->
                        ListItem(modifier = Modifier.clickable { current = d.id }, colors = settingsRowColors(), headlineContent = { Text(shownName(d.name)) }, leadingContent = { FileIcon(d, Modifier.size(24.dp)) })
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = { onPick(current, false) }) { Text(stringResource(R.string.move_here)) } },
        dismissButton = {
            Row {
                TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) }
                TextButton(onClick = { onPick(current, true) }) { Text(stringResource(R.string.copy_here)) }
            }
        },
    )
}

// ---------------------------------------------------------------- list screens

/** Home → Favorites → See all: starred files and folders (folders first, by name). */
@Composable
fun FavoritesScreen(nav: NavController) {
    val selection = remember { SelectionHost() }
    GlassScaffold(topBar = { selection.actions?.let { SelectionTopBar(it) } ?: BackTopBar(stringResource(R.string.tab_favorites), nav) }) { pad ->
        NodeListContent(nav, "favorites", Modifier.padding(pad), selection)
    }
}

/** Home → Recent → See all: the files changed lately, newest first. ⋮ → Clear Recent (server 2.13+) empties the list. */
@Composable
fun RecentScreen(nav: NavController) {
    val context = LocalContext.current
    val selection = remember { SelectionHost() }
    val me by Services.session.user.collectAsStateWithLifecycle()
    var asking by rememberSaveable { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    GlassScaffold(topBar = {
        selection.actions?.let { SelectionTopBar(it) } ?: BackTopBar(stringResource(R.string.recent), nav) {
            if (me?.recentRemove == true) Box {
                IconButton(onClick = { menu = true }) { Icon(Icons.Outlined.MoreVert, stringResource(R.string.more)) }
                GlassMenu(menu, { menu = false }) {
                    DropdownMenuItem({ Text(stringResource(R.string.clear_recent)) }, leadingIcon = { Icon(Icons.Outlined.HistoryToggleOff, null) },
                        onClick = { menu = false; asking = true })
                }
            }
        }
    }) { pad ->
        NodeListContent(nav, "recent", Modifier.padding(pad), selection)
    }
    if (asking) ConfirmDialog(stringResource(R.string.clear_recent_title), stringResource(R.string.clear_recent_text), stringResource(R.string.clear_recent), { asking = false }) {
        asking = false
        val app = context.applicationContext
        // The server's "recent" event reloads this list (and Home, and the person's other devices).
        Services.appScope.launch {
            runCatching { Services.api.clearRecent() }
                .onSuccess { Snacks.show(app, app.getString(R.string.recent_cleared)) }
                .onFailure { toast(app, actionError(app, it)) }
        }
    }
}

/** "Update now" on Available offline: one run at a time, in the app's scope (rotation and leaving the screen keep it). */
object OfflineNow {
    var running by mutableStateOf(false)
        private set
    /** Goes up after every run, so the screen counts again. */
    var runs by mutableIntStateOf(0)
        private set

    fun start(context: Context) {
        if (running) return
        val app = context.applicationContext
        running = true
        Services.appScope.launch {
            try {
                val n = Services.offline.sync()
                toast(app, if (n == 0) app.getString(R.string.offline_synced) else app.resources.getQuantityString(R.plurals.offline_n_updated, n, n))
            } catch (e: CancellationException) { throw e } catch (e: Exception) {
                toast(app, e.message ?: app.getString(R.string.failed))
            } finally { running = false; runs++ }
        }
    }
}

/**
 * More → Available offline: what is kept on this phone (how much, and how much space), Update now, and the files and
 * folders themselves. Without a connection a banner says the saved copies still open.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OfflineScreen(nav: NavController) {
    val context = LocalContext.current
    val selection = remember { SelectionHost() }
    val connection by Connection.state.collectAsStateWithLifecycle()
    val count by produceState<Int?>(null, OfflineNow.runs) { Services.offline.ready(); value = Services.offline.pinned.size }
    val bytes by produceState<Long?>(null, OfflineNow.runs) { value = withContext(Dispatchers.IO) { Services.offline.usedBytes() } }
    GlassScaffold(topBar = { selection.actions?.let { SelectionTopBar(it) } ?: BackTopBar(stringResource(R.string.available_offline), nav) }) { pad ->
        Column(Modifier.padding(pad).fillMaxSize()) {
            if (connection == Connection.State.OFFLINE) OfflineBanner(stringResource(R.string.offline_banner_files))
            val n = count
            if (n != null && n > 0) {
                val colors = MaterialTheme.colorScheme
                Row(Modifier.padding(horizontal = 16.dp, vertical = 8.dp).fillMaxWidth().panel().padding(14.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    ColorTile(Icons.Outlined.DownloadForOffline, T.tileOffline, 36.dp)
                    Column(Modifier.padding(start = 14.dp, end = 8.dp).weight(1f).semantics(mergeDescendants = true) { }) {
                        Text(pluralStringResource(R.plurals.offline_n_items, n, n), style = MaterialTheme.typography.titleMedium)
                        Text(stringResource(R.string.offline_summary, formatSize(bytes ?: 0)), style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant)
                    }
                    OutlinedButton(enabled = !OfflineNow.running && connection != Connection.State.OFFLINE, onClick = { OfflineNow.start(context) }) {
                        if (OfflineNow.running) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                        else Text(stringResource(R.string.offline_sync_now))
                    }
                }
            }
            NodeListContent(nav, "offline", Modifier.weight(1f), selection)
        }
    }
}

/**
 * The files of one [kind] ("favorites", "shared-in", "shared-out", "offline"): the last known list at once, refreshed
 * in the background and on live updates. The Favorites tab, the two sides of the Shared tab, and Available offline.
 */
@Composable
fun NodeListContent(nav: NavController, kind: String, modifier: Modifier = Modifier, host: SelectionHost) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var items by remember { mutableStateOf(ListCache.list(kind)) }
    var error by remember { mutableStateOf<String?>(null) }
    val me by Services.session.user.collectAsStateWithLifecycle()
    var outgoing by remember { mutableStateOf<Map<Long, String>>(emptyMap()) }

    suspend fun load() {
        try {
            items = when (kind) {
                "favorites" -> Services.api.favorites()
                "recent" -> Services.api.recent()
                "shared-in" -> Services.api.sharedWithMe()
                // People and groups only: links have their own side (Shared → Links).
                "shared-out" -> Services.api.sharedByMe().filter { it.type != "link" }.also { list ->
                    outgoing = list.groupBy { it.nodeId }.mapValues { (_, s) -> s.joinToString { if (it.type == "group") it.shareWith ?: "" else it.shareWithName?.ifBlank { null } ?: it.shareWith ?: "" } }
                }.mapNotNull { it.node }.distinctBy { it.id }
                "offline" -> coroutineScope {
                    Services.offline.ready()
                    var gone = false
                    Services.offline.pinned.map { id ->
                        async {
                            try {
                                Services.api.node(id).node
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                // Deleted on the server (its own 404): not shown as if it were still there. The sync
                                // below removes the copy once it has made sure this server is the account's.
                                if (e is io.cloudy.app.data.ApiException && e.said && e.status == 404) { gone = true; null }
                                // Without a connection: as last seen online. Folders used to drop out of the list (only files were known).
                                else withContext(Dispatchers.IO) { Services.offline.savedItem(id) }
                            }
                        }
                    }.awaitAll().filterNotNull().also {
                        if (gone) Services.appScope.launch { runCatching { Services.offline.sync() } }
                    }
                }
                else -> emptyList()
            }.also { ListCache.putList(kind, it) }
            error = null
        } catch (e: Exception) { if (items == null) error = e.message }
    }
    // Available offline: read again when the pins change (a sync that found a pinned item deleted on the server used to
    // leave it in this list until the screen was opened again).
    val pins = if (kind == "offline") Services.offline.pinnedNow else null
    LaunchedEffect(kind, pins) { load() }
    LaunchedEffect(kind) {
        // Recent also when a file was opened on another device (it moved to the top there).
        if (kind != "offline") Live.events.filter { it.folders.isNotEmpty() || it.shares || (kind == "recent" && it.recent) }.collectLatest { delay(400); load() }
    }
    // A star set or removed in the app (the server sends no live update for it); the first value is the count as it is now.
    LaunchedEffect(kind) { if (kind == "favorites") ListCache.stars.drop(1).collectLatest { load() } }
    var refreshing by remember { mutableStateOf(false) }
    PullToRefreshBox(isRefreshing = refreshing, onRefresh = { scope.launch { refreshing = true; load(); refreshing = false } }, modifier = modifier.fillMaxSize()) {
        val list = items
        val empty: @Composable () -> Unit = {
            if (kind == "favorites") EmptyState(Icons.Outlined.StarOutline, stringResource(R.string.favorites_empty_text), title = stringResource(R.string.favorites_empty_title))
            else if (kind == "recent") EmptyState(Icons.Outlined.History, stringResource(R.string.home_recent_empty), title = stringResource(R.string.recent_empty_title))
            else when (kind) {
                "shared-in" -> EmptyState(Icons.Outlined.People, stringResource(R.string.shared_in_empty_text), title = stringResource(R.string.shared_in_empty_title))
                "shared-out" -> EmptyState(Icons.Outlined.Share, stringResource(R.string.shared_out_empty_text), title = stringResource(R.string.shared_out_empty_title))
                "offline" -> EmptyState(Icons.Outlined.DownloadForOffline, stringResource(R.string.offline_empty_text), title = stringResource(R.string.offline_empty_title))
                else -> EmptyState(Icons.Outlined.FolderOpen, stringResource(R.string.nothing_here))
            }
        }
        when {
            error != null && list == null -> EmptyState(Icons.Outlined.CloudOff, error!!) { scope.launch { load() } }
            list == null -> Loading()
            list.isEmpty() -> empty()
            else -> NodeList(list, nav, canModify = { it.owner == me?.id }, reload = { scope.launch { load() } }, scope = scope, unstarLeaves = kind == "favorites", fromRecent = kind == "recent", empty = empty, host = host, subtitle = { n ->
                when (kind) {
                    "shared-in" -> listOfNotNull(shownName(n.ownerName ?: n.owner), if (n.isDir) null else formatSize(n.size),
                        context.getString(if (n.canEdit == true) R.string.can_edit else R.string.view_only)).joinToString(" · ")
                    "shared-out" -> context.getString(R.string.with_targets, shownName(outgoing[n.id] ?: ""))
                    else -> null
                }
            }, subtitlePerson = if (kind == "shared-in") { n -> Triple(n.ownerName ?: n.owner, n.owner, n.ownerAvatar) } else null)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SearchScreen(nav: NavController) {
    val scope = rememberCoroutineScope()
    var q by rememberSaveable { mutableStateOf("") }
    var results by remember { mutableStateOf<List<FileNode>>(emptyList()) }
    // The query [results] belong to: while a newer one runs, "No matches" isn't claimed for it yet.
    var searched by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var reloadKey by remember { mutableIntStateOf(0) }
    var filter by rememberSaveable { mutableStateOf(TypeFilter.ALL) }
    val me by Services.session.user.collectAsStateWithLifecycle()
    val focus = remember { FocusRequester() }
    val filesLabel = stringResource(R.string.tab_files) // where files at the top level are
    LaunchedEffect(Unit) { focus.requestFocus() } // open the keyboard right away
    LaunchedEffect(q, reloadKey) {
        val query = q.trim()
        if (query.isEmpty()) { results = emptyList(); searched = null; error = null; return@LaunchedEffect }
        kotlinx.coroutines.delay(250)
        try { results = Services.api.search(query); error = null }
        catch (e: Exception) { if (e is kotlinx.coroutines.CancellationException) throw e; error = e.message; results = emptyList() }
        searched = query
    }
    val selection = remember { SelectionHost() }
    GlassScaffold(topBar = {
        // While results are selected their bar takes the search field's place (what was typed stays).
        selection.actions?.let { SelectionTopBar(it) } ?: GlassTopBar(
            title = { SearchField(q, { q = it }, stringResource(R.string.search_files), Modifier.padding(end = 12.dp).height(48.dp).focusRequester(focus)) },
            navigationIcon = { IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.back)) } },
        )
    }) { pad ->
        // imePadding: edge-to-edge, so the results must end above the keyboard themselves (the last ones were under it).
        Column(Modifier.padding(pad).consumeWindowInsets(pad).imePadding()) {
            TypeFilterRow(filter) { filter = it }
            val shown = results.filter(filter.matches)
            when {
                q.isNotBlank() && searched != q.trim() && shown.isEmpty() -> Loading()
                error != null && q.isNotBlank() -> EmptyState(Icons.Outlined.CloudOff, error!!)
                q.isNotBlank() && shown.isEmpty() -> EmptyState(Icons.Outlined.Search, stringResource(R.string.no_matches_text), title = stringResource(R.string.no_matches))
                // Results include files shared with you: only your own can be renamed, moved or deleted (as in Favorites).
                else -> NodeList(shown, nav, canModify = { it.owner == me?.id }, reload = { reloadKey++ }, scope = scope, host = selection,
                    subtitle = { shownName(it.path?.trim('/')?.ifEmpty { null } ?: filesLabel) })
            }
        }
    }
}

@Suppress("unused")
private val keepWidth = Modifier.width(0.dp)
