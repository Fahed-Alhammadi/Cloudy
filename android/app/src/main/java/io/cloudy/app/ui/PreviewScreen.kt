package io.cloudy.app.ui

import androidx.compose.foundation.layout.size
import androidx.compose.ui.unit.sp
import io.cloudy.app.R
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.res.stringResource
import androidx.activity.compose.BackHandler
import android.graphics.Bitmap
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import androidx.annotation.OptIn
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.rememberTransformableState
import androidx.compose.foundation.gestures.transformable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.Mutex
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.BoxWithConstraints
import io.cloudy.app.data.Office
import androidx.compose.material.icons.outlined.Save
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.DeleteForever
import androidx.compose.material.icons.outlined.DeleteSweep
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Restore
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.MediaItem
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.ui.PlayerView
import androidx.navigation.NavController
import coil3.compose.AsyncImage
import io.cloudy.app.Services
import io.cloudy.app.data.FileNode
import io.cloudy.app.data.TrashItem
import io.cloudy.app.data.shownName
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

/**
 * Types that are text although they are not "text/…" (the web app's list, viewer.js). Not every type with "xml" in its
 * name: Word, Excel and PowerPoint files are "…openxmlformats…" ZIP archives. They opened in the text editor whenever
 * the server's list of office previews was not loaded (offline, or a server without LibreOffice), and Save would have
 * stored the garbled text over the document.
 */
private val TEXT_TYPES = Regex("^application/((.+\\+)?(json|xml)|(x-)?(javascript|yaml|sh)|sql|toml)$")

private fun kindOf(n: FileNode): String = when {
    Office.canPreview(n) -> "office"
    Regex("^image/(png|jpeg|gif|webp|bmp|heic|avif)$").matches(n.mime) -> "image"
    n.mime.startsWith("video/") || n.mime.startsWith("audio/") -> "media"
    n.mime == "application/pdf" -> "pdf"
    (n.mime.startsWith("text/") || TEXT_TYPES.matches(n.mime)) && n.size <= 1_000_000 -> "text"
    else -> "other"
}

