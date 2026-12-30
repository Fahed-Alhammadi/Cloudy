package io.cloudy.app.ui

import android.app.DatePickerDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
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
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.Groups
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.LinkOff
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.PersonAdd
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SheetValue
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import io.cloudy.app.R
import io.cloudy.app.Services
import io.cloudy.app.data.FileNode
import io.cloudy.app.data.Share
import io.cloudy.app.data.Sharees
import io.cloudy.app.data.SharingRules
import io.cloudy.app.data.shownName
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.launch

// ---------------------------------------------------------------- Shared tab

/**
 * The Shared tab (board 06): what others shared with you, what you shared with people and groups, and your public
 * links, as three sides of one screen. The side is saved with the screen: the tab comes back the way it was left.
 * Files picked on the first two sides are acted on from the selection bar at the top, as in Files.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SharedScreen(nav: NavController) {
    var side by rememberSaveable { mutableIntStateOf(0) } // 0 with you, 1 by you, 2 links
    val selection = remember { SelectionHost() }
    GlassScaffold(topBar = {
        selection.actions?.let { SelectionTopBar(it) } ?: TabHeader(stringResource(R.string.tab_shared)) {
            IconButton(onClick = { nav.navigate("search") }) { Icon(Icons.Outlined.Search, stringResource(R.string.search)) }
        }
    }) { pad ->
        Column(Modifier.padding(pad).fillMaxSize()) {
            // The sides the same width, across the screen on a phone and no wider than a form on a tablet.
            Box(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 8.dp), contentAlignment = Alignment.CenterStart) {
                SingleChoiceSegmentedButtonRow(Modifier.widthIn(max = 560.dp).fillMaxWidth()) {
                    listOf(R.string.shared_with_you_side, R.string.shared_by_you_side, R.string.links).forEachIndexed { i, label ->
                        SegmentedButton(side == i, { side = i }, SegmentedButtonDefaults.itemShape(i, 3, RoundedCornerShape(24.dp)), Modifier.weight(1f),
                            colors = SegmentedButtonDefaults.colors(inactiveContainerColor = glass.panel)) {
                            Text(stringResource(label), maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
            }
            // Each side is its own list with its own cache; switching sides starts the other at its top.
            // One fades out before the next appears: the lists are see-through.
            AnimatedContent(side, transitionSpec = { fadeIn(tween(210, delayMillis = 90)) togetherWith fadeOut(tween(90)) }, label = "shared side") { s ->
                when (s) {
                    0 -> NodeListContent(nav, "shared-in", host = selection)
                    1 -> NodeListContent(nav, "shared-out", host = selection)
                    else -> SharedLinks(nav)
                }
            }
        }
    }
}

/** "Password · Ends Dec 31, 2026", "Anyone with the link · Takes uploads", or "Ended Dec 1, 2026" (in red). */
@Composable
private fun linkSummary(sh: Share): Pair<String, Boolean> {
    val end = sh.expiresAt?.let { runCatching { Instant.parse(it) }.getOrNull() }
    val ended = end != null && end.isBefore(Instant.now())
    val day = end?.let { DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).format(it.atZone(ZoneId.systemDefault())) }
    if (ended) return stringResource(R.string.link_ended_on, day!!) to true
    val parts = listOfNotNull(
        stringResource(if (sh.hasPassword) R.string.link_with_password else R.string.link_anyone_short),
        if (sh.canEdit) stringResource(R.string.link_takes_uploads) else null,
        day?.let { stringResource(R.string.link_ends_on, it) },
    )
    return parts.joinToString(" · ") to false
}

