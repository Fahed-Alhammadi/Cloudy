package io.cloudy.app.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Dns
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.PhotoCamera
import androidx.compose.material.icons.outlined.SwapVert
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import io.cloudy.app.R
import io.cloudy.app.Services
import io.cloudy.app.data.ApiException
import io.cloudy.app.data.FileNode
import io.cloudy.app.data.ListCache
import io.cloudy.app.data.Live
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.launch

private const val HOME_ROWS = 3

/**
 * The Home tab, the screen the app opens on: search, how Camera backup and the server are doing, then the files
 * changed lately and the favorites (three each, "See all" for the rest). The last known lists show at once and are
 * read again in the background, on live updates and when a star changes.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
fun HomeScreen(nav: NavController) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val connection by io.cloudy.app.data.Connection.state.collectAsStateWithLifecycle()
    var recent by remember { mutableStateOf(ListCache.list("home-recent")) }
    var favorites by remember { mutableStateOf(ListCache.list("home-favorites")) }
    var error by remember { mutableStateOf<String?>(null) }
    var refreshing by remember { mutableStateOf(false) }
    val me by Services.session.user.collectAsStateWithLifecycle()
    var sheetFor by rememberSaveable(stateSaver = jsonSaver<FileNode>()) { mutableStateOf<FileNode?>(null) }

    suspend fun load() {
        try {
            val (r, f) = try {
                Services.api.home().let { it.recent to it.favorites }
            } catch (e: ApiException) {
                // Servers before 2.6 have no /api/home: the same two lists from their own routes.
                if (e.status != 404) throw e
                Services.api.recent() to Services.api.favorites()
            }
            recent = r; favorites = f
            ListCache.putList("home-recent", r)
            ListCache.putList("home-favorites", f)
            error = null
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            val offline = e is java.io.IOException || (e is ApiException && e.status in 502..504)
            if (recent == null) error = if (offline) context.getString(R.string.offline_section) else e.message
        }
    }
    LaunchedEffect(Unit) { load() }
    // Also when a file was opened on another device: it moved to the top of Recent there.
    LaunchedEffect(Unit) { Live.events.filter { it.folders.isNotEmpty() || it.shares || it.recent }.collectLatest { delay(400); load() } }
    // A star set or removed in the app (the server sends no live update for it).
    LaunchedEffect(Unit) { ListCache.stars.drop(1).collectLatest { load() } }
    val reload: () -> Unit = { scope.launch { load() } }

    Scaffold(topBar = { HomeSearchBar(nav) }) { pad ->
        PullToRefreshBox(isRefreshing = refreshing, onRefresh = { scope.launch { refreshing = true; load(); refreshing = false } },
            modifier = Modifier.padding(pad).fillMaxSize()) {
            LazyColumn(Modifier.fillMaxSize().readableWidth(840.dp), contentPadding = PaddingValues(bottom = 16.dp)) {
                // No connection: what still works, above the cards (the Server card says "Offline" too).
                if (connection == io.cloudy.app.data.Connection.State.OFFLINE) item(key = "offline", contentType = "offline") {
                    // One tap to what still opens (it took More → Available offline), when something is kept offline.
                    val open = stringResource(R.string.open_offline_files)
                    OfflineBanner(stringResource(R.string.offline_banner_files), onRetry = reload,
                        action = (open to { nav.navigate("offline") }).takeIf { Services.offline.pinnedNow.isNotEmpty() })
                }
                item(key = "status", contentType = "status") { StatusCards(nav) }
                item(key = "recent-head", contentType = "head") {
                    SectionHeader(stringResource(R.string.recent), onSeeAll = { nav.navigate("recent") }.takeIf { (recent?.size ?: 0) > 0 })
                }
                homeSection(recent, error, "r", R.string.home_recent_empty, nav, onActions = { sheetFor = it }) { load() }
                item(key = "fav-head", contentType = "head") {
                    SectionHeader(stringResource(R.string.tab_favorites), onSeeAll = { nav.navigate("favorites") }.takeIf { (favorites?.size ?: 0) > 0 })
                }
                homeSection(favorites, error, "f", R.string.home_favorites_empty, nav, onActions = { sheetFor = it }) { load() }
            }
        }
    }
    sheetFor?.let { node ->
        NodeActions(node, nav, canModify = node.owner == me?.id, reload = reload, scope = scope,
            fromRecent = recent.orEmpty().any { it.id == node.id }) { sheetFor = null }
    }
}

/** Three rows of [items], or a line saying the list is empty (or could not be read). */
private fun androidx.compose.foundation.lazy.LazyListScope.homeSection(
    items: List<FileNode>?, error: String?, prefix: String, emptyText: Int, nav: NavController,
    onActions: (FileNode) -> Unit, retry: suspend () -> Unit,
) {
    when {
        items == null && error != null -> item(key = "$prefix-error") {
            Text(error, Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodyMedium)
        }
        items == null -> item(key = "$prefix-loading") { Box(Modifier.fillMaxWidth().height(72.dp)) }
        items.isEmpty() -> item(key = "$prefix-empty") {
            Text(stringResource(emptyText), Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
                color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
        }
        else -> items(items.take(HOME_ROWS), key = { "$prefix-${it.id}" }, contentType = { "file" }) { node ->
            HomeRow(node, onOpen = { openNode(nav, node) }, onActions = { onActions(node) })
        }
    }
}

/** One file on Home: picture or type icon, the name with its marks, size and date (a folder: items and size), ⋮. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun HomeRow(node: FileNode, onOpen: () -> Unit, onActions: () -> Unit) {
    val context = LocalContext.current
    ListItem(
        modifier = Modifier.combinedClickable(onClick = onOpen, onLongClick = onActions),
        colors = ListItemDefaults.colors(containerColor = MaterialTheme.colorScheme.background),
        leadingContent = { Box(Modifier.size(40.dp), contentAlignment = Alignment.Center) { FileLead(node) } },
        headlineContent = { NameWithBadges(node) },
        supportingContent = { Text(rowDetails(context, node), maxLines = 1, overflow = TextOverflow.Ellipsis) },
        trailingContent = {
            IconButton(onClick = onActions) { Icon(Icons.Outlined.MoreVert, stringResource(R.string.actions_for, node.name), tint = MaterialTheme.colorScheme.onSurfaceVariant) }
        },
    )
}

/**
 * Material's search bar at the top of Home: the Cloudy mark, "Search in Cloudy" (opens Search), and the account
 * picture (opens Account).
 */
@Composable
private fun HomeSearchBar(nav: NavController) {
    val user by Services.session.user.collectAsStateWithLifecycle()
    val colors = MaterialTheme.colorScheme
    val searchLabel = stringResource(R.string.search_in_cloudy)
    Box(Modifier.fillMaxWidth().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
        .padding(horizontal = 16.dp, vertical = 8.dp), contentAlignment = Alignment.Center) {
        Row(Modifier.readableWidth(840.dp).fillMaxWidth().height(56.dp).clip(CircleShape).background(colors.surfaceContainerHigh),
            verticalAlignment = Alignment.CenterVertically) {
            Row(Modifier.weight(1f).fillMaxHeight().clickable(role = Role.Button, onClickLabel = searchLabel) { nav.navigate("search") }
                .semantics(mergeDescendants = true) {}.padding(start = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                Image(painterResource(R.drawable.ic_cloudy_logo), null, Modifier.width(26.dp))
                Text(searchLabel, Modifier.padding(start = 16.dp), color = colors.onSurfaceVariant, style = MaterialTheme.typography.bodyLarge,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            val accountLabel = stringResource(R.string.account)
            IconButton(onClick = { nav.navigate("account") }, modifier = Modifier.padding(end = 4.dp).semantics { contentDescription = accountLabel }) {
                Box(Modifier.clearAndSetSemantics { }) { Avatar(user?.displayName?.ifBlank { null } ?: user?.id ?: "", 32.dp, user?.id, user?.avatar) }
            }
        }
    }
}

/** Camera backup and the server, each as a card with its state; a tap opens its screen. */
@Composable
private fun StatusCards(nav: NavController) {
    val backup = rememberBackupStatus().line()
    val server = rememberServerLine()
    val transfers = rememberTransfersLine()
    // Very large text: one card per line (three side by side cut "Camera backup" to "Camer…").
    if (LocalDensity.current.fontScale >= 1.5f) Column(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 4.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        StatusCard(Icons.Outlined.PhotoCamera, stringResource(R.string.photo_backup), backup, Modifier.fillMaxWidth(), wide = true) { nav.navigate("backup") }
        StatusCard(Icons.Outlined.SwapVert, stringResource(R.string.transfers), transfers, Modifier.fillMaxWidth(), wide = true) { nav.navigate("transfers") }
        StatusCard(Icons.Outlined.Dns, stringResource(R.string.server), server, Modifier.fillMaxWidth(), wide = true) { nav.navigate("server") }
    }
    else Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min).padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        StatusCard(Icons.Outlined.PhotoCamera, stringResource(R.string.photo_backup), backup, Modifier.weight(1f).fillMaxHeight()) { nav.navigate("backup") }
        StatusCard(Icons.Outlined.SwapVert, stringResource(R.string.transfers), transfers, Modifier.weight(1f).fillMaxHeight()) { nav.navigate("transfers") }
        StatusCard(Icons.Outlined.Dns, stringResource(R.string.server), server, Modifier.weight(1f).fillMaxHeight()) { nav.navigate("server") }
    }
}

@Composable
private fun StatusCard(icon: ImageVector, title: String, status: StatusLine, modifier: Modifier, wide: Boolean = false, onClick: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    // The card is one button: TalkBack reads its title and state ("Camera backup, Off").
    Card(onClick = onClick, modifier = modifier,
        shape = RoundedCornerShape(12.dp), border = BorderStroke(1.dp, colors.outlineVariant),
        colors = CardDefaults.cardColors(containerColor = colors.surfaceContainer)) {
        val tile: @Composable () -> Unit = {
            Box(Modifier.size(40.dp).clip(RoundedCornerShape(12.dp)).background(colors.secondaryContainer), contentAlignment = Alignment.Center) {
                Icon(icon, null, tint = colors.onSecondaryContainer, modifier = Modifier.size(22.dp))
            }
        }
        val texts: @Composable (Modifier) -> Unit = { m ->
            Column(m) {
                Text(title, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis) // "Camera backup" breaks in two with larger text
                Row(Modifier.padding(top = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(status.icon, null, tint = status.color, modifier = Modifier.size(14.dp))
                    Text(status.text, Modifier.padding(start = 4.dp), color = status.color, style = MaterialTheme.typography.bodySmall,
                        maxLines = if (wide) 2 else 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
        if (wide) Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) { tile(); texts(Modifier.padding(start = 12.dp)) }
        else Column(Modifier.padding(start = 12.dp, top = 12.dp, end = 8.dp, bottom = 12.dp)) { tile(); texts(Modifier.padding(top = 10.dp)) }
    }
}