@kotlin.OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PreviewScreen(nav: NavController, id: Long) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var node by remember { mutableStateOf<FileNode?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var sheet by rememberSaveable { mutableStateOf(false) }
    var canEdit by remember { mutableStateOf(false) }
    var dirty by remember { mutableStateOf(false) } // the text editor has unsaved changes
    var confirmLeave by remember { mutableStateOf(false) }
    val barSave = remember { mutableStateOf<EditorSave?>(null) } // the text editor's Save, while it has no room for its own row
    var notedOpen by rememberSaveable { mutableStateOf(false) } // once per opening, not again after a rotation
    BackHandler(enabled = dirty) { confirmLeave = true }
    LaunchedEffect(id) {
        runCatching { Services.api.node(id) }
            .onSuccess {
                node = it.node; canEdit = it.perm != "read"
                // The file goes to the top of Recent. Best effort, in the app's scope so leaving at once still sends it.
                if (!notedOpen && !it.node.isDir) {
                    notedOpen = true
                    Services.appScope.launch { runCatching { Services.api.noteOpened(id) } }
                }
            }
            .onFailure { e ->
                // No connection: open the downloaded copy of an "available offline" file, read-only. Not a file the
                // server says is gone (deleted, or no longer shared): it said so, and the list it came from reloads.
                val gone = e is io.cloudy.app.data.ApiException && e.said && e.status == 404
                val saved = if (gone) null else withContext(Dispatchers.IO) { Services.offline.ready(); Services.offline.savedNode(id) }
                if (saved == null) error = actionError(context, e) else { node = saved; toast(context, context.getString(R.string.offline_saved_copy)) }
            }
    }

    GlassScaffold(above = true, topBar = {
        GlassTopBar(
            title = { Text(shownName(node?.name ?: ""), maxLines = 1, overflow = TextOverflow.Ellipsis) },
            navigationIcon = { IconButton(onClick = { if (dirty) confirmLeave = true else nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.back)) } },
            actions = {
                barSave.value?.let { SaveButton(it) }
                node?.let { IconButton(onClick = { sheet = true }) { Icon(Icons.Outlined.MoreVert, stringResource(R.string.actions)) } }
            },
        )
    }) { pad ->
        Box(Modifier.padding(pad).consumeWindowInsets(pad).fillMaxSize()) {
            val n = node
            when {
                error != null -> EmptyState(Icons.Outlined.CloudOff, error!!)
                n == null -> Loading()
                else -> when (kindOf(n)) {
                    "image" -> ZoomableImage(n)
                    "media" -> MediaPlayer(n)
                    "pdf" -> PdfView(n)
                    "office" -> PdfView(n, preview = true)
                    "text" -> TextView(n, canEdit, barSave, onDirty = { dirty = it }) { saved -> node = saved }
                    else -> Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(24.dp), contentAlignment = Alignment.Center) { Column(Modifier.widthIn(max = 440.dp).fillMaxWidth().panel(radius = 24.dp).padding(28.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                        FileTile(n, 88.dp)
                        Text(shownName(n.name), style = MaterialTheme.typography.titleLarge, textAlign = androidx.compose.ui.text.style.TextAlign.Center, modifier = Modifier.padding(top = 20.dp))
                        Text(formatSize(n.size), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp))
                        PrimaryButton(onClick = { scope.launch { runCatching { openExternally(context, n) }.onFailure { if (it is kotlinx.coroutines.CancellationException) throw it; toast(context, actionError(context, it)) } } },
                            modifier = Modifier.padding(top = 16.dp)) {
                            Icon(Icons.AutoMirrored.Outlined.OpenInNew, null); Text("  " + stringResource(R.string.open_with))
                        } }
                    }
                }
            }
        }
    }
    if (confirmLeave) ConfirmDialog(stringResource(R.string.discard_title), stringResource(R.string.discard_text), stringResource(R.string.discard), { confirmLeave = false }) {
        confirmLeave = false
        dirty = false
        nav.popBackStack()
    }
    if (sheet) node?.let { n ->
        // After an action the file is read again: a new name or favorite shows here, and a file that was deleted
        // or moved away (gone from this place) closes the preview instead of staying on screen.
        NodeActions(n, nav, canModify = n.owner == Services.session.user.value?.id, reload = {
            scope.launch {
                runCatching { Services.api.node(id) }
                    .onSuccess { if (it.node.parentId != n.parentId) nav.popBackStack() else node = it.node }
                    .onFailure { if (it is io.cloudy.app.data.ApiException && it.said && it.status == 404) nav.popBackStack() }
            }
        }, scope = scope) { sheet = false }
    }
}

@Composable
private fun ZoomableImage(n: FileNode) {
    var scale by remember { mutableFloatStateOf(1f) }
    var offset by remember { mutableStateOf(androidx.compose.ui.geometry.Offset.Zero) }
    val state = rememberTransformableState { _, zoom, pan, _ ->
        scale = (scale * zoom).coerceIn(1f, 6f)
        offset = if (scale == 1f) androidx.compose.ui.geometry.Offset.Zero else offset + pan
    }
    val model: Any = Services.offline.localFile(n) ?: Services.api.downloadUrl(n.id, inline = true, version = n.etag)
    Box(Modifier.fillMaxSize().background(Color.Black).transformable(state)) {
        AsyncImage(model = model, contentDescription = shownName(n.name), contentScale = ContentScale.Fit,
            modifier = Modifier.fillMaxSize().graphicsLayer(scaleX = scale, scaleY = scale, translationX = offset.x, translationY = offset.y))
    }
}

/**
 * Keeps the player across rotation (scoped to this screen's back-stack entry), so turning the phone to watch a video
 * in landscape doesn't restart it from the beginning.
 */
@OptIn(UnstableApi::class)
class PlayerHolder(app: android.app.Application) : androidx.lifecycle.AndroidViewModel(app) {
    private var player: ExoPlayer? = null

    fun player(n: FileNode): ExoPlayer = player ?: ExoPlayer.Builder(getApplication())
        // DefaultDataSource: a copy kept offline is a file:// address, which OkHttp alone can't read (pinned videos
        // and songs did not play at all); http(s) still goes through the app's OkHttp client.
        .setMediaSourceFactory(DefaultMediaSourceFactory(DefaultDataSource.Factory(getApplication(), OkHttpDataSource.Factory(Services.api.http))))
        .build().apply {
            val local = Services.offline.localFile(n)
            setMediaItem(MediaItem.fromUri(local?.toURI()?.toString() ?: Services.api.downloadUrl(n.id, inline = true)))
            prepare()
            playWhenReady = true
        }.also { player = it }