/**
 * Shared → Links: every public link you made, newest first (`/api/shares/outgoing`). A row opens the file; the copy
 * button puts its link on the clipboard; ⋮ manages it (the sharing sheet), sends it or deletes it.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SharedLinks(nav: NavController) {
    val context = LocalContext.current
    val app = context.applicationContext
    val scope = rememberCoroutineScope()
    var links by remember { mutableStateOf(SharingWork.links) }
    var error by remember { mutableStateOf<String?>(null) }
    var manage by rememberSaveable(stateSaver = jsonSaver<FileNode>()) { mutableStateOf<FileNode?>(null) }
    var deleting by rememberSaveable(stateSaver = jsonSaver<Share>()) { mutableStateOf<Share?>(null) }
    suspend fun load() {
        try {
            links = Services.api.sharedByMe().filter { it.type == "link" && it.node != null }.also { SharingWork.links = it }
            error = null
        } catch (e: CancellationException) { throw e } catch (e: Exception) { if (links == null) error = e.message ?: context.getString(R.string.failed) }
    }
    // Again whenever a sharing sheet changed something (a link made, changed or deleted).
    val changed = SharingWork.changes.values.sum()
    LaunchedEffect(changed) { load() }
    // A linked file deleted, moved or unshared on another device: its row (and its link, which no longer works) goes
    // away, instead of being copied or sent from here.
    LaunchedEffect(Unit) {
        io.cloudy.app.data.Live.events.filter { it.folders.isNotEmpty() || it.shares }.collectLatest { delay(400); load() }
    }
    var refreshing by remember { mutableStateOf(false) }
    PullToRefreshBox(isRefreshing = refreshing, onRefresh = { scope.launch { refreshing = true; load(); refreshing = false } }, modifier = Modifier.fillMaxSize()) {
        val list = links
        when {
            error != null && list == null -> EmptyState(Icons.Outlined.CloudOff, error!!) { scope.launch { load() } }
            list == null -> Loading()
            list.isEmpty() -> EmptyState(Icons.Outlined.Link, stringResource(R.string.links_empty_text), title = stringResource(R.string.links_empty_title))
            else -> LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 24.dp + LocalEndSpace.current)) {
                itemsIndexed(list, key = { _, it -> it.id }) { i, sh ->
                    val node = sh.node!!
                    val (summary, ended) = linkSummary(sh)
                    val files = stringResource(R.string.tab_files)
                    var menu by remember { mutableStateOf(false) }
                    PanelRow(
                        modifier = Modifier.animateItem().panel(i == 0, i == list.lastIndex).clickable { openNode(nav, node) },
                        leading = { FileLead(node) },
                        title = { Text(shownName(node.name), maxLines = 1, overflow = TextOverflow.Ellipsis, fontWeight = FontWeight.Medium) },
                        detail = {
                            Column {
                                Text(summary, maxLines = 1, overflow = TextOverflow.Ellipsis,
                                    color = if (ended) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant)
                                val where = listOfNotNull(sh.label?.ifBlank { null }, node.location?.let { it.ifEmpty { files } }).map(::shownName)
                                if (where.isNotEmpty()) Text(where.joinToString(" · "), maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        },
                        trailing = {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                sh.url?.let { url -> IconButton(onClick = { copyText(context, Services.api.url(url)) }) { Icon(Icons.Outlined.ContentCopy, stringResource(R.string.copy_link_of, shownName(node.name))) } }
                                Box {
                                    IconButton(onClick = { menu = true }) { Icon(Icons.Outlined.MoreVert, stringResource(R.string.actions_for, shownName(node.name)), tint = MaterialTheme.colorScheme.onSurfaceVariant) }
                                    GlassMenu(menu, { menu = false }) {
                                        DropdownMenuItem({ Text(stringResource(R.string.manage_link)) }, leadingIcon = { Icon(Icons.Outlined.Settings, null) },
                                            onClick = { menu = false; manage = node })
                                        sh.url?.let { url ->
                                            DropdownMenuItem({ Text(stringResource(R.string.send_link)) }, leadingIcon = { Icon(Icons.Outlined.Share, null) },
                                                onClick = { menu = false; shareText(context, Services.api.url(url)) })
                                        }
                                        DropdownMenuItem({ Text(stringResource(R.string.delete_link), color = MaterialTheme.colorScheme.error) },
                                            leadingIcon = { Icon(Icons.Outlined.LinkOff, null, tint = MaterialTheme.colorScheme.error) },
                                            onClick = { menu = false; deleting = sh })
                                    }
                                }
                            }
                        },
                    )
                }
            }
        }
    }
    manage?.let { n -> SharingSheet(n) { manage = null } }
    deleting?.let { sh ->
        ConfirmDialog(stringResource(R.string.delete_link), stringResource(R.string.stop_link_text), stringResource(R.string.delete), { deleting = null }) {
            deleting = null
            links = links?.filter { it.id != sh.id } // gone at once; back with the next load if the server refused
            SharingWork.stop(app, sh.nodeId, sh)
        }
    }
}

// ---------------------------------------------------------------- sharing one file or folder

/** Puts a link on the clipboard. Android 13 and later say so themselves; older versions get a short message. */
fun copyText(context: Context, text: String, say: Boolean = true) {
    context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText(context.getString(R.string.public_link), text))
    if (say && Build.VERSION.SDK_INT < 33) systemToast(context, context.getString(R.string.link_copied))
}

/** What "Copy link" in a file's actions found: a link to copy, a sheet to fill in first, or why it can't. */
sealed interface QuickLink {
    /** [created]: the link was made just now (the snackbar says so). */
    class Url(val url: String, val created: Boolean = false) : QuickLink
    data object NeedsSheet : QuickLink
    class Failed(val message: String) : QuickLink
}

