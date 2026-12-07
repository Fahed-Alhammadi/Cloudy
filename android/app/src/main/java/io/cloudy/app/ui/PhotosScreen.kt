package io.cloudy.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.outlined.CloudDone
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.CloudSync
import androidx.compose.material.icons.outlined.PhotoLibrary
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import io.cloudy.app.R
import io.cloudy.app.Services
import io.cloudy.app.data.ApiException
import io.cloudy.app.data.FileNode
import io.cloudy.app.data.Live
import java.text.SimpleDateFormat
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.launch

/** What the Photos tab showed last (all pages read so far and where the next starts): back at once on return. */
private object PhotosCache {
    /** Server and user it belongs to (Session.accountId): the same user id on another server is another account. */
    var account: String? = null
    var items: List<FileNode>? = null
    var next: String? = null
}

/** The cached timeline, only when it belongs to the account signed in now. */
private fun cachedPhotos(): List<FileNode>? = PhotosCache.items.takeIf { PhotosCache.account != null && PhotosCache.account == Services.session.accountId }

/** Signed out: the timeline goes with the account. */
fun forgetPhotos() { PhotosCache.account = null; PhotosCache.items = null; PhotosCache.next = null }

private const val PAGE = 150

/**
 * The Photos tab (board 05): every picture and video in the account, newest first by the date taken (else the
 * file's date), under one header per day, three to a row (more on wide windows). Pages of [PAGE] are read as the
 * list nears its end; a tap opens the viewer. While Camera backup is on, a chip on top says how it's doing.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PhotosScreen(nav: NavController) {
    val scope = rememberCoroutineScope()
    var items by remember { mutableStateOf(cachedPhotos()) }
    var next by remember { mutableStateOf(if (cachedPhotos() != null) PhotosCache.next else null) }
    var error by remember { mutableStateOf<String?>(null) }
    /** The server has no /api/photos (before 2.6): Try again would not help. */
    var unsupported by remember { mutableStateOf(false) }
    var refreshing by remember { mutableStateOf(false) }
    var loadingMore by remember { mutableStateOf(false) }
    /** The next page failed: the end of the list offers Try again instead of a spinner. */
    var moreFailed by remember { mutableStateOf(false) }
    val account = remember { Services.session.accountId }

    fun keep(list: List<FileNode>, cursor: String?) {
        if (account == null || account != Services.session.accountId) return // signed out (or in as someone else) meanwhile
        items = list; next = cursor
        PhotosCache.account = account; PhotosCache.items = list; PhotosCache.next = cursor
    }
    /** The first page again: replaces what is shown (later pages are read again as the list is scrolled). */
    suspend fun loadFirst() {
        try {
            val page = Services.api.photos(limit = PAGE)
            // Keep the pages already read below the first one, when the first page still ends where it did.
            val old = items.orEmpty()
            val tail = if (page.next != null && old.size > PAGE) old.drop(PAGE).filter { o -> page.items.none { it.id == o.id } } else emptyList()
            if (tail.isNotEmpty() && old.getOrNull(PAGE - 1)?.id == page.items.lastOrNull()?.id) keep(page.items + tail, next)
            else keep(page.items, page.next)
            error = null; unsupported = false
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            if ((e as? ApiException)?.status == 404) unsupported = true
            else if (items == null) error = e.message
        }
    }
    suspend fun loadMore() {
        val cursor = next ?: return
        if (loadingMore) return
        loadingMore = true
        moreFailed = false
        try {
            val page = Services.api.photos(after = cursor, limit = PAGE)
            val seen = items.orEmpty().mapTo(HashSet()) { it.id }
            keep(items.orEmpty() + page.items.filter { it.id !in seen }, page.next)
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            moreFailed = true
        } finally { loadingMore = false }
    }
    LaunchedEffect(Unit) { loadFirst() }
    LaunchedEffect(Unit) { Live.events.filter { it.folders.isNotEmpty() }.collectLatest { delay(600); loadFirst() } }

    val wide = wideWindow()
    val grid = rememberLazyGridState()
    // Near the end: the next page.
    val nearEnd by remember { derivedStateOf { grid.layoutInfo.visibleItemsInfo.lastOrNull()?.index?.let { it >= grid.layoutInfo.totalItemsCount - 30 } == true } }
    LaunchedEffect(grid) { snapshotFlow { nearEnd }.distinctUntilChanged().filter { it }.collect { loadMore() } }

    Scaffold(topBar = {
        TabHeader(stringResource(R.string.tab_photos)) {
            IconButton(onClick = { nav.navigate("search") }) { Icon(Icons.Outlined.Search, stringResource(R.string.search)) }
        }
    }) { pad ->
        PullToRefreshBox(isRefreshing = refreshing, onRefresh = { scope.launch { refreshing = true; loadFirst(); refreshing = false } },
            modifier = Modifier.padding(pad).fillMaxSize()) {
            val list = items
            when {
                // Same words as the iPhone app.
                unsupported && list == null -> EmptyState(Icons.Outlined.PhotoLibrary, stringResource(R.string.photos_old_server_text), stringResource(R.string.photos_old_server_title))
                list == null && error != null -> EmptyState(Icons.Outlined.CloudOff, error!!, onRetry = { scope.launch { loadFirst() } })
                list == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
                list.isEmpty() -> Box(Modifier.fillMaxSize()) {
                    BackupChip(nav)
                    EmptyState(Icons.Outlined.PhotoLibrary, stringResource(R.string.photos_empty_text), stringResource(R.string.photos_empty_title))
                }
                else -> {
                    val days = remember(list) { byDay(list) }
                    LazyVerticalGrid(
                        columns = if (wide) GridCells.Adaptive(140.dp) else GridCells.Fixed(3),
                        state = grid, modifier = Modifier.fillMaxSize(),
                        horizontalArrangement = Arrangement.spacedBy(2.dp), verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        item(key = "chip", span = { GridItemSpan(maxLineSpan) }, contentType = "chip") { BackupChip(nav) }
                        days.forEach { (day, photos) ->
                            item(key = "day-$day", span = { GridItemSpan(maxLineSpan) }, contentType = "day") { DayHeader(day, photos.size) }
                            items(photos, key = { it.id }, contentType = { "photo" }) { node -> PhotoTile(node) { nav.navigate("preview/${node.id}") } }
                        }
                        if (next != null) item(key = "more", span = { GridItemSpan(maxLineSpan) }, contentType = "more") {
                            Box(Modifier.fillMaxWidth().heightIn(min = 64.dp), contentAlignment = Alignment.Center) {
                                if (moreFailed && !loadingMore) TextButton(onClick = { scope.launch { loadMore() } }) {
                                    Icon(Icons.Outlined.Refresh, null, Modifier.size(18.dp)); Text(stringResource(R.string.try_again), Modifier.padding(start = 8.dp))
                                }
                                else CircularProgressIndicator(Modifier.size(24.dp))
                            }
                        }
                    }
                }
            }
        }
    }
}