    override fun onCleared() { player?.release(); player = null }
}

@OptIn(UnstableApi::class)
@Composable
private fun MediaPlayer(n: FileNode) {
    val holder: PlayerHolder = androidx.lifecycle.viewmodel.compose.viewModel()
    val player = remember(holder) { holder.player(n) }
    // Pauses when the app goes to the background (there's no media notification to stop it from there), but not
    // for the stop that is part of a rotation.
    val activity = LocalContext.current.findActivity()
    androidx.lifecycle.compose.LifecycleEventEffect(androidx.lifecycle.Lifecycle.Event.ON_STOP) {
        if (activity?.isChangingConfigurations != true) player.pause()
    }
    AndroidView({ PlayerView(it).apply { this.player = player } }, Modifier.fillMaxSize().background(Color.Black),
        onRelease = { it.player = null })
}

/** A PDF, or with [preview] an office document converted to PDF by the server. Cached per file version. */
@Composable
private fun PdfView(n: FileNode, preview: Boolean = false) {
    val context = LocalContext.current
    var doc by remember { mutableStateOf<PdfDoc?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(n.id, n.etag) {
        try {
            val file = withContext(Dispatchers.IO) {
                (if (preview) null else Services.offline.localFile(n)) ?: File(context.cacheDir, "pdf/${n.id}-${io.cloudy.app.data.SafeName.etag(n.etag)}.pdf").also {
                    if (!it.exists()) it.parentFile?.listFiles()?.filter { f -> f.name.startsWith("${n.id}-") }?.forEach { f -> f.delete() }
                }
            }
            if (!file.exists()) {
                if (preview) Services.api.downloadUrlTo(Services.api.previewUrl(n.id), file) else Services.api.download(n.id, file)
            }
            doc = withContext(Dispatchers.IO) { PdfDoc(file) }
        } catch (e: Exception) { error = if (preview) context.getString(R.string.preview_unavailable, e.message ?: "") else e.message }
    }
    DisposableEffect(doc) { val d = doc; onDispose { d?.close() } }
    val d = doc
    when {
        error != null -> EmptyState(Icons.Outlined.CloudOff, error!!)
        d == null -> Loading()
        else -> BoxWithConstraints(Modifier.fillMaxSize()) {
            val widthPx = with(LocalDensity.current) { maxWidth.roundToPx() }.coerceIn(480, 1600)
            // Pages render on demand as they scroll into view, one at a time.
            LazyColumn(Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                items(d.pageCount) { i ->
                    var bmp by remember(i) { mutableStateOf<Bitmap?>(null) }
                    LaunchedEffect(i, widthPx) { bmp = d.render(i, widthPx) }
                    val b = bmp
                    if (b != null) Image(b.asImageBitmap(), stringResource(R.string.page_n, i + 1), Modifier.fillMaxWidth(), contentScale = ContentScale.FillWidth)
                    else Box(Modifier.fillMaxWidth().aspectRatio(d.aspect(i)).background(Color.White))
                }
            }
        }
    }
}

/** An open PDF; renders single pages on a background thread (PdfRenderer allows one open page at a time). */
private class PdfDoc(file: File) {
    private val fd = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
    private val renderer = PdfRenderer(fd)
    private val lock = Mutex()
    private val aspects = HashMap<Int, Float>()
    private var closed = false
    val pageCount = renderer.pageCount

    /** Width / height of page [i] (A4 portrait until the page has been opened once). */
    fun aspect(i: Int): Float = aspects[i] ?: (1f / 1.414f)

    suspend fun render(i: Int, width: Int): Bitmap? = lock.withLock {
        if (closed) return@withLock null
        withContext(Dispatchers.IO) {
            renderer.openPage(i).use { p ->
                aspects[i] = p.width.toFloat() / p.height
                val bmp = Bitmap.createBitmap(width, (width.toFloat() * p.height / p.width).toInt().coerceAtLeast(1), Bitmap.Config.ARGB_8888)
                bmp.eraseColor(android.graphics.Color.WHITE)
                p.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                bmp
            }
        }
    }

    fun close() {
        // In the background, after a render in progress has finished (never block the UI thread).
        kotlinx.coroutines.CoroutineScope(Dispatchers.IO).launch { lock.withLock { closed = true; renderer.close(); fd.close() } }
    }
}

/**
 * Keeps an unsaved draft over rotation and process death. A long one does not fit the saved state (Android refuses
 * more than about 1 MB there), so it goes to a file in the app's cache and only its place is kept (it was dropped).
 */
private fun draftSaver(dir: java.io.File, id: Long) = Saver<String?, String>(
    save = { s ->
        when {
            s == null -> null
            s.length <= 100_000 -> s
            else -> runCatching {
                val f = java.io.File(dir.apply { mkdirs() }, "$id.txt")
                f.writeText(s)
                DRAFT_FILE + f.path
            }.getOrNull()
        }
    },
    restore = { saved ->
        if (saved.startsWith(DRAFT_FILE)) runCatching { java.io.File(saved.removePrefix(DRAFT_FILE)).readText() }.getOrNull() else saved
    },
)
private const val DRAFT_FILE = "\u0000draft-file:"

/** [bytes] as text when they are valid UTF-8, else null. */
internal fun strictUtf8(bytes: ByteArray): String? = runCatching {
    Charsets.UTF_8.newDecoder()
        .onMalformedInput(java.nio.charset.CodingErrorAction.REPORT)
        .onUnmappableCharacter(java.nio.charset.CodingErrorAction.REPORT)
        .decode(java.nio.ByteBuffer.wrap(bytes)).toString()
}.getOrNull()

/** What the Save button of the text editor needs, wherever it stands. */
private class EditorSave(val enabled: Boolean, val saving: Boolean, val save: () -> Unit)

@Composable
private fun SaveButton(s: EditorSave) = PrimaryButton(enabled = s.enabled && !s.saving, onClick = s.save) {
    if (s.saving) androidx.compose.material3.CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.onSurfaceVariant)
    else Icon(Icons.Outlined.Save, null, Modifier.size(18.dp))
    Text(stringResource(R.string.save), Modifier.padding(start = 8.dp))
}

