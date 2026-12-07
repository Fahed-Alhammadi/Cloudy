package io.cloudy.app.ui

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.Crossfade
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.layout.height
import androidx.compose.material.icons.outlined.People
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.ClipData
import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyItemScope
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.DriveFileMove
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.automirrored.outlined.Send
import androidx.compose.material.icons.outlined.CloudDone
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.CreateNewFolder
import androidx.compose.material.icons.automirrored.outlined.NoteAdd
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Download
import androidx.compose.material.icons.outlined.DownloadForOffline
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.FolderOpen
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.PersonAdd
import androidx.compose.material.icons.outlined.PhotoLibrary
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Star
import androidx.compose.material.icons.outlined.StarOutline
import androidx.compose.material.icons.outlined.UploadFile
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.sp
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.Placeholder
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import androidx.navigation.NavController
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import io.cloudy.app.R
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.cloudy.app.Services
import io.cloudy.app.data.ApiException
import io.cloudy.app.data.SafeName
import androidx.compose.ui.res.stringResource
import androidx.compose.material.icons.outlined.DocumentScanner
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import io.cloudy.app.data.FileNode
import io.cloudy.app.data.NodeListing
import io.cloudy.app.data.Live
import io.cloudy.app.data.ListCache
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.withLock
import java.io.File
import java.io.IOException
import io.cloudy.app.data.BatchFile
import io.cloudy.app.data.BatchPlan
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material3.ListItemDefaults
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.foundation.layout.RowScope
import androidx.compose.ui.unit.Dp
import androidx.compose.material.icons.outlined.History

/** Upload progress shown above the file list. */
class UploadState {
    var name by mutableStateOf<String?>(null)
    var progress by mutableStateOf(0f)
    var remaining by mutableIntStateOf(0)
}

fun queryName(context: Context, uri: Uri): Pair<String, Long> {
    var name = uri.lastPathSegment ?: "file"
    var size = -1L
    context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
        if (c.moveToFirst()) {
            c.getString(0)?.let { name = it }
            if (!c.isNull(1)) size = c.getLong(1)
        }
    }
    return name to size
}

/**
 * One thing to upload. [name] replaces the item's own name (e.g. a scan saved under the name the user typed).
 * [copy]: its content, already copied into the app's cache (see [Uploads.startShared]); deleted after the upload.
 */
class UploadItem(val uri: Uri, val name: String? = null, val copy: File? = null)

/** An [UploadItem] with its name and size looked up ([size] -1: unknown). */
private class Prepared(val item: UploadItem, val name: String, val size: Long) {
    fun open(context: Context): java.io.InputStream = item.copy?.inputStream()
        ?: context.contentResolver.openInputStream(item.uri) ?: throw IOException(context.getString(R.string.cannot_read, name))
}

private suspend fun prepare(context: Context, item: UploadItem): Prepared {
    val uri = item.uri
    // Content-provider queries can take seconds (cloud-backed pickers): never on the UI thread.
    val (queried, knownSize) = try {
        withContext(Dispatchers.IO) { item.copy?.let { (item.name ?: uri.lastPathSegment ?: "file") to it.length() } ?: queryName(context, uri) }
    } catch (e: Exception) { uri.lastPathSegment.orEmpty() to -1L }
    return Prepared(item, item.name ?: queried, knownSize)
}

/**
 * Uploads [items] into [parentId]; answers how many arrived. Small files go many in one request when the server
 * can take them so ([Api.uploadBatch], server 2.3+): one by one, each cost two requests, and a folder of a few hundred
 * small files took minutes. Bigger files, files of unknown size and anything a batch could not store go one by one.
 */