/**
 * What the sharing sheet has asked the server for. The requests run in the app's scope, not the sheet's: the server
 * carries out a request it has received whether or not the sheet is still open, so closing the sheet or turning the
 * phone must neither report it as failed nor let a second tap send it again. The sheet on screen (the same one, or
 * the one rebuilt after a rotation) reads the outcome from here. Messages are system toasts: the sheet covers the
 * app's snackbar.
 */
object SharingWork {
    /** Files a link is being created for / a person is being added to; shares being changed. */
    val creating = mutableStateMapOf<Long, Unit>()
    val adding = mutableStateMapOf<Long, Unit>()
    val updating = mutableStateMapOf<Long, Unit>()
    /** Per file: goes up when its shares changed (the sheet loads them again)… */
    val changes = mutableStateMapOf<Long, Int>()
    /** …and when a link was created or a person added (the sheet empties the form that was sent). */
    val linksMade = mutableStateMapOf<Long, Int>()
    val peopleAdded = mutableStateMapOf<Long, Int>()
    /** A password was saved on a link (by share id): the sheet closes its password field. */
    val passwordsSet = mutableStateMapOf<Long, Int>()
    /** The last list of Shared → Links, shown at once next time. */
    var links: List<Share>? = null
    private val quick = HashMap<Long, Deferred<QuickLink>>()

    private fun MutableMap<Long, Int>.bump(id: Long) { this[id] = (this[id] ?: 0) + 1 }

    /** Signed out: nothing of the account stays (see Session.onSignOut). */
    fun signedOut() {
        creating.clear(); adding.clear(); updating.clear(); changes.clear()
        linksMade.clear(); peopleAdded.clear(); passwordsSet.clear()
        links = null
        quick.values.forEach { it.cancel() }
        quick.clear()
    }

    private fun run(app: Context, node: Long, busy: MutableMap<Long, Unit>?, busyKey: Long = node, done: (() -> Unit)? = null, success: Int?, request: suspend () -> Unit) {
        busy?.put(busyKey, Unit)
        val generation = Services.session.generation
        Services.appScope.launch {
            try {
                request()
                if (generation != Services.session.generation) return@launch // signed out meanwhile
                done?.invoke()
                success?.let { systemToast(app, app.getString(it)) }
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                if (generation != Services.session.generation) return@launch
                systemToast(app, actionError(app, e))
            }
            busy?.remove(busyKey)
            changes.bump(node)
        }
    }

    fun createLink(app: Context, node: Long, password: String, expires: String?, upload: Boolean) =
        run(app, node, creating, done = { linksMade.bump(node) }, success = R.string.link_created) { Services.api.createLink(node, password, expires, upload) }

    fun shareWith(app: Context, node: Long, target: String, canEdit: Boolean) =
        run(app, node, adding, done = { peopleAdded.bump(node) }, success = R.string.shared_toast) { Services.api.shareWith(node, target, canEdit) }

    fun stop(app: Context, node: Long, share: Share) = run(app, node, updating, share.id, success = null) { Services.api.deleteShare(share.id) }

    fun setEdit(app: Context, node: Long, share: Share, canEdit: Boolean) =
        run(app, node, updating, share.id, success = null) { Services.api.setShareEdit(share.id, canEdit) }

    fun setPassword(app: Context, node: Long, share: Share, password: String?) =
        run(app, node, updating, share.id, done = { if (password != null) passwordsSet.bump(share.id) },
            success = if (password == null) R.string.password_removed else R.string.password_set) { Services.api.setLinkPassword(share.id, password) }

    fun setExpiry(app: Context, node: Long, share: Share, day: String?) =
        run(app, node, updating, share.id, success = null) { Services.api.setLinkExpiry(share.id, day) }