/** Text file; editable (with Save) when the user may change it. Saving keeps the old content as a version. */
@kotlin.OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun TextView(n: FileNode, canEdit: Boolean, barSave: androidx.compose.runtime.MutableState<EditorSave?>, onDirty: (Boolean) -> Unit, onSaved: (FileNode) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var loaded by remember { mutableStateOf<String?>(null) }
    // The draft survives rotation (up to a size the saved-state bundle can hold); null until the file is loaded.
    val drafts = java.io.File(androidx.compose.ui.platform.LocalContext.current.cacheDir, "drafts")
    var draft by rememberSaveable(n.id, stateSaver = remember(n.id) { draftSaver(drafts, n.id) }) { mutableStateOf<String?>(null) }
    val text = draft ?: ""
    var failed by remember { mutableStateOf<String?>(null) }
    var saving by remember { mutableStateOf(false) }
    // The version this text was read from: sent with Save, so a newer save by someone else is not replaced unseen.
    var etag by rememberSaveable(n.id) { mutableStateOf(n.etag) }
    var changedElsewhere by rememberSaveable(n.id) { mutableStateOf(false) }
    // Not UTF-8 (an old Windows or Latin-1 file): shown, not edited. Saving wrote it back as UTF-8 with replacement
    // characters in place of every special one.
    var notUtf8 by remember { mutableStateOf(false) }
    LaunchedEffect(n.id) {
        runCatching {
            withContext(Dispatchers.IO) { Services.offline.localFile(n)?.readBytes() } ?: run {
                // Read before the text (the listing this screen came from may be old): if the file changes between
                // the two requests, Save asks; the other order would overwrite that change.
                val current = runCatching { Services.api.node(n.id).node.etag }.getOrNull()
                Services.api.downloadBytes(n.id).also { if (current != null && draft == null) etag = current }
            }
        }
            .onSuccess { bytes ->
                val strict = strictUtf8(bytes)
                notUtf8 = strict == null
                val text = strict ?: bytes.decodeToString()
                loaded = text; if (draft == null) draft = text
            }
            .onFailure { failed = it.message }
    }
    fun save(overwrite: Boolean) {
        saving = true
        scope.launch {
            val sent = text
            runCatching { Services.api.saveText(n.id, sent, if (overwrite) null else etag.takeIf { it.isNotEmpty() }) }
                .onSuccess { saved ->
                    loaded = sent; etag = saved.etag; onSaved(saved); toast(context, context.getString(R.string.saved))
                    // A file kept offline gets the saved text at once (it used to open the version before the edit
                    // without a connection, until the next sync). In the app's scope: leaving the editor doesn't cut it.
                    Services.appScope.launch { runCatching { Services.offline.savedEdit(saved, sent.toByteArray(Charsets.UTF_8)) } }
                }
                .onFailure {
                    if (it is io.cloudy.app.data.ApiException && it.status == 412) changedElsewhere = true
                    else toast(context, it.message ?: context.getString(R.string.save_failed))
                }
            saving = false
        }
    }
    if (changedElsewhere) androidx.compose.material3.AlertDialog(
        onDismissRequest = { changedElsewhere = false },
        title = { Text(stringResource(R.string.changed_elsewhere_title)) },
        text = { Text(stringResource(R.string.changed_elsewhere_text, shownName(n.name))) },
        confirmButton = { androidx.compose.material3.TextButton(onClick = { changedElsewhere = false; save(overwrite = true) }) { Text(stringResource(R.string.overwrite)) } },
        dismissButton = { androidx.compose.material3.TextButton(onClick = { changedElsewhere = false }) { Text(stringResource(R.string.cancel)) } },
    )
    val original = loaded
    val canEdit = canEdit && !notUtf8
    val changed = canEdit && original != null && text != original
    LaunchedEffect(changed) { onDirty(changed) }
    // A phone on its side with the keyboard open has no height for a row under the text (no line of it was to be seen):
    // Save then stands in the bar at the top.
    val saveInBar = canEdit && original != null && shortWindow() && WindowInsets.isImeVisible
    val button = EditorSave(changed, saving) { save(overwrite = false) }
    androidx.compose.runtime.SideEffect { barSave.value = if (saveInBar) button else null }
    when {
        failed != null -> EmptyState(Icons.Outlined.CloudOff, failed!!)
        original == null -> Loading()
        !canEdit -> Column(Modifier.fillMaxSize()) {
            if (notUtf8) Text(stringResource(R.string.not_utf8_read_only), Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, top = 12.dp),
                color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
            Text(original, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodyLarge.copy(fontSize = 15.sp, lineHeight = 22.sp),
                modifier = Modifier.weight(1f).fillMaxWidth().padding(start = 12.dp, end = 12.dp, bottom = 12.dp).panel().verticalScroll(rememberScrollState()).horizontalScroll(rememberScrollState()).padding(18.dp))
        }
        // imePadding: edge-to-edge, so the editor must shrink above the keyboard itself (adjustResize no longer does it).
        // The page is a panel with the text; its state and Save sit in a bar at the bottom, in reach of the
        // thumb and right above the keyboard. imePadding: edge-to-edge, so the editor shrinks above the keyboard itself.
        else -> Column(Modifier.fillMaxSize().imePadding()) {
            // Not Material's TextField: its fixed space above and below the text left one line on a phone on its side.
            androidx.compose.foundation.text.BasicTextField(
                value = text, onValueChange = { draft = it },
                textStyle = MaterialTheme.typography.bodyLarge.copy(fontFamily = FontFamily.Monospace, fontSize = 15.sp, lineHeight = 22.sp, color = MaterialTheme.colorScheme.onSurface),
                cursorBrush = androidx.compose.ui.graphics.SolidColor(MaterialTheme.colorScheme.primary),
                modifier = Modifier.weight(1f).fillMaxWidth().padding(horizontal = 12.dp).panel(),
                decorationBox = { inner -> Box(Modifier.padding(horizontal = 16.dp, vertical = if (saveInBar) 6.dp else 16.dp), propagateMinConstraints = true) { inner() } },
            )
            if (!saveInBar) Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 12.dp, top = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                val dot by androidx.compose.animation.animateColorAsState(if (changed) SettingColor.Orange.forTheme() else SettingColor.Green.forTheme(), label = "state")
                Box(Modifier.size(8.dp).background(dot, androidx.compose.foundation.shape.CircleShape))
                Text(stringResource(if (changed) R.string.unsaved_changes else R.string.saved), Modifier.weight(1f).padding(start = 10.dp),
                    color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.labelLarge)
                SaveButton(button)
            }
        }
    }
}

