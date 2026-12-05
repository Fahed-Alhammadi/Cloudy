package io.cloudy.app.ui

import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.CloudUpload
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import io.cloudy.app.R
import io.cloudy.app.Services
import io.cloudy.app.data.FileNode
import io.cloudy.app.data.ListCache
import io.cloudy.app.data.Live
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/**
 * The heading a recent file goes under on Home, by the day it was last changed where this phone is: 0 Today,
 * 1 This week (the six days before today), 2 Earlier. Every file gets exactly one: a time ahead of this phone's clock
 * (set on another device) counts as today, one that can't be read as earlier.
 */
internal fun recentGroup(mtime: String, today: LocalDate, zone: ZoneId): Int {
    val day = runCatching { Instant.parse(mtime).atZone(zone).toLocalDate() }.getOrNull() ?: return 2
    return when {
        !day.isBefore(today) -> 0
        !day.isBefore(today.minusDays(6)) -> 1
        else -> 2
    }
}

/**
 * The first tab: what a short visit is for. Favorites as a strip of tiles, then the files changed last under Today,
 * This week and Earlier, a search bar on top (with the profile picture, which opens Settings) and the + button, which
 * adds to the top-level folder. The folder tree itself is the Files tab.
 */
@Composable
fun HomeScreen(nav: NavController, sharedUris: MutableState<List<Uri>>, onShowFiles: () -> Unit) {
    val scope = rememberCoroutineScope()
    val me by Services.session.user.collectAsStateWithLifecycle()
    val rootId = me?.rootId ?: 0
    // Last known lists show at once; load() refreshes them.
    var recent by remember { mutableStateOf(ListCache.list("recent")) }
    var favorites by remember { mutableStateOf(ListCache.list("favorites")) }
    var error by remember { mutableStateOf<String?>(null) }
    var refreshing by remember { mutableStateOf(false) }
    var selecting by remember { mutableStateOf(false) }
    // The day the headings are counted from, and where: read again with every load and when the app comes back to
    // the front, so a list left open over midnight (or a flight) doesn't keep yesterday's files under "Today".
    var today by remember { mutableStateOf(LocalDate.now()) }
    var zone by remember { mutableStateOf(ZoneId.systemDefault()) }
    LifecycleResumeEffect(Unit) { today = LocalDate.now(); zone = ZoneId.systemDefault(); onPauseOrDispose { } }
    val snackbar = remember { SnackbarHostState() }
    val failed = stringResource(R.string.failed)

    suspend fun load() {
        today = LocalDate.now(); zone = ZoneId.systemDefault()
        try {
            coroutineScope {
                val r = async { Services.api.recent() }
                val f = async { Services.api.favorites() }
                val (files, starred) = r.await() to f.await()
                ListCache.putList("recent", files)
                ListCache.putList("favorites", starred)
                recent = files; favorites = starred
            }
            error = null
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            if (recent == null) error = e.message ?: failed // with a list to show, it stays (as in the other lists)
        }
    }
    LaunchedEffect(Unit) { load() }
    // Live updates, as in the other lists: anything changed anywhere may be a new recent file or favorite.
    LaunchedEffect(Unit) { Live.events.filter { it.folders.isNotEmpty() || it.shares }.collectLatest { delay(400); load() } }
    LaunchedEffect(Unit) { Uploads.finished.collect { load() } }
    val reload: () -> Unit = { scope.launch { load() } }

    // While Home is on screen it says itself that an upload to the top level arrived, with a way to get there (the
    // file is in Files, not necessarily in view here). Anything else keeps the usual short message.
    val added = stringResource(R.string.added_to_files)
    val show = stringResource(R.string.show)
    val showFiles by rememberUpdatedState(onShowFiles)
    DisposableEffect(rootId) {
        val announce: (UploadDone) -> Boolean = { done ->
            (done.folderId == rootId && done.stored == done.total).also { here ->
                if (here) scope.launch {
                    if (snackbar.showSnackbar(added, show, duration = SnackbarDuration.Long) == SnackbarResult.ActionPerformed) showFiles()
                }
            }
        }
        Uploads.announce = announce
        onDispose { if (Uploads.announce === announce) Uploads.announce = null }
    }

    Scaffold(
        topBar = { HomeSearchBar(nav) },
        snackbarHost = { SnackbarHost(snackbar) },
        // New folder: straight into it, the way it would be opened to put something in. The other entries stay here.
        floatingActionButton = { AddButton(rootId, nav, visible = !selecting, onChanged = reload, onFolderCreated = { nav.navigate("files/${it.id}") }) },
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize()) {
            UploadBanner()
            SharedUploadRow(sharedUris, rootId, R.string.upload_shared_to_files) // "here" would be Home, which holds no files
            PullToRefreshBox(isRefreshing = refreshing, onRefresh = { scope.launch { refreshing = true; load(); refreshing = false } }) {
                val files = recent
                val starred = favorites.orEmpty()
                when {
                    error != null && files == null -> EmptyState(Icons.Outlined.CloudOff, error!!, onRetry = reload)
                    files == null -> Loading()
                    files.isEmpty() && starred.isEmpty() ->
                        EmptyState(Icons.Outlined.CloudUpload, stringResource(R.string.home_empty_text), title = stringResource(R.string.home_empty_title))
                    else -> {
                        val headings = listOf(stringResource(R.string.group_today), stringResource(R.string.group_this_week), stringResource(R.string.group_earlier))
                        // Grouped once per list and day. The server sends the newest first; the stable sort keeps
                        // that order inside each group, and puts a file with a clock ahead of ours under Today.
                        val grouped = remember(files, today, zone) {
                            files.map { it to recentGroup(it.mtime, today, zone) }.sortedBy { it.second }
                        }
                        val groupOf = remember(grouped) { grouped.associate { (n, g) -> n.id to g } }
                        NodeList(remember(grouped) { grouped.map { it.first } }, nav,
                            // The server lists your own files here; should it ever add shared ones, only your own
                            // can be renamed, moved or deleted.
                            canModify = { it.owner == me?.id }, reload = reload, scope = scope, onSelecting = { selecting = it },
                            // Always there, empty without favorites: a first row that turned up later would be
                            // added above the top of the list, out of sight until someone scrolled up.
                            header = { actions -> if (starred.isNotEmpty()) FavoritesStrip(starred, nav, actions, enabled = !selecting) },
                            section = { headings[groupOf[it.id] ?: 2] })
                    }
                }
            }
        }
    }
}