    /**
     * The link for "Copy link": the file's first link that still works, else a new one when the server lets a link
     * be made without a password or end date. One request per file at a time: a rotation while it runs waits for the
     * same answer instead of making a second link.
     */
    fun quickLink(app: Context, node: FileNode): Deferred<QuickLink> = quick[node.id]?.takeIf { it.isActive } ?: Services.appScope.async {
        try {
            // The rules first: with public links switched off on the server every link answers "not found", so
            // copying one would hand out a dead address.
            val rules = runCatching { Services.api.me().sharing }.getOrNull() ?: SharingRules()
            if (!rules.publicLinks) return@async QuickLink.Failed(app.getString(R.string.links_off))
            val now = Instant.now()
            Services.api.shares(node.id).firstOrNull { sh ->
                // A link past its end date no longer opens: skipped (a new one is made below when the rules allow).
                sh.type == "link" && sh.url != null &&
                    sh.expiresAt?.let { runCatching { Instant.parse(it) }.getOrNull() }?.isBefore(now) != true
            }?.let { return@async QuickLink.Url(Services.api.url(it.url!!)) }
            when {
                rules.requirePassword || rules.maxExpiryDays > 0 -> QuickLink.NeedsSheet
                else -> {
                    val made = Services.api.createLink(node.id, null)
                    changes.bump(node.id)
                    made.url?.let { QuickLink.Url(Services.api.url(it), created = true) } ?: QuickLink.NeedsSheet
                }
            }
        } catch (e: CancellationException) { throw e } catch (e: Exception) {
            QuickLink.Failed(actionError(app, e))
        }
    }.also { quick[node.id] = it }
}

/** A link's address without "https://": what the sheet shows (the whole one is copied). */
private fun shortUrl(url: String) = url.substringAfter("://")