suspend fun uploadUris(context: Context, parentId: Long, items: List<UploadItem>, state: UploadState): Int {
    var ok = 0
    val plan = Services.api.batchLimits()?.takeIf { items.size > 1 }?.let { BatchPlan(it) }
    val batch = ArrayList<Prepared>()
    var batching = true
    suspend fun flush() {
        if (batch.isEmpty()) return
        val files = batch.toList()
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
        val p = prepare(context, item)
        if (plan != null && p.size >= 0 && plan.small(p.size)) {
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

/** One file on its own (chunked, resumable); failures are shown. */
private suspend fun uploadOne(context: Context, parentId: Long, p: Prepared, state: UploadState): Boolean {
    var temp: File? = p.item.copy
    val name = p.name
    state.name = name
    state.progress = 0f
    try {
        // Unknown size: copy to cache first so the server gets an exact length.
        var source: () -> java.io.InputStream = { p.open(context) }
        var size = p.size
        if (size < 0) {
            val open = source
            val t = withContext(Dispatchers.IO) { File(context.cacheDir, "up-${System.nanoTime()}") }.also { temp = it }
            size = withContext(Dispatchers.IO) { open().use { i -> t.outputStream().use { i.copyTo(it) } }; t.length() }
            source = { t.inputStream() }
        }
        // keepBoth: a second "image.jpg" shared from another app, or a second scan in the same minute, is added
        // next to the first. It used to replace it without a question.
        Services.api.upload(parentId, name, size, source, { sent -> state.progress = if (size > 0) sent.toFloat() / size else 1f }, keepBoth = true)
        return true
    } catch (e: Exception) {
        if (e is kotlinx.coroutines.CancellationException) throw e
        toast(context, "$name: ${e.message}")
        return false
    } finally {
        temp?.let { withContext(Dispatchers.IO + kotlinx.coroutines.NonCancellable) { it.delete() } }
        state.remaining--
    }
}

/**
 * Small files in one request. The progress bar runs over the batch's bytes and the banner names the file being
 * sent; a file the server refused is shown like a failed single upload, and files the batch did not store (an older
 * server, the network) are sent one by one, so nothing is lost. Answers how many arrived, and whether the batch
 * failed as a whole.
 */
private suspend fun uploadBatch(context: Context, parentId: Long, files: List<Prepared>, state: UploadState): Pair<Int, Boolean> {
    val total = files.sumOf { it.size }
    var ok = 0
    var counted = 0
    var whole = false
    try {
        state.name = files[0].name
        state.progress = 0f
        var shown = 0
        val results = Services.api.uploadBatch(files.map { p -> BatchFile(parentId, p.name, p.size, keepBoth = true) { p.open(context) } }) { i, sent ->
            if (i != shown) { shown = i; state.name = files[i].name }
            state.progress = if (total > 0) sent.toFloat() / total else 1f
        }
        whole = results.all { it == null }
        for ((i, p) in files.withIndex()) {
            val r = results[i]
            if (r == null) {
                counted++ // uploadOne counts it off itself
                if (uploadOne(context, parentId, p, state)) ok++
                continue
            }
            if (r.node != null) ok++ else toast(context, "${p.name}: ${r.error ?: "HTTP ${r.status}"}")
            counted++
            state.remaining--
        }
    } finally {
        withContext(Dispatchers.IO + kotlinx.coroutines.NonCancellable) { files.forEach { it.item.copy?.delete() } }
        state.remaining -= files.size - counted
    }
    return ok to whole
}

/**
 * Uploads started from the folder screens. They run in the app's scope, one batch after the other, so going back,
 * opening another folder or rotating the phone doesn't stop them; every folder screen shows the progress.
 */
object Uploads {
    val state = UploadState()
    /** Folder ids whose upload batch finished (their screens reload, also without live updates). */
    val finished = kotlinx.coroutines.flow.MutableSharedFlow<Long>(extraBufferCapacity = 8)
    private val queue = kotlinx.coroutines.sync.Mutex()
    /** Names this process's folder of copies in the cache; whatever an earlier process left there is removed. */
    private val session = System.nanoTime().toString()
    private val copies = java.util.concurrent.atomic.AtomicLong()

    /** [nameFor] can rename an item (e.g. a scan saved under the name the user typed). */
    fun start(context: Context, parentId: Long, uris: List<Uri>, nameFor: (Uri) -> String? = { null }) {
        if (uris.isEmpty()) return
        val app = context.applicationContext
        state.remaining += uris.size
        Services.appScope.launch { run(app, parentId, uris.map { UploadItem(it, nameFor(it)) }) }
    }

    /**
     * Files another app handed over ("Share to Cloudy"). Android lets us read them only as long as the screen that
     * received them is open: after Back, the rest of a batch failed with permission errors. So their content is
     * copied into the cache right away and the uploads read the copies. Files picked in the app don't need this.
     */
    fun startShared(context: Context, parentId: Long, uris: List<Uri>) {
        if (uris.isEmpty()) return
        val app = context.applicationContext
        state.remaining += uris.size
        Services.appScope.launch { run(app, parentId, withContext(Dispatchers.IO) { copyShared(app, uris) }) }
    }

    private suspend fun run(app: Context, parentId: Long, items: List<UploadItem>) {
        val n = queue.withLock { uploadUris(app, parentId, items, state) }
        finished.tryEmit(parentId)
        toast(app, app.getString(R.string.uploaded_n_of_m, n, items.size))
    }

    private fun copyShared(app: Context, uris: List<Uri>): List<UploadItem> {
        val all = File(app.cacheDir, "shared")
        all.listFiles()?.forEach { if (it.name != session) it.deleteRecursively() }
        val dir = File(all, session).apply { mkdirs() }
        val out = ArrayList<UploadItem>()
        // A group at a time is opened first and copied after: an open file stays readable when the permission ends,
        // and opening takes a moment where copying videos can take long.
        for (group in uris.chunked(50)) {
            val opened = group.map { uri ->
                Triple(uri, runCatching { queryName(app, uri).first }.getOrNull(), runCatching { app.contentResolver.openInputStream(uri) }.getOrNull())
            }
            for ((uri, name, input) in opened) {
                // The banner already names what is being prepared, unless it is busy showing another batch.
                if (name != null && !queue.isLocked) { state.name = name; state.progress = 0f }
                val copy = File(dir, copies.incrementAndGet().toString())
                val ok = input != null && runCatching { input.use { i -> copy.outputStream().use { i.copyTo(it) } } }.isSuccess
                if (!ok) copy.delete()
                // No copy (unreadable, or no room for it): the upload tries the original and says what is wrong.
                out += UploadItem(uri, name, copy.takeIf { ok })
            }
        }
        return out
    }
}

/** The file on the device for handing to another app: the offline copy, or a download into the cache. */
internal suspend fun localCopy(context: Context, node: FileNode): Uri {
    val offline = withContext(Dispatchers.IO) { Services.offline.localFile(node) }
    val file = offline ?: File(context.cacheDir, "open/${node.id}-${SafeName.etag(node.etag)}/${SafeName.segment(node.name)}").also {
        if (!withContext(Dispatchers.IO) { it.exists() }) {
            if (node.size > 5_000_000) toast(context, context.getString(R.string.downloading_name, node.name))
            withContext(Dispatchers.IO) {
                it.parentFile?.parentFile?.listFiles()?.filter { d -> d.name.startsWith("${node.id}-") }?.forEach { d -> d.deleteRecursively() }
            }
            Services.api.download(node.id, it)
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
    context.startActivity(Intent.createChooser(intent, context.getString(R.string.send_name, node.name)))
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
@Composable
fun AddButton(folderId: Long, nav: NavController, visible: Boolean, onChanged: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var menuOpen by remember { mutableStateOf(false) }
    // Open dialogs survive rotation (TextPrompt keeps what was typed).
    var newFolder by rememberSaveable { mutableStateOf(false) }
    var newTextFile by rememberSaveable { mutableStateOf(false) }
    var scanned by rememberSaveable { mutableStateOf<Uri?>(null) } // a scanned PDF waiting for its name

    fun startUpload(uris: List<Uri>, nameFor: (Uri) -> String? = { null }) = Uploads.start(context, folderId, uris, nameFor)
    // Outside the part that hides: a picker that is open while the button goes away (the folder turned read-only,
    // the server dropped out) still delivers what was picked.
    val pickFiles = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { startUpload(it) }
    val pickMedia = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia()) { startUpload(it) }
    val scan = rememberDocumentScanner { scanned = it }

    AnimatedVisibility(visible, enter = scaleIn() + fadeIn(), exit = scaleOut() + fadeOut()) { Box {
        // The brand blue with white on it, in both themes: the tonal default was a pale button in light mode.
        FloatingActionButton(onClick = { menuOpen = true }, modifier = Modifier.sideInsets(), shape = RoundedCornerShape(16.dp),
            containerColor = cloudy.primaryFill, contentColor = androidx.compose.ui.graphics.Color.White) {
            Icon(Icons.Filled.Add, stringResource(R.string.add))
        }
        DropdownMenu(menuOpen, { menuOpen = false }) {
            DropdownMenuItem({ Text(stringResource(R.string.upload_media)) }, leadingIcon = { Icon(Icons.Outlined.PhotoLibrary, null) }, onClick = {
                menuOpen = false; pickMedia.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo))
            })
            DropdownMenuItem({ Text(stringResource(R.string.upload_files)) }, leadingIcon = { Icon(Icons.Outlined.UploadFile, null) }, onClick = {
                menuOpen = false; pickFiles.launch(arrayOf("*/*"))
            })
            DropdownMenuItem({ Text(stringResource(R.string.scan_document)) }, leadingIcon = { Icon(Icons.Outlined.DocumentScanner, null) }, onClick = {
                menuOpen = false; scan()
            })
            DropdownMenuItem({ Text(stringResource(R.string.new_folder)) }, leadingIcon = { Icon(Icons.Outlined.CreateNewFolder, null) }, onClick = {
                menuOpen = false; newFolder = true
            })
            DropdownMenuItem({ Text(stringResource(R.string.new_text_file)) }, leadingIcon = { Icon(Icons.AutoMirrored.Outlined.NoteAdd, null) }, onClick = {
                menuOpen = false; newTextFile = true
            })
        }
    } }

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
        val fileName = if ('.' in name) name else "$name.txt"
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
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).clip(RoundedCornerShape(16.dp))
            .background(MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.5f)).padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Outlined.UploadFile, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(22.dp))
            Column(Modifier.padding(start = 12.dp).weight(1f)) {
                Text(stringResource(R.string.uploading_name, lastName, last[1] as Int), style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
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
        headlineContent = { Text(stringResource(R.string.upload_shared_here, sharedUris.value.size)) },
        leadingContent = { Icon(Icons.Outlined.UploadFile, null) },
        trailingContent = {
            Row {
                TextButton(onClick = { sharedUris.value = emptyList() }) { Text(stringResource(R.string.dismiss)) }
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
    var refreshing by remember { mutableStateOf(false) }
    var selecting by remember { mutableStateOf(false) }
    val viewPrefs = remember { ViewPrefs(context) }
    var grid by remember { mutableStateOf(viewPrefs.grid) }
    var sort by remember { mutableStateOf(viewPrefs.sort) }

    /** The server can't be reached: show the folder as it was saved for offline use, if it was. */
    suspend fun unreachable(why: String?) {
        val cached = withContext(Dispatchers.IO) { Services.offline.cachedListing(folderId) }
        if (cached != null) { listing = cached; offlineMode = true } else error = context.getString(R.string.offline_error, why ?: "")
    }
    suspend fun load() {
        try {
            val l = Services.api.node(folderId)
            listing = l
            ListCache.putFolder(l)
            offlineMode = false
            error = null
            withContext(Dispatchers.IO) { if (Services.offline.hasCachedListing(folderId)) Services.offline.cacheListing(l) }
        } catch (e: ApiException) {
            // 502, 503 and 504 come from a reverse proxy while the server behind it restarts or is down: the server
            // can't be reached, the same as without a network. They used to show an error instead of the offline copy.
            if (e.status in 502..504) unreachable(e.message)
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
    val title = known?.let { n -> if (n.parentId == null) stringResource(R.string.tab_files) else n.name } ?: if (isRoot) stringResource(R.string.tab_files) else ""
    Scaffold(
        topBar = {
            Column {
                val search: @Composable RowScope.() -> Unit = {
                    IconButton(onClick = { nav.navigate("search") }) { Icon(Icons.Outlined.Search, stringResource(R.string.search)) }
                }
                // The Files tab's first screen has the large tab header; a folder inside it the bar with the back arrow.
                if (isRoot) TabHeader(title, actions = search) else BackTopBar(title, nav, actions = search)
                SortRow(grid, sort, onGrid = { grid = it; viewPrefs.grid = it }, onSort = { sort = it; viewPrefs.sort = it })
            }
        },
        floatingActionButton = { AddButton(folderId, nav, visible = canEdit && !selecting, onChanged = reload) },
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize()) {
            if (offlineMode) Text(stringResource(R.string.offline_mode), Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
                color = MaterialTheme.colorScheme.outline, style = MaterialTheme.typography.labelMedium)
            if (listing?.perm == "read") Text(stringResource(R.string.read_only_folder), Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                color = MaterialTheme.colorScheme.outline, style = MaterialTheme.typography.labelMedium)
            UploadBanner()
            if (canEdit) SharedUploadRow(sharedUris, folderId)
            PullToRefreshBox(isRefreshing = refreshing, onRefresh = { scope.launch { refreshing = true; load(); refreshing = false } }) {
                val l = listing
                val empty: @Composable () -> Unit = {
                    EmptyState(Icons.Outlined.FolderOpen, stringResource(if (canEdit) R.string.empty_folder_tap else R.string.empty_folder))
                }
                when {
                    error != null && l == null -> EmptyState(Icons.Outlined.CloudOff, error!!, onRetry = reload)
                    l == null -> Loading()
                    l.children.isNullOrEmpty() -> empty()
                    else -> {
                        // Sorted once per listing and order, not on every redraw (upload progress redraws this often).
                        val sorted = remember(l.children, sort) { sortNodes(l.children, sort) }
                        NodeList(sorted, nav, canModify = { canEdit }, reload = reload, scope = scope, grid = grid, onSelecting = { selecting = it }, empty = empty)
                    }
                }
            }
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
    /** Shown instead of a blank screen when the last row is on its way out (deleted, or its star removed). */
    empty: @Composable () -> Unit = {},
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
    fun bulkAct(nodes: List<FileNode>, leave: Boolean = false, action: suspend (FileNode) -> Unit) {
        selectedIds = emptyList()
        if (leave) leaving = leaving + nodes.map { it.id }
        // In the app's scope: in the screen's own, rotating the phone or leaving the folder stopped it half-way.
        // reload() does nothing once the screen is gone.
        val app = context.applicationContext
        Services.appScope.launch {
            val failed = nodes.count { n -> runCatching { action(n) }.onFailure { if (leave) leaving = leaving - n.id }.isFailure }
            if (failed > 0) toast(app, app.getString(R.string.n_failed, failed))
            reload()
        }
    }
    val modifiable = selected.filter(canModify)
    // What the bar showed last, for the moment it slides away (the selection is already empty then).
    val lastCount = remember { IntArray(2) { 1 } }
    if (selected.isNotEmpty()) { lastCount[0] = selected.size; lastCount[1] = if (modifiable.isEmpty()) 0 else 1 }
    val barCanModify = lastCount[1] == 1

    @Composable
    fun LazyItemScope.FileRow(node: FileNode) {
        val isSelected = node.id in selectedSet
        val rowColor by animateColorAsState(if (isSelected) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.background, label = "row")
        ListItem(
            modifier = Modifier.animateItem().combinedClickable(onClick = { open(node) }, onLongClick = { longPress(node) }),
            colors = ListItemDefaults.colors(containerColor = rowColor),
            leadingContent = {
                // Same footprint for the icon and the checkbox, so names don't shift when selection starts.
                Box(Modifier.size(40.dp), contentAlignment = Alignment.Center) {
                    Crossfade(selecting, label = "icon or checkbox") { on -> if (on) Checkbox(isSelected, onCheckedChange = { toggle(node) }) else FileLead(node) }
                }
            },
            // Everything in "Shared with you" is shared: no mark there (the owner says it).
            headlineContent = { NameWithBadges(node, sharedMark = subtitlePerson == null) },
            supportingContent = {
                val text = subtitle(node) ?: rowDetails(context, node)
                val person = subtitlePerson?.invoke(node)
                if (person == null) Text(text, maxLines = 1, overflow = TextOverflow.Ellipsis)
                // One Text with the picture inside it: ListItem counts the lines of the text under the name, and a Row
                // with the picture's own initials in it made every row three lines tall.
                else Text(buildAnnotatedString { appendInlineContent("person", "\u200B"); append(" "); append(text) },
                    maxLines = 1, overflow = TextOverflow.Ellipsis,
                    inlineContent = mapOf("person" to InlineTextContent(Placeholder(18.sp, 18.sp, PlaceholderVerticalAlign.TextCenter)) {
                        Avatar(person.first, 18.dp, person.second, person.third)
                    }))
            },
            trailingContent = {
                if (!selecting) IconButton(onClick = { sheetFor = node }) { Icon(Icons.Outlined.MoreVert, stringResource(R.string.actions_for, node.name), tint = MaterialTheme.colorScheme.onSurfaceVariant) }
            },
        )
    }

    Box(Modifier.fillMaxSize()) {
        if (shown.isEmpty()) empty()
        // Switching between list and grid cross-fades; rows glide to their new place when files come, go or are re-sorted.
        else AnimatedContent(grid, transitionSpec = { (fadeIn(tween(220, delayMillis = 60)) + scaleIn(tween(220, delayMillis = 60), initialScale = 0.98f)) togetherWith fadeOut(tween(90)) },
            label = "list or grid") { asGrid ->
        if (asGrid) NodeGrid(shown, onOpen = open, onActions = { longPress(it) }, selected = if (selecting) selectedSet else null)
        // Room at the end so the last row's ⋮ is never stuck under the + button or the selection bar.
        else LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 96.dp)) {
            items(shown, key = { it.id }, contentType = { "file" }) { node -> FileRow(node) }
        }
        }
        AnimatedVisibility(selecting, Modifier.align(Alignment.BottomCenter), enter = slideInVertically { it } + fadeIn(), exit = slideOutVertically { it } + fadeOut()) { SelectionBar(
            // The count stays while the bar slides away (the selection is already empty then).
            count = selected.size.takeIf { it > 0 } ?: lastCount[0],
            onClose = { selectedIds = emptyList() },
            onSelectAll = { selectedIds = shown.map { it.id } },
            onSend = {
                val files = selected.filter { !it.isDir }
                if (files.isEmpty()) toast(context, context.getString(R.string.send_files_only))
                else scope.launch { runCatching { sendManyToApp(context, files) }.onFailure { toast(context, it.message ?: context.getString(R.string.failed)) } }
            },
            onFavorite = { bulkAct(selected.filter { !it.favorite }) { star(it, true) } },
            onMove = if (!barCanModify) null else ({ if (modifiable.isNotEmpty()) bulk = "move" }),
            // Straight to the trash, no question: it can be restored from Deleted files (only deleting from there asks).
            onDelete = if (!barCanModify) null else ({ if (modifiable.isNotEmpty()) bulkAct(modifiable, leave = true) { trash(it) } }),
        ) }
    }
    sheetFor?.let { node ->
        NodeActions(node, nav, canModify(node), reload, scope, onSelect = { selectedIds = listOf(node.id) }, unstarLeaves = unstarLeaves,
            onLeaving = { on -> leaving = if (on) leaving + node.id else leaving - node.id }) { sheetFor = null }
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
    else FileTile(node, size)
}

/** The name, then small marks for a favourite, a shared item and one kept offline (each spoken by TalkBack). */
@Composable
fun NameWithBadges(node: FileNode, sharedMark: Boolean = true) = Row(verticalAlignment = Alignment.CenterVertically) {
    Text(node.name, Modifier.weight(1f, fill = false), maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyLarge)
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
    unstarLeaves: Boolean = false, onLeaving: (Boolean) -> Unit = {}, onClose: () -> Unit,
) {
    val context = LocalContext.current
    val app = context.applicationContext // for work that goes on after this screen is gone
    val me by Services.session.user.collectAsStateWithLifecycle()
    val isOwner = node.owner == me?.id
    var dialog by rememberSaveable { mutableStateOf<String?>(null) }
    // The sheet stays open while the system "Save" screen is up and closes when it answers: this launcher lives in the
    // sheet, so closing the sheet first unregistered it and the answer was lost — the picker had already created the
    // file, which then stayed empty (0 KB).
    val saveAs = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument(node.mime.ifEmpty { "application/octet-stream" })) { uri ->
        onClose()
        // App scope, like uploads: leaving the screen mid-download must not leave an empty file behind either.
        if (uri != null) Services.appScope.launch {
            val tmp = File(app.cacheDir, "save-${node.id}")
            try {
                Services.api.download(node.id, tmp)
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
    fun act(leave: Boolean = false, block: suspend () -> Unit) {
        onClose()
        if (leave) onLeaving(true)
        // In the app's scope: in the screen's own, rotating the phone or leaving the folder stopped the action (making
        // a folder available offline ended half-way). reload() does nothing once the screen is gone.
        Services.appScope.launch {
            try { block() } catch (e: Exception) {
                if (leave) onLeaving(false)
                toast(app, e.message ?: app.getString(R.string.failed))
            }
            reload()
        }
    }

    if (dialog == null) ModalBottomSheet(onDismissRequest = onClose) {
        Row(Modifier.padding(start = 24.dp, end = 24.dp, bottom = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            FileTile(node, 44.dp)
            Column(Modifier.padding(start = 14.dp)) {
                Text(node.name, style = MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                val details = listOfNotNull(formatWhen(node.mtime).ifEmpty { null }, if (node.isDir) null else formatSize(node.size)).joinToString(" · ")
                if (details.isNotEmpty()) Text(details, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        @Composable
        fun Item(label: Int, icon: androidx.compose.ui.graphics.vector.ImageVector, danger: Boolean = false, onClick: () -> Unit) =
            ListItem(
                modifier = Modifier.clickable(onClick = onClick), colors = ListItemDefaults.colors(containerColor = androidx.compose.ui.graphics.Color.Transparent),
                leadingContent = { Icon(icon, null, tint = if (danger) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant) },
                headlineContent = { Text(stringResource(label), color = if (danger) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface) },
            )
        val failed = stringResource(R.string.failed)
        onSelect?.let { select -> Item(R.string.select, Icons.Outlined.CheckCircle) { onClose(); select() } }
        if (!node.isDir) Item(R.string.send_to, Icons.AutoMirrored.Outlined.Send) { onClose(); scope.launch { runCatching { sendToApp(context, node) }.onFailure { if (it is kotlinx.coroutines.CancellationException) throw it; toast(context, it.message ?: failed) } } }
        if (!node.isDir) Item(R.string.open_with, Icons.AutoMirrored.Outlined.OpenInNew) { onClose(); scope.launch { runCatching { openExternally(context, node) }.onFailure { if (it is kotlinx.coroutines.CancellationException) throw it; toast(context, it.message ?: failed) } } }
        Item(if (node.isDir) R.string.save_as_zip else R.string.save_to_device, Icons.Outlined.Download) { saveAs.launch(node.name + if (node.isDir) ".zip" else "") }
        if (Services.offline.isPinned(node.id)) Item(R.string.remove_offline, Icons.Outlined.CloudOff) { act { Services.offline.unpin(node.id) } }
        else Item(R.string.make_offline, Icons.Outlined.DownloadForOffline) { act { Services.offline.pin(node); toast(app, app.getString(R.string.available_offline)) } }
        // Links and people in one sheet (it replaced "Share link", "Share with people" and "Manage sharing").
        if (isOwner) Item(R.string.share, Icons.Outlined.PersonAdd) { dialog = "share" }
        Item(if (node.favorite) R.string.remove_favorite else R.string.add_favorite, if (node.favorite) Icons.Outlined.StarOutline else Icons.Outlined.Star) {
            act(leave = unstarLeaves && node.favorite) { star(node, !node.favorite) }
        }
        if (canModify) {
            Item(R.string.rename, Icons.Outlined.Edit) { dialog = "rename" }
            Item(R.string.move_or_copy, Icons.AutoMirrored.Outlined.DriveFileMove) { dialog = "move" }
            // Straight to the trash, no question: it can be restored from Deleted files (only deleting from there asks).
            Item(R.string.delete, Icons.Outlined.Delete, danger = true) { act(leave = true) { trash(node) } }
        }
        node.shareId?.takeIf { node.shareType == "user" }?.let { sid ->
            Item(R.string.leave_share, Icons.Outlined.Delete, danger = true) { act(leave = true) { Services.api.deleteShare(sid) } }
        }
        Spacer(Modifier.heightIn(min = 24.dp))
    }

    when (dialog) {
        "rename" -> TextPrompt(stringResource(R.string.rename), node.name, confirm = stringResource(R.string.rename), onDismiss = onClose) { name -> act { Services.api.rename(node.id, name) } }
        "move" -> FolderPicker(stringResource(R.string.move_copy_title, node.name), setOf(node.id), onDismiss = onClose) { dest, copy -> act { if (copy) Services.api.copy(node.id, dest) else Services.api.move(node.id, dest) } }
        "share" -> SharingSheet(node) { act {} } // reloads: the row's "shared" mark may have changed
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
                Text(listing?.breadcrumb?.joinToString(" / ") { it.name.ifEmpty { files } } ?: "…", style = MaterialTheme.typography.labelLarge)
                LazyColumn(Modifier.heightIn(max = 320.dp)) {
                    listing?.node?.parentId?.let { parent ->
                        item { ListItem(modifier = Modifier.clickable { current = parent }, headlineContent = { Text("..") }, leadingContent = { Icon(Icons.Outlined.Folder, null) }) }
                    }
                    items(listing?.children.orEmpty().filter { it.isDir && it.id !in exclude }, key = { it.id }) { d ->
                        ListItem(modifier = Modifier.clickable { current = d.id }, headlineContent = { Text(d.name) }, leadingContent = { FileIcon(d, Modifier.size(24.dp)) })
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
    Scaffold(topBar = { BackTopBar(stringResource(R.string.tab_favorites), nav) }) { pad -> NodeListContent(nav, "favorites", Modifier.padding(pad)) }
}

/** Home → Recent → See all: the files changed lately, newest first. */
@Composable
fun RecentScreen(nav: NavController) {
    Scaffold(topBar = { BackTopBar(stringResource(R.string.recent), nav) }) { pad -> NodeListContent(nav, "recent", Modifier.padding(pad)) }
}

/** Available offline (from Settings): the files and folders kept on this phone, on a screen of their own. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OfflineScreen(nav: NavController) {
    Scaffold(topBar = {
        TopAppBar(title = { Text(stringResource(R.string.available_offline)) }, navigationIcon = {
            IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.back)) }
        })
    }) { pad -> NodeListContent(nav, "offline", Modifier.padding(pad)) }
}

/**
 * The files of one [kind] ("favorites", "shared-in", "shared-out", "offline"): the last known list at once, refreshed
 * in the background and on live updates. The Favorites tab, the two sides of the Shared tab, and Available offline.
 */
@Composable
fun NodeListContent(nav: NavController, kind: String, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var items by remember { mutableStateOf(ListCache.list(kind)) }
    var error by remember { mutableStateOf<String?>(null) }
    val me by Services.session.user.collectAsStateWithLifecycle()
    val linkWord = stringResource(R.string.link_word)
    var outgoing by remember { mutableStateOf<Map<Long, String>>(emptyMap()) }

    suspend fun load() {
        try {
            items = when (kind) {
                "favorites" -> Services.api.favorites()
                "recent" -> Services.api.recent()
                "shared-in" -> Services.api.sharedWithMe()
                "shared-out" -> Services.api.sharedByMe().also { list ->
                    outgoing = list.groupBy { it.nodeId }.mapValues { (_, s) -> s.joinToString { if (it.type == "link") linkWord else it.shareWith ?: "" } }
                }.mapNotNull { it.node }.distinctBy { it.id }
                "offline" -> coroutineScope {
                    Services.offline.ready()
                    Services.offline.pinned.map { id ->
                        async { runCatching { Services.api.node(id).node }.getOrNull() ?: Services.offline.savedNode(id) }
                    }.awaitAll().filterNotNull()
                }
                else -> emptyList()
            }.also { ListCache.putList(kind, it) }
            error = null
        } catch (e: Exception) { if (items == null) error = e.message }
    }
    LaunchedEffect(kind) { load() }
    LaunchedEffect(kind) {
        if (kind != "offline") Live.events.filter { it.folders.isNotEmpty() || it.shares }.collectLatest { delay(400); load() }
    }
    // A star set or removed in the app (the server sends no live update for it); the first value is the count as it is now.
    LaunchedEffect(kind) { if (kind == "favorites") ListCache.stars.drop(1).collectLatest { load() } }
    var refreshing by remember { mutableStateOf(false) }
    PullToRefreshBox(isRefreshing = refreshing, onRefresh = { scope.launch { refreshing = true; load(); refreshing = false } }, modifier = modifier.fillMaxSize()) {
        val list = items
        val empty: @Composable () -> Unit = {
            if (kind == "favorites") EmptyState(Icons.Outlined.StarOutline, stringResource(R.string.favorites_empty_text), title = stringResource(R.string.favorites_empty_title))
            else if (kind == "recent") EmptyState(Icons.Outlined.History, stringResource(R.string.home_recent_empty), title = stringResource(R.string.recent_empty_title))
            else EmptyState(Icons.Outlined.FolderOpen, stringResource(R.string.nothing_here))
        }
        when {
            error != null && list == null -> EmptyState(Icons.Outlined.CloudOff, error!!) { scope.launch { load() } }
            list == null -> Loading()
            list.isEmpty() -> empty()
            else -> NodeList(list, nav, canModify = { it.owner == me?.id }, reload = { scope.launch { load() } }, scope = scope, unstarLeaves = kind == "favorites", empty = empty, subtitle = { n ->
                when (kind) {
                    "shared-in" -> listOfNotNull(n.ownerName ?: n.owner, if (n.isDir) null else formatSize(n.size),
                        context.getString(if (n.canEdit == true) R.string.can_edit else R.string.view_only)).joinToString(" · ")
                    "shared-out" -> context.getString(R.string.with_targets, outgoing[n.id] ?: "")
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
    Scaffold(topBar = {
        TopAppBar(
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
                q.isNotBlank() && shown.isEmpty() -> EmptyState(Icons.Outlined.Search, stringResource(R.string.no_matches))
                // Results include files shared with you: only your own can be renamed, moved or deleted (as in Favorites).
                else -> NodeList(shown, nav, canModify = { it.owner == me?.id }, reload = { reloadKey++ }, scope = scope,
                    subtitle = { it.path?.trim('/')?.ifEmpty { null } ?: filesLabel })
            }
        }
    }
}

@Suppress("unused")
private val keepWidth = Modifier.width(0.dp)