// ---------------------------------------------------------------- trash

@kotlin.OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TrashScreen(nav: NavController) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var items by remember { mutableStateOf<List<TrashItem>?>(null) }
    var loadError by remember { mutableStateOf<String?>(null) }
    var confirmEmpty by remember { mutableStateOf(false) }
    var purging by rememberSaveable(stateSaver = jsonSaver<TrashItem>()) { mutableStateOf<TrashItem?>(null) }
    val trashDays = Services.session.user.collectAsStateWithLifecycle().value?.trashDays
    // A failed load says so (with Try again) instead of claiming the trash is empty.
    suspend fun load() {
        runCatching { Services.api.trash() }
            .onSuccess { items = it; loadError = null }
            .onFailure { if (items == null) loadError = it.message ?: context.getString(R.string.failed) else toast(context, it.message ?: context.getString(R.string.failed)) }
    }
    LaunchedEffect(Unit) { load() }
    fun act(block: suspend () -> Unit) = scope.launch { runCatching { block() }.onFailure { toast(context, it.message ?: context.getString(R.string.failed)) }; load() }

    GlassScaffold(topBar = {
        GlassTopBar(
            title = { Text(stringResource(R.string.deleted_files)) },
            navigationIcon = { IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.back)) } },
            actions = { if (!items.isNullOrEmpty()) IconButton(onClick = { confirmEmpty = true }) { Icon(Icons.Outlined.DeleteSweep, stringResource(R.string.empty_trash)) } },
        )
    }) { pad ->
        Box(Modifier.padding(pad)) {
            val list = items
            when {
                list == null && loadError != null -> EmptyState(Icons.Outlined.CloudOff, loadError!!) { loadError = null; scope.launch { load() } }
                list == null -> Loading()
                list.isEmpty() -> EmptyState(Icons.Outlined.DeleteSweep, stringResource(R.string.trash_empty_text), title = stringResource(R.string.trash_empty_title))
                else -> LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 24.dp + LocalEndSpace.current)) {
                    // Same note as on the web: how long deleted files are kept.
                    if (trashDays != null) item {
                        Text(stringResource(R.string.trash_note, trashDays), Modifier.padding(start = 6.dp, end = 6.dp, top = 4.dp, bottom = 12.dp),
                            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    itemsIndexed(list, key = { _, it -> it.id }) { i, t ->
                        PanelRow(
                            modifier = Modifier.animateItem().panel(i == 0, i == list.lastIndex),
                            leading = { FileTile(FileNode(t.id, t.name, t.isDir, mime = t.mime)) },
                            title = { Text(shownName(t.name), maxLines = 1, overflow = TextOverflow.Ellipsis, fontWeight = FontWeight.Medium) },
                            detail = { Text("${shownName(t.originalPath ?: "")} · ${formatDate(t.deletedAt)}", maxLines = 1, overflow = TextOverflow.Ellipsis) },
                            trailing = {
                                androidx.compose.foundation.layout.Row {
                                    IconButton(onClick = { act { Services.api.restore(t.id) } }) { Icon(Icons.Outlined.Restore, stringResource(R.string.restore)) }
                                    IconButton(onClick = { purging = t }) { Icon(Icons.Outlined.DeleteForever, stringResource(R.string.delete_permanently)) }
                                }
                            },
                        )
                    }
                }
            }
        }
    }
    purging?.let { t ->
        ConfirmDialog(stringResource(R.string.delete_permanently), stringResource(R.string.purge_confirm, shownName(t.name)), stringResource(R.string.delete), { purging = null }) {
            purging = null
            act { Services.api.purge(t.id) }
        }
    }
    if (confirmEmpty) ConfirmDialog(stringResource(R.string.empty_trash), stringResource(R.string.empty_trash_text), stringResource(R.string.empty), { confirmEmpty = false }) {
        confirmEmpty = false
        act { Services.api.emptyTrash() }
    }
}