/**
 * Everything about sharing one file or folder, in one sheet (board 10): the people and groups it is shared with
 * (add one; Can view / Can edit / Remove each) and its public links (password, end date, uploads for folders; copy,
 * send, delete; another link). Every change is sent as it is made, and the server's rules for links decide what can
 * be switched off; a new link asks for what they require first.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SharingSheet(node: FileNode, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val app = context.applicationContext
    val failed = stringResource(R.string.failed)
    val me = Services.session.user.value
    var shares by remember { mutableStateOf<List<Share>?>(null) }
    var rules by remember { mutableStateOf(me?.sharing ?: SharingRules()) }
    var loadError by remember { mutableStateOf<String?>(null) }
    val loads = remember { intArrayOf(0) }
    var stopping by rememberSaveable(stateSaver = jsonSaver<Share>()) { mutableStateOf<Share?>(null) }
    // What was typed survives rotation.
    var target by rememberSaveable { mutableStateOf("") }
    var canEdit by rememberSaveable { mutableStateOf(false) }
    val adding = node.id in SharingWork.adding
    val creating = node.id in SharingWork.creating
    var suggestions by remember { mutableStateOf<Sharees?>(null) }
    // A new link that needs a password and/or an end date first (this server's rules): its small form.
    var newLinkForm by rememberSaveable { mutableStateOf(false) }
    // Link passwords are kept over a rotation only until they are sent: emptied once saved, cancelled or switched off.
    var newPassword by rememberSaveable { mutableStateOf("") }
    var newEnd by rememberSaveable { mutableStateOf<LocalDate?>(null) }
    // The link whose password is being typed, and what was typed.
    var passwordFor by rememberSaveable { mutableStateOf<Long?>(null) }
    var passwordText by rememberSaveable { mutableStateOf("") }

    // Only the newest answer counts (a slow first load must not replace the list that already has the new link), and
    // a failed load says so instead of looking like "not shared". The rules are read each time: they may have changed.
    suspend fun load() {
        val mine = ++loads[0]
        try {
            val got = Services.api.shares(node.id)
            if (mine == loads[0]) { shares = got; loadError = null }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (mine == loads[0]) loadError = actionError(context, e)
        }
    }
    val changes = SharingWork.changes[node.id] ?: 0
    // Again after every change: a link the server refused (its rules changed while the sheet was open) then gets the form.
    LaunchedEffect(changes) { runCatching { Services.api.me().sharing }.getOrNull()?.let { rules = it } }
    var retries by remember { mutableIntStateOf(0) }
    LaunchedEffect(node.id, changes, retries) { load() }
    // A form that was sent is emptied once the server has done it, also when that was during a rotation.
    val linksMade = SharingWork.linksMade[node.id] ?: 0
    var linksSeen by rememberSaveable { mutableIntStateOf(linksMade) }
    val peopleAdded = SharingWork.peopleAdded[node.id] ?: 0
    var peopleSeen by rememberSaveable { mutableIntStateOf(peopleAdded) }
    val passwordsSet = passwordFor?.let { SharingWork.passwordsSet[it] } ?: 0
    var passwordsSeen by rememberSaveable(passwordFor) { mutableIntStateOf(passwordsSet) }
    LaunchedEffect(target) {
        if (target.isBlank()) { suggestions = null; return@LaunchedEffect }
        delay(250) // one lookup per pause in typing, not per letter
        runCatching { Services.api.sharees(target.trim().removePrefix("group:")) }.onSuccess { suggestions = it }
    }
    val scroll = rememberScrollState()
    val today = LocalDate.now()
    val latest = rules.maxExpiryDays.takeIf { it > 0 }?.let { today.plusDays(it.toLong()) }
    val dark = isDarkTheme()
    fun pickDay(start: LocalDate, onPick: (LocalDate) -> Unit) =
        DatePickerDialog(context, if (dark) R.style.Calendar_Dark else R.style.Calendar_Light, { _, y, m, d -> onPick(LocalDate.of(y, m + 1, d)) }, start.year, start.monthValue - 1, start.dayOfMonth).apply {
            datePicker.minDate = System.currentTimeMillis()
            latest?.let { datePicker.maxDate = it.atTime(23, 59).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli() }
        }.show()
    val dayFormat = DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)

    @Composable
    fun Heading(label: Int, modifier: Modifier = Modifier) = Text(stringResource(label), modifier.padding(top = 20.dp, bottom = 8.dp).semantics { heading() },
        style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary)

    /** A person, group or the owner: picture, name, second line, and what they may do at the end. */
    @Composable
    fun PersonRow(leading: @Composable () -> Unit, title: String, detail: String, end: @Composable () -> Unit) =
        Row(Modifier.fillMaxWidth().heightIn(min = 64.dp).padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(40.dp), contentAlignment = Alignment.Center) { leading() }
            Column(Modifier.weight(1f).padding(start = 16.dp, end = 8.dp)) {
                Text(shownName(title), style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (detail.isNotEmpty()) Text(shownName(detail), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            end()
        }

    /** "Can edit ▾": the choice of a person's access, with Remove under it. */
    @Composable
    fun AccessButton(edit: Boolean, enabled: Boolean, who: String, onEdit: (Boolean) -> Unit, onRemove: (() -> Unit)?) {
        var open by remember { mutableStateOf(false) }
        val label = stringResource(if (edit) R.string.can_edit else R.string.can_view)
        val describe = stringResource(R.string.access_for, shownName(who), label)
        Box {
            OutlinedButton(onClick = { open = true }, enabled = enabled, contentPadding = PaddingValues(start = 12.dp, end = 8.dp),
                modifier = Modifier.heightIn(min = 40.dp).semantics { contentDescription = describe }) {
                Text(label, color = MaterialTheme.colorScheme.onSurface)
                Icon(Icons.Outlined.KeyboardArrowDown, null, Modifier.padding(start = 4.dp).size(20.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            GlassMenu(open, { open = false }) {
                DropdownMenuItem({ Text(stringResource(R.string.can_view)) }, onClick = { open = false; if (edit) onEdit(false) })
                DropdownMenuItem({ Text(stringResource(R.string.can_edit)) }, onClick = { open = false; if (!edit) onEdit(true) })
                onRemove?.let { remove ->
                    HorizontalDivider()
                    DropdownMenuItem({ Text(stringResource(R.string.remove), color = MaterialTheme.colorScheme.error) }, onClick = { open = false; remove() })
                }
            }
        }
    }

    /** One setting of a link: a title, a line under it (tappable when [onDetail] is set), and a switch. */
    @Composable
    fun LinkOption(title: String, detail: String, checked: Boolean, enabled: Boolean, onDetail: (() -> Unit)? = null, onChange: (Boolean) -> Unit) =
        Row(Modifier.fillMaxWidth().heightIn(min = 64.dp).padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f).padding(end = 12.dp).then(if (onDetail != null) Modifier.clickable(role = Role.Button, onClick = onDetail) else Modifier)) {
                Text(title, style = MaterialTheme.typography.bodyLarge)
                Text(detail, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Switch(checked, onChange, Modifier.semantics { contentDescription = title }, enabled = enabled, colors = cloudySwitchColors(),
                thumbContent = if (checked) { { Icon(Icons.Filled.Check, null, Modifier.size(SwitchDefaults.IconSize)) } } else null)
        }

    // Fully open at once: half-open, the forms would sit under the keyboard. 640 dp wide on tablets (Material), 1040 dp with two columns on large windows.
    val twoColumns = windowSize().width >= 840.dp
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberBottomSheetState(SheetValue.Hidden, setOf(SheetValue.Hidden, SheetValue.Expanded)),
        sheetMaxWidth = if (twoColumns) 1040.dp else BottomSheetDefaults.SheetMaxWidth) {
        val focus = LocalFocusManager.current // the sheet's own (it is a window of its own), to put the keyboard away
        LaunchedEffect(linksMade) {
            if (linksMade > linksSeen) { newLinkForm = false; newPassword = ""; newEnd = null; focus.clearFocus() }
            linksSeen = linksMade
        }
        LaunchedEffect(peopleAdded) {
            if (peopleAdded > peopleSeen) { target = ""; canEdit = false; focus.clearFocus() }
            peopleSeen = peopleAdded
        }
        LaunchedEffect(passwordsSet) {
            if (passwordsSet > passwordsSeen) { passwordFor = null; passwordText = ""; focus.clearFocus() }
            passwordsSeen = passwordsSet
        }
        Column(Modifier.fillMaxWidth().imePadding().verticalScroll(scroll).padding(start = 24.dp, end = 24.dp, bottom = 24.dp)) {
            // ---- the file
            Row(verticalAlignment = Alignment.CenterVertically) {
                FileLead(node, 40.dp)
                Column(Modifier.padding(start = 16.dp)) {
                    Text(stringResource(R.string.share), Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineSmall)
                    Text(shownName(node.name), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            val list = shares
            loadError?.let { error ->
                Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(error, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error)
                    TextButton(onClick = { loadError = null; retries++ }) { Text(stringResource(R.string.try_again)) }
                }
            }
            if (list == null && loadError == null) Box(Modifier.fillMaxWidth().padding(top = 16.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp) }
            val links = list.orEmpty().filter { it.type == "link" }
            val people = list.orEmpty().filter { it.type != "link" }

            // People on one side and links on the other on wide windows: stacked, a 10" tablet on its side had to scroll.
            val peopleSection: @Composable () -> Unit = {
                // ---- people and groups
                Heading(R.string.people_and_groups)
                OutlinedTextField(target, { target = it }, Modifier.fillMaxWidth(),
                    placeholder = { Text(stringResource(R.string.add_people_or_groups)) }, singleLine = true, colors = fieldColors(),
                    leadingIcon = { Icon(Icons.Outlined.PersonAdd, null) },
                    keyboardOptions = KeyboardOptions(autoCorrectEnabled = false))
                // People with their picture, then groups; five at most. Not the one already in the field.
                val typed = target.trim()
                val users = suggestions?.users.orEmpty().filter { it.id != typed }.take(5)
                users.forEach { u ->
                    Row(Modifier.fillMaxWidth().clickable { target = u.id }.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                        Avatar(u.displayName.ifBlank { u.id }, 32.dp, u.id, u.avatar)
                        Text(shownName(if (u.displayName.isBlank()) u.id else "${u.displayName} (${u.id})"), Modifier.padding(start = 12.dp), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                suggestions?.groups.orEmpty().filter { "group:${it.id}" != typed }.take(5 - users.size).forEach { g ->
                    Row(Modifier.fillMaxWidth().clickable { target = "group:${g.id}" }.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.size(32.dp), contentAlignment = Alignment.Center) { Icon(Icons.Outlined.Groups, null) }
                        Text(stringResource(R.string.group_name, shownName(g.id)), Modifier.padding(start = 12.dp), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                // Who is being added may view or edit; Share sends it (disabled meanwhile: a second tap would share twice).
                if (target.isNotBlank()) Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.End) {
                    AccessButton(canEdit, enabled = true, who = target.trim(), onEdit = { canEdit = it }, onRemove = null)
                    PrimaryButton(onClick = { SharingWork.shareWith(app, node.id, target.trim(), canEdit) }, enabled = !adding,
                        modifier = Modifier.padding(start = 8.dp)) { Text(stringResource(R.string.share)) }
                }
                // The owner first: you, or whoever shared it with you.
                val ownerIsMe = node.owner.isEmpty() || node.owner == me?.id
                val ownerName = if (ownerIsMe) me?.displayName?.ifBlank { null } ?: me?.id ?: "" else node.ownerName ?: node.owner
                PersonRow({ Avatar(ownerName, 40.dp, if (ownerIsMe) me?.id else node.owner, if (ownerIsMe) me?.avatar else node.ownerAvatar) },
                    if (ownerIsMe) stringResource(R.string.name_you, ownerName) else ownerName, if (ownerIsMe) me?.id ?: "" else node.owner) {
                    Text(stringResource(R.string.owner), Modifier.padding(end = 4.dp), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                people.forEach { sh ->
                    val group = sh.type == "group"
                    val name = if (group) sh.shareWith ?: "" else sh.shareWithName?.ifBlank { null } ?: sh.shareWith ?: ""
                    PersonRow(
                        leading = {
                            if (group) Box(Modifier.size(40.dp).clip(CircleShape).background(MaterialTheme.colorScheme.surfaceContainerHighest), contentAlignment = Alignment.Center) {
                                Icon(Icons.Outlined.Groups, null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                            else Avatar(name, 40.dp, sh.shareWith, sh.shareWithAvatar)
                        },
                        title = name,
                        detail = if (group) stringResource(R.string.group) else sh.shareWith ?: "",
                    ) {
                        AccessButton(sh.canEdit, enabled = sh.id !in SharingWork.updating, who = name,
                            onEdit = { SharingWork.setEdit(app, node.id, sh, it) }, onRemove = { stopping = sh })
                    }
                }

            }
            val linksSection: @Composable () -> Unit = {
                // ---- public links
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Heading(R.string.public_link, Modifier.weight(1f))
                    if (rules.publicLinks && links.isNotEmpty() && !newLinkForm) TextButton(enabled = !creating, onClick = {
                        if (rules.requirePassword || latest != null) newLinkForm = true
                        else SharingWork.createLink(app, node.id, "", null, false)
                    }, modifier = Modifier.padding(top = 12.dp)) {
                        Icon(Icons.Outlined.Add, null, Modifier.size(20.dp)); Text(stringResource(R.string.new_link), Modifier.padding(start = 8.dp))
                    }
                }
                if (!rules.publicLinks) Row(Modifier.fillMaxWidth().padding(bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Outlined.Lock, null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(stringResource(R.string.links_off), Modifier.padding(start = 12.dp), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }

                val card = Modifier.fillMaxWidth().padding(top = 8.dp).clip(RoundedCornerShape(16.dp))
                    .background(glass.fill).padding(16.dp)
                links.forEach { sh ->
                    val busy = sh.id in SharingWork.updating
                    val url = sh.url?.let { Services.api.url(it) }
                    Column(card) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.size(40.dp).clip(CircleShape).background(glass.selected), contentAlignment = Alignment.Center) {
                                Icon(Icons.Outlined.Link, null, tint = MaterialTheme.colorScheme.primary)
                            }
                            Column(Modifier.padding(start = 16.dp)) {
                                Text(url?.let(::shortUrl) ?: stringResource(R.string.public_link), style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(stringResource(if (sh.canEdit) R.string.link_view_upload else if (node.isDir) R.string.link_view_folder else R.string.link_view_file),
                                    style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                        HorizontalDivider(Modifier.padding(top = 12.dp), color = MaterialTheme.colorScheme.outlineVariant)
                        // Password: on → a field and Save; set → "Change". Required by the server: it stays on.
                        val typing = passwordFor == sh.id
                        LinkOption(stringResource(R.string.password),
                            stringResource(if (sh.hasPassword && !typing) R.string.link_password_change else if (rules.requirePassword) R.string.link_password_required else R.string.link_password_detail),
                            checked = sh.hasPassword || typing, enabled = !busy && !(rules.requirePassword && sh.hasPassword),
                            onDetail = if (sh.hasPassword && !typing && !busy) ({ passwordFor = sh.id; passwordText = "" }) else null) { on ->
                            if (on) { passwordFor = sh.id; passwordText = "" }
                            else if (typing && !sh.hasPassword) { passwordFor = null; passwordText = "" }
                            else { passwordFor = null; passwordText = ""; SharingWork.setPassword(app, node.id, sh, null) }
                        }
                        if (typing) {
                            val short = passwordText.isNotEmpty() && passwordText.length < 4
                            // Shown as typed: it has to be passed on to whoever gets the link. The password keyboard keeps it out of suggestions.
                            val field = remember { androidx.compose.ui.focus.FocusRequester() }
                            LaunchedEffect(sh.id) { runCatching { field.requestFocus() } } // the keyboard comes up with the field
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                OutlinedTextField(passwordText, { passwordText = it }, Modifier.weight(1f).focusRequester(field), label = { Text(stringResource(R.string.link_password_new)) },
                                    singleLine = true, isError = short, colors = fieldColors(),
                                    supportingText = { Text(stringResource(R.string.link_password_short)) },
                                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false))
                                TextButton(enabled = passwordText.length >= 4 && !busy, onClick = { SharingWork.setPassword(app, node.id, sh, passwordText) },
                                    modifier = Modifier.padding(start = 4.dp, bottom = 16.dp)) { Text(stringResource(R.string.save)) }
                            }
                        }
                        // End date: on → the latest day the rules allow, else a week; the day opens the calendar.
                        val end = sh.expiresAt?.let { runCatching { Instant.parse(it).atZone(ZoneId.systemDefault()).toLocalDate() }.getOrNull() }
                        LinkOption(stringResource(R.string.expiry_date),
                            end?.let { stringResource(R.string.link_stops_after, it.format(dayFormat)) } ?: stringResource(R.string.link_expiry_off),
                            checked = end != null, enabled = !busy && !(latest != null && end != null),
                            onDetail = if (end != null && !busy) ({ pickDay(end) { SharingWork.setExpiry(app, node.id, sh, it.toString()) } }) else null) { on ->
                            SharingWork.setExpiry(app, node.id, sh, if (on) (latest ?: today.plusDays(7)).toString() else null)
                        }
                        // Folders: visitors may add files (unless the administrator turned that off).
                        if (node.isDir) LinkOption(stringResource(R.string.link_allow_upload), stringResource(R.string.link_upload_detail), sh.canEdit,
                            enabled = !busy && (rules.uploadLinks || sh.canEdit)) { SharingWork.setEdit(app, node.id, sh, it) }
                        // Very large text: Copy link and Delete link get a line each (side by side, Copy link broke in two).
                        val deleteButton: @Composable () -> Unit = {
                            TextButton(onClick = { stopping = sh }, enabled = !busy) {
                                Text(stringResource(R.string.delete_link), color = MaterialTheme.colorScheme.error, fontWeight = FontWeight.Medium)
                            }
                        }
                        val big = LocalDensity.current.fontScale >= 1.5f
                        Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                            if (!big) deleteButton()
                            Spacer(Modifier.weight(1f))
                            url?.let { u ->
                                IconButton(onClick = { shareText(context, u) }) { Icon(Icons.Outlined.Share, stringResource(R.string.send_link)) }
                                PrimaryButton(onClick = { copyText(context, u) }, contentPadding = PaddingValues(horizontal = 20.dp)) {
                                    Icon(Icons.Outlined.ContentCopy, null, Modifier.size(18.dp)); Text(stringResource(R.string.copy_link), Modifier.padding(start = 8.dp), maxLines = 1)
                                }
                            }
                        }
                        if (big) deleteButton()
                    }
                }
                // No link yet, or another one that needs a password or end date first.
                if (rules.publicLinks && list != null && (links.isEmpty() || newLinkForm)) Column(card) {
                    Text(stringResource(if (links.isEmpty()) R.string.link_none else R.string.new_link), style = MaterialTheme.typography.bodyLarge)
                    Text(stringResource(R.string.link_anyone_detail), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    val short = newPassword.isNotEmpty() && newPassword.length < 4
                    if (rules.requirePassword || latest != null) {
                        Text(stringResource(R.string.link_rules), Modifier.padding(top = 12.dp), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        if (rules.requirePassword) OutlinedTextField(newPassword, { newPassword = it }, Modifier.fillMaxWidth().padding(top = 8.dp),
                            label = { Text(stringResource(R.string.password)) }, singleLine = true, isError = short, colors = fieldColors(),
                            supportingText = { Text(stringResource(R.string.link_password_short)) },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false))
                        latest?.let { last ->
                            val day = newEnd ?: last
                            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.Button) { pickDay(day) { newEnd = it } }, verticalAlignment = Alignment.CenterVertically) {
                                Text(stringResource(R.string.link_stops_after, day.format(dayFormat)), color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelLarge)
                            }
                        }
                    }
                    Row(Modifier.fillMaxWidth().padding(top = 8.dp), horizontalArrangement = Arrangement.End) {
                        if (newLinkForm && links.isNotEmpty()) TextButton(onClick = { newLinkForm = false; newPassword = "" }) { Text(stringResource(R.string.cancel)) }
                        PrimaryButton(enabled = !creating && (!rules.requirePassword || newPassword.length >= 4), onClick = {
                            SharingWork.createLink(app, node.id, if (rules.requirePassword) newPassword else "", latest?.let { (newEnd ?: it).toString() }, false)
                        }) { Text(stringResource(R.string.create_link)) }
                    }
                }
            }
            if (twoColumns) Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Top) {
                Column(Modifier.weight(1f)) { peopleSection() }
                Spacer(Modifier.width(32.dp))
                Column(Modifier.weight(1f)) { linksSection() }
            } else {
                peopleSection()
                HorizontalDivider(Modifier.padding(top = 16.dp), color = MaterialTheme.colorScheme.outlineVariant)
                linksSection()
            }
        }
    }

    stopping?.let { sh ->
        val link = sh.type == "link"
        ConfirmDialog(stringResource(if (link) R.string.delete_link else R.string.stop_sharing),
            if (link) stringResource(R.string.stop_link_text) else stringResource(R.string.stop_user_text, shownName(sh.shareWithName?.ifBlank { null } ?: sh.shareWith ?: ""), shownName(node.name)),
            stringResource(if (link) R.string.delete else R.string.remove), { stopping = null }) {
            stopping = null
            SharingWork.stop(app, node.id, sh)
        }
    }
}
