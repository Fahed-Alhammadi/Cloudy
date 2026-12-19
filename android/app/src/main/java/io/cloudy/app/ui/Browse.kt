package io.cloudy.app.ui

import androidx.compose.runtime.produceState
import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.clickable
import android.app.Activity
import android.content.Context
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.StringRes
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Sort
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.outlined.CloudDone
import androidx.compose.material.icons.outlined.GridView
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.automirrored.outlined.ViewList
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import com.google.mlkit.vision.documentscanner.GmsDocumentScannerOptions
import com.google.mlkit.vision.documentscanner.GmsDocumentScanning
import com.google.mlkit.vision.documentscanner.GmsDocumentScanningResult
import io.cloudy.app.R
import io.cloudy.app.Services
import io.cloudy.app.data.FileNode
import java.text.Collator
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.outlined.Circle
import androidx.compose.foundation.layout.height
import androidx.compose.material3.TextButton
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material.icons.outlined.DownloadForOffline

// ---------------------------------------------------------------- list / grid and sort order

/** How folders are shown on this phone: list or grid, and the sort order (folders always first). */
class ViewPrefs(context: Context) {
    private val prefs = context.getSharedPreferences("view", Context.MODE_PRIVATE)
    var grid: Boolean
        get() = prefs.getBoolean("grid", false)
        set(v) = prefs.edit().putBoolean("grid", v).apply()
    var sort: String
        get() = prefs.getString("sort", "name") ?: "name"
        set(v) = prefs.edit().putString("sort", v).apply()
}

val SORTS = listOf("name" to R.string.sort_name, "modified" to R.string.sort_modified, "size" to R.string.sort_size)

fun sortNodes(items: List<FileNode>, sort: String): List<FileNode> {
    val collator = Collator.getInstance() // the language's alphabet order (accents, Arabic…)
    val byKey: Comparator<FileNode> = when (sort) {
        "modified" -> compareByDescending { it.mtime }
        "size" -> compareByDescending { it.size }
        else -> Comparator { a, b -> collator.compare(a.name, b.name) }
    }
    return items.sortedWith(compareByDescending<FileNode> { it.isDir }.then(byKey))
}

private val SORT_SHORT = mapOf("name" to R.string.sort_short_name, "modified" to R.string.sort_short_modified, "size" to R.string.sort_short_size)