/**
 * Home's top bar: a search field to tap, which opens the search screen, with the profile picture at its end (it
 * opens Settings). With the navigation rail at the side, the picture is at the rail's bottom instead.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun HomeSearchBar(nav: NavController) {
    val colors = MaterialTheme.colorScheme
    Box(Modifier.fillMaxWidth().background(colors.surface).windowInsetsPadding(TopAppBarDefaults.windowInsets).padding(horizontal = 16.dp, vertical = 8.dp)) {
        Row(Modifier.widthIn(max = 720.dp).fillMaxWidth().heightIn(min = 56.dp).clip(CircleShape).background(colors.surfaceContainerHigh)
            .clickable(role = Role.Button) { nav.navigate("search") }.padding(start = 16.dp, end = 4.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Outlined.Search, null, tint = colors.onSurfaceVariant)
            Text(stringResource(R.string.search_your_files), Modifier.weight(1f).padding(horizontal = 12.dp), color = colors.onSurfaceVariant,
                style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (!hasRail()) ProfileButton { nav.navigate("settings") }
        }
    }
}

/**
 * Favorites as a row of tiles to swipe through, with "See all" for the whole list. Tap opens (a folder on top of
 * Home), long-press or ⋮ shows the same actions as in lists.
 */
@Composable
private fun FavoritesStrip(items: List<FileNode>, nav: NavController, onActions: (FileNode) -> Unit, enabled: Boolean) {
    Column(Modifier.padding(top = 4.dp)) {
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.favorites), Modifier.weight(1f).semantics { heading() }, style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
            TextButton(onClick = { nav.navigate("list/favorites") }, enabled = enabled) { Text(stringResource(R.string.see_all)) }
        }
        // While files are being selected below, the strip steps back: its tiles are not part of the selection, and a
        // tap on one would leave the screen and drop it.
        LazyRow(Modifier.alpha(if (enabled) 1f else 0.38f), contentPadding = PaddingValues(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(4.dp),
            userScrollEnabled = enabled) {
            items(items, key = { it.id }) { node ->
                // The grid's tile, a little bigger on tablets as there (not on a phone on its side: the strip would
                // take the whole height); no star (every tile here is a favorite).
                NodeTile(node, Modifier.width(if (wideWindow() && !shortWindow()) 148.dp else 112.dp).animateItem(), onOpen = { if (enabled) openNode(nav, node) }, onActions = { if (enabled) onActions(node) },
                    favoriteBadge = false)
            }
        }
        Spacer(Modifier.heightIn(min = 4.dp))
    }
}