/** The items grouped by the day they were taken, in this phone's time zone, newest first (the server's order). */
private fun byDay(items: List<FileNode>): List<Pair<LocalDate, List<FileNode>>> {
    val zone = ZoneId.systemDefault()
    val out = LinkedHashMap<LocalDate, MutableList<FileNode>>()
    for (n in items) {
        val day = runCatching { Instant.parse(n.at ?: n.mtime).atZone(zone).toLocalDate() }.getOrNull() ?: LocalDate.MIN
        out.getOrPut(day) { mutableListOf() }.add(n)
    }
    return out.map { it.key to it.value }
}

@Composable
private fun DayHeader(day: LocalDate, count: Int) {
    val today = LocalDate.now()
    val title = when (day) {
        today -> stringResource(R.string.today)
        today.minusDays(1) -> stringResource(R.string.yesterday)
        LocalDate.MIN -> ""
        else -> {
            val pattern = android.text.format.DateFormat.getBestDateTimePattern(Locale.getDefault(), if (day.year == today.year) "EEEMMMd" else "EEEMMMdyyyy")
            SimpleDateFormat(pattern, Locale.getDefault()).format(java.util.Date.from(day.atStartOfDay(ZoneId.systemDefault()).toInstant()))
        }
    }
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(title, Modifier.weight(1f).semantics { heading() }, style = MaterialTheme.typography.titleMedium)
        Text(pluralStringResource(R.plurals.n_items, count, count), style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** One square: the picture (the server's preview, else the picture itself), or the type icon; videos show their length. */
@Composable
private fun PhotoTile(node: FileNode, onClick: () -> Unit) {
    val length = node.duration?.takeIf { it > 0 }?.let { formatDuration(it) }
    val label = if (length != null) "${node.name}, ${stringResource(R.string.video_length, length)}" else node.name
    Box(Modifier.aspectRatio(1f).background(MaterialTheme.colorScheme.surfaceContainerHigh)
        .clickable(role = Role.Image, onClick = onClick).semantics { contentDescription = label }) {
        NodePicture(node, Modifier.fillMaxSize(), iconFraction = 0.4f)
        if (length != null || node.mime.startsWith("video/")) Row(
            Modifier.align(Alignment.TopEnd).padding(6.dp).clip(RoundedCornerShape(6.dp)).background(Color.Black.copy(alpha = 0.45f))
                .padding(horizontal = 6.dp, vertical = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(Icons.Filled.PlayArrow, null, tint = Color.White, modifier = Modifier.size(14.dp))
            if (length != null) Text(length, Modifier.padding(start = 2.dp), color = Color.White, style = MaterialTheme.typography.labelMedium)
        }
    }
}

private fun formatDuration(seconds: Double): String {
    val s = seconds.toLong()
    return if (s >= 3600) "%d:%02d:%02d".format(s / 3600, s % 3600 / 60, s % 60) else "%d:%02d".format(s / 60, s % 60)
}

/** "Camera backup on · up to date" (or what it is doing) while backup is on; nothing when it is off. */
@Composable
private fun BackupChip(nav: NavController) {
    val status = rememberBackupStatus()
    if (status.state == BackupState.OFF) return
    val line = status.line()
    val text = when (status.state) {
        BackupState.ON -> stringResource(R.string.backup_chip, stringResource(R.string.backup_chip_up_to_date))
        BackupState.RUNNING -> stringResource(R.string.backup_chip, stringResource(R.string.backup_chip_running))
        else -> stringResource(R.string.backup_chip, line.text.lowercase(Locale.getDefault()))
    }
    val icon = when (status.state) {
        BackupState.ON -> Icons.Outlined.CloudDone
        BackupState.RUNNING -> Icons.Outlined.CloudSync
        else -> line.icon
    }
    val colors = MaterialTheme.colorScheme
    Box(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 4.dp)) {
        Row(Modifier.clip(RoundedCornerShape(8.dp)).background(colors.surfaceContainerHigh).clickable(role = Role.Button) { nav.navigate("backup") }
            .padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(icon, null, tint = if (line.good) colors.onSurfaceVariant else line.color, modifier = Modifier.size(18.dp))
            Text(text, Modifier.padding(start = 8.dp), style = MaterialTheme.typography.labelLarge, color = colors.onSurfaceVariant)
        }
    }
}