/** The row under a folder's header: the sort order (a menu) at the start, list/grid at the end. */
@Composable
fun SortRow(grid: Boolean, sort: String, onGrid: (Boolean) -> Unit, onSort: (String) -> Unit, onSelectAll: (() -> Unit)? = null) {
    var menu by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().height(48.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        val current = stringResource(SORT_SHORT[sort] ?: R.string.sort_short_name)
        val spoken = stringResource(R.string.sort_by, current)
        Box(Modifier.weight(1f)) {
            TextButton(onClick = { menu = true }, modifier = Modifier.semantics { contentDescription = spoken },
                colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.onSurfaceVariant)) {
                Icon(Icons.AutoMirrored.Outlined.Sort, null, Modifier.size(18.dp))
                Text(current, Modifier.padding(start = 8.dp))
            }
            DropdownMenu(menu, { menu = false }) {
                SORTS.forEach { (key, label) ->
                    DropdownMenuItem({ Text(stringResource(label)) }, leadingIcon = { RadioButton(sort == key, null) },
                        onClick = { menu = false; onSort(key) })
                }
            }
        }
        // While selecting (see SelectionHost): "Select all" in place of the list/grid switch.
        if (onSelectAll != null) TextButton(onClick = onSelectAll) { Text(stringResource(R.string.select_all)) }
        else IconButton(onClick = { onGrid(!grid) }) {
            if (grid) Icon(Icons.AutoMirrored.Outlined.ViewList, stringResource(R.string.view_list), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            else Icon(Icons.Outlined.GridView, stringResource(R.string.view_grid), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/** Types the server makes thumbnails of (server/src/thumbs.ts THUMBABLE). */
internal val THUMB_TYPES = Regex("^(image/(jpeg|png|gif|webp|avif|heic|heif|tiff)|application/pdf)$")

/**
 * Where a file's picture comes from: the server's small thumbnail (pictures and PDFs, server 1.19+) instead of the
 * whole picture, so a grid of photos loads a few hundred KB instead of many MB. A picture without one (BMP, a file the
 * server could not read, an older server) falls back to the picture itself (up to 20 MB); anything else has none
 * ([model] null: show the type icon). [onError] moves on to the next source.
 */
class PictureSource(val model: Any?, val onError: () -> Unit)

@Composable
fun rememberPicture(node: FileNode): PictureSource {
    if (node.mime.startsWith("video/") && !node.isDir && node.size > 0) return rememberVideoFrame(node)
    val user by Services.session.user.collectAsStateWithLifecycle()
    val serverThumbs = user?.thumbnails == true
    val isImage = node.mime.startsWith("image/") && node.size in 1..20_000_000
    val thumb = serverThumbs && node.size > 0 && THUMB_TYPES.matches(node.mime)
    var stage by remember(node.id, node.etag, thumb) { mutableIntStateOf(if (thumb) 0 else 1) } // 0 thumbnail, 1 picture, 2 icon
    val local = if (isImage) Services.offline.localFile(node) else null
    val model: Any? = when {
        local != null -> local
        stage == 0 -> Services.api.thumbUrl(node)
        stage == 1 && isImage -> Services.api.downloadUrl(node.id, inline = true, version = node.etag)
        else -> null
    }
    return PictureSource(model) { if (local == null) stage = if (stage == 0 && isImage) 1 else 2 }
}

/** A video's picture: a frame taken by the app (see [VideoFrames]); null until it is there, or when there is none. */
@Composable
private fun rememberVideoFrame(node: FileNode): PictureSource {
    val context = LocalContext.current
    val frame by produceState(VideoFrames.cached(context, node), node.id, node.etag) {
        if (value == null) value = VideoFrames.frame(context.applicationContext, node)
    }
    return PictureSource(frame) {}
}

/**
 * The file's picture filling [modifier] (cropped), with its type icon until it has loaded and when it has none.
 * [iconFraction]: how much of the box the icon takes.
 */
@Composable
fun NodePicture(node: FileNode, modifier: Modifier, iconFraction: Float = 0.6f, picture: PictureSource = rememberPicture(node)) {
    var loaded by remember(picture.model) { mutableStateOf(false) }
    Box(modifier, contentAlignment = Alignment.Center) {
        if (picture.model == null || !loaded) FileIcon(node, Modifier.fillMaxSize(iconFraction))
        if (picture.model != null) AsyncImage(picture.model, node.name, Modifier.fillMaxSize(), contentScale = ContentScale.Crop,
            onSuccess = { loaded = true }, onError = { picture.onError() })
    }
}

/** Tiles with image thumbnails; tap opens, long-press or ⋮ shows the actions. [selected] non-null = selection mode. */
@Composable
fun NodeGrid(items: List<FileNode>, onOpen: (FileNode) -> Unit, onActions: (FileNode) -> Unit, selected: Set<Long>? = null) {
    // Bigger tiles on tablets (a 10-inch screen would otherwise show ten tiny columns).
    LazyVerticalGrid(GridCells.Adaptive(if (wideWindow()) 148.dp else 112.dp), Modifier.fillMaxSize(),
        contentPadding = androidx.compose.foundation.layout.PaddingValues(start = 12.dp, top = 4.dp, end = 12.dp, bottom = 96.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        items(items, key = { it.id }) { node ->
            NodeTile(node, Modifier.animateItem(), onOpen = { onOpen(node) }, onActions = { onActions(node) },
                selecting = selected != null, isSelected = selected?.contains(node.id) == true)
        }
    }
}

/** One file as a tile in the grid: its picture (or type icon) with the name under it. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun NodeTile(
    node: FileNode, modifier: Modifier = Modifier, onOpen: () -> Unit, onActions: () -> Unit,
    selecting: Boolean = false, isSelected: Boolean = false,
) {
    val picture = rememberPicture(node)
    val tileColor by animateColorAsState(if (isSelected) MaterialTheme.colorScheme.secondaryContainer else androidx.compose.ui.graphics.Color.Transparent, label = "tile")
    Column(modifier.clip(RoundedCornerShape(12.dp))
        .background(tileColor)
        .combinedClickable(onClick = onOpen, onLongClick = onActions)
        // While selecting, TalkBack says whether each tile is ticked (the list rows have a checkbox for it).
        .then(if (selecting) Modifier.semantics { this.selected = isSelected } else Modifier)
        .padding(4.dp)) {
        Box(Modifier.fillMaxWidth().aspectRatio(1f).clip(RoundedCornerShape(12.dp)).background(MaterialTheme.colorScheme.surfaceContainerHigh)) {
            NodePicture(node, Modifier.fillMaxSize(), iconFraction = 0.5f, picture = picture)
            if (node.mime.startsWith("video/") && picture.model != null) PlayMark(Modifier.align(Alignment.Center), 32.dp)
            // Badges and the ⋮ button sit on small discs, so they stay readable on any photo.
            val disc = MaterialTheme.colorScheme.surface.copy(alpha = 0.86f)
            val pinned = Services.offline.isPinned(node.id)
            val starred = node.favorite
            if (starred || pinned) Row(Modifier.align(Alignment.TopStart).padding(6.dp).clip(CircleShape).background(disc).padding(4.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                if (starred) Icon(Icons.Filled.Star, stringResource(R.string.favorite), tint = FavoriteColor, modifier = Modifier.size(16.dp))
                if (pinned) Icon(Icons.Outlined.DownloadForOffline, stringResource(R.string.available_offline), tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(16.dp))
            }
            if (selecting) Icon(
                if (isSelected) Icons.Filled.CheckCircle else Icons.Outlined.Circle, null,
                tint = if (isSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline,
                modifier = Modifier.align(Alignment.TopEnd).padding(6.dp).clip(CircleShape).background(disc).size(24.dp),
            // 48 dp to tap, a 28 dp disc to look at.
            ) else Box(Modifier.align(Alignment.TopEnd).size(48.dp).clip(CircleShape).clickable(role = androidx.compose.ui.semantics.Role.Button, onClick = onActions),
                contentAlignment = Alignment.Center) {
                Box(Modifier.size(28.dp).clip(CircleShape).background(if (picture.model != null) disc else androidx.compose.ui.graphics.Color.Transparent), contentAlignment = Alignment.Center) {
                    Icon(Icons.Outlined.MoreVert, stringResource(R.string.actions_for, node.name), tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(20.dp))
                }
            }
        }
        Text(node.name, Modifier.fillMaxWidth().padding(top = 4.dp), maxLines = 2, overflow = TextOverflow.Ellipsis,
            textAlign = TextAlign.Center, style = MaterialTheme.typography.bodyMedium)
    }
}

// ---------------------------------------------------------------- search filters

private val DOCUMENT = Regex("pdf|^text/|json|xml|msword|officedocument|opendocument|rtf|presentation|spreadsheet")

enum class TypeFilter(@StringRes val label: Int, val matches: (FileNode) -> Boolean) {
    ALL(R.string.filter_all, { true }),
    FOLDERS(R.string.filter_folders, { it.isDir }),
    IMAGES(R.string.filter_images, { it.mime.startsWith("image/") }),
    VIDEOS(R.string.filter_videos, { it.mime.startsWith("video/") }),
    AUDIO(R.string.filter_audio, { it.mime.startsWith("audio/") }),
    DOCUMENTS(R.string.filter_documents, { !it.isDir && DOCUMENT.containsMatchIn(it.mime) }),
}

@Composable
fun TypeFilterRow(selected: TypeFilter, onSelect: (TypeFilter) -> Unit) {
    Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        TypeFilter.entries.forEach { f -> FilterChip(selected == f, { onSelect(f) }, label = { Text(stringResource(f.label)) }) }
    }
}

// ---------------------------------------------------------------- document scanner

/**
 * Google's document scanner (Play services): edge detection, cleanup, several pages → one PDF.
 * It runs in its own screen, so the app needs no camera permission. Returns a function that starts it.
 */
@Composable
fun rememberDocumentScanner(onPdf: (Uri) -> Unit): () -> Unit {
    val context = LocalContext.current
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { r ->
        if (r.resultCode == Activity.RESULT_OK) GmsDocumentScanningResult.fromActivityResultIntent(r.data)?.pdf?.uri?.let(onPdf)
    }
    val client = remember {
        GmsDocumentScanning.getClient(GmsDocumentScannerOptions.Builder()
            .setGalleryImportAllowed(true)
            .setResultFormats(GmsDocumentScannerOptions.RESULT_FORMAT_PDF)
            .setScannerMode(GmsDocumentScannerOptions.SCANNER_MODE_FULL)
            .build())
    }
    return {
        val activity = context.findActivity()
        if (activity != null) client.getStartScanIntent(activity)
            .addOnSuccessListener { launcher.launch(IntentSenderRequest.Builder(it).build()) }
            .addOnFailureListener { toast(context, context.getString(R.string.scan_unavailable, it.message ?: "")) }
    }
}
