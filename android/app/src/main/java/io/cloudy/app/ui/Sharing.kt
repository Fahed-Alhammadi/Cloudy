package io.cloudy.app.ui

import android.app.DatePickerDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import androidx.compose.animation.Crossfade
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.EditCalendar
import androidx.compose.material.icons.outlined.GroupRemove
import androidx.compose.material.icons.outlined.Groups
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.LinkOff
import androidx.compose.material.icons.outlined.PersonRemove
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SheetValue
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import io.cloudy.app.R
import io.cloudy.app.Services
import io.cloudy.app.data.FileNode
import io.cloudy.app.data.Share
import io.cloudy.app.data.Sharees
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

// ---------------------------------------------------------------- Shared tab

/**
 * The Shared tab: what others shared with you, and what you shared (with people, or by link), as two sides of one
 * screen. The side is saved with the screen: the tab comes back the way it was left, and a new sign-in starts
 * with "With you".
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SharedScreen(nav: NavController) {
    var sharedByYou by rememberSaveable { mutableStateOf(false) }
    Scaffold(topBar = {
        TopAppBar(title = { Text(stringResource(R.string.tab_shared)) }, actions = {
            // With the rail at the side, the picture is at the rail's bottom instead.
            if (!hasRail()) ProfileButton(Modifier.padding(end = 4.dp)) { nav.navigate("settings") }
        })
    }) { pad ->
        Column(Modifier.padding(pad).fillMaxSize()) {
            // Both halves the same width, across the screen on a phone and no wider than a form on a tablet.
            Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), contentAlignment = Alignment.Center) {
                SingleChoiceSegmentedButtonRow(Modifier.widthIn(max = 480.dp).fillMaxWidth()) {
                    SegmentedButton(!sharedByYou, { sharedByYou = false }, SegmentedButtonDefaults.itemShape(0, 2), Modifier.weight(1f)) {
                        Text(stringResource(R.string.shared_with_you_side), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    SegmentedButton(sharedByYou, { sharedByYou = true }, SegmentedButtonDefaults.itemShape(1, 2), Modifier.weight(1f)) {
                        Text(stringResource(R.string.shared_by_you_side), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
            // Each side is its own list with its own cache; switching sides starts the other at its top.
            Crossfade(sharedByYou, label = "shared side") { byYou -> NodeListContent(nav, if (byYou) "shared-out" else "shared-in") }
        }
    }
}

// ---------------------------------------------------------------- sharing one file or folder

private fun copyText(context: Context, text: String) {
    context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText(context.getString(R.string.public_link), text))
    // Android 13 and later show what was copied themselves.
    if (Build.VERSION.SDK_INT < 33) toast(context, context.getString(R.string.link_copied))
}

/** Sentence case for a line put together from parts ("password · expires 9 Nov" → "Password · expires 9 Nov"). */
private fun String.sentence() = replaceFirstChar { it.uppercase() }

/**
 * What the sharing sheet has asked the server for. The requests run in the app's scope, not the sheet's: the server
 * carries out a request it has received whether or not the sheet is still open, so closing the sheet or turning the
 * phone must neither report it as failed nor let a second tap send it again. The sheet on screen (the same one, or
 * the one rebuilt after a rotation) reads the outcome from here.
 */
private object SharingWork {
    /** Files a link is being created for / a person is being added to. */
    val creating = mutableStateMapOf<Long, Unit>()
    val adding = mutableStateMapOf<Long, Unit>()
    /** Per file: goes up when its shares changed (the sheet loads them again)… */
    val changes = mutableStateMapOf<Long, Int>()
    /** …and when a link was created or a person added (the sheet empties the form that was sent). */
    val linksMade = mutableStateMapOf<Long, Int>()
    val peopleAdded = mutableStateMapOf<Long, Int>()

    private fun MutableMap<Long, Int>.bump(id: Long) { this[id] = (this[id] ?: 0) + 1 }

    private fun run(app: Context, node: Long, busy: MutableMap<Long, Unit>?, done: MutableMap<Long, Int>?, success: Int?, request: suspend () -> Unit) {
        busy?.put(node, Unit)
        Services.appScope.launch {
            try {
                request()
                done?.bump(node)
                success?.let { toast(app, app.getString(it)) }
            } catch (e: Exception) {
                toast(app, e.message ?: app.getString(R.string.failed))
            }
            busy?.remove(node)
            changes.bump(node)
        }
    }

    fun createLink(app: Context, node: Long, password: String, expires: String?, upload: Boolean) =
        run(app, node, creating, linksMade, R.string.link_created) { Services.api.createLink(node, password, expires, upload) }

    fun shareWith(app: Context, node: Long, target: String, canEdit: Boolean) =
        run(app, node, adding, peopleAdded, R.string.shared_toast) { Services.api.shareWith(node, target, canEdit) }

    fun stop(app: Context, node: Long, share: Share) = run(app, node, null, null, null) { Services.api.deleteShare(share.id) }
}

/**
 * Everything about sharing one file or folder, in one sheet: its public links (copy, send, stop), a new link (an
 * optional password and last day; uploads by visitors for a folder), and the people and groups it is shared with
 * (add one, with or without editing; stop). It replaced three dialogs: "Share link", "Share with people" and
 * "Manage sharing".
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SharingSheet(node: FileNode, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val app = context.applicationContext
    val failed = stringResource(R.string.failed)
    var shares by remember { mutableStateOf<List<Share>?>(null) }
    var loadError by remember { mutableStateOf<String?>(null) }
    val loads = remember { intArrayOf(0) }
    var stopping by rememberSaveable(stateSaver = jsonSaver<Share>()) { mutableStateOf<Share?>(null) }
    // What was typed survives rotation.
    var password by rememberSaveable { mutableStateOf("") }
    var expires by rememberSaveable { mutableStateOf<LocalDate?>(null) } // last day the link works
    var allowUpload by rememberSaveable { mutableStateOf(false) }
    val creating = node.id in SharingWork.creating
    var target by rememberSaveable { mutableStateOf("") }
    var canEdit by rememberSaveable { mutableStateOf(false) }
    val adding = node.id in SharingWork.adding
    var suggestions by remember { mutableStateOf<Sharees?>(null) }

    // Only the newest answer counts (a slow first load must not replace the list that already has the new link), and
    // a failed load says so instead of looking like "not shared".
    suspend fun load() {
        val mine = ++loads[0]
        try {
            val got = Services.api.shares(node.id)
            if (mine == loads[0]) { shares = got; loadError = null }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (mine == loads[0]) loadError = e.message ?: failed
        }
    }
    val changes = SharingWork.changes[node.id] ?: 0
    var retries by remember { mutableIntStateOf(0) }
    LaunchedEffect(node.id, changes, retries) { load() }
    // A form that was sent is emptied once the server has done it, also when that was during a rotation.
    val linksMade = SharingWork.linksMade[node.id] ?: 0
    var linksSeen by rememberSaveable { mutableIntStateOf(linksMade) }
    val peopleAdded = SharingWork.peopleAdded[node.id] ?: 0
    var peopleSeen by rememberSaveable { mutableIntStateOf(peopleAdded) }
    LaunchedEffect(target) {
        if (target.isBlank()) { suggestions = null; return@LaunchedEffect }
        delay(250) // one lookup per pause in typing, not per letter
        runCatching { Services.api.sharees(target.trim().removePrefix("group:")) }.onSuccess { suggestions = it }
    }
    // The server refuses link passwords under 4 characters (1.19+); said here, before sending. A blank one
    // means no password (it is not sent).
    val passwordTooShort = password.isNotBlank() && password.length < 4
    val scroll = rememberScrollState()
    // Suggestions come up under the field, which the keyboard has just pushed to its edge: the form they belong to is
    // the end of the sheet, so show the end.
    val suggested = suggestions?.let { it.users.size + it.groups.size } ?: 0
    LaunchedEffect(suggested) { if (suggested > 0) { delay(50); scroll.animateScrollTo(scroll.maxValue) } }

    @Composable
    fun Heading(label: Int) = Text(stringResource(label), Modifier.padding(start = 24.dp, end = 24.dp, top = 20.dp, bottom = 4.dp).semantics { heading() },
        style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary)

    /** One share: what it is, its details (two lines at most: "visitors can upload" has to fit), and its buttons. */
    @Composable
    fun ShareRow(leading: @Composable () -> Unit, title: String, details: String, buttons: @Composable () -> Unit) =
        Row(Modifier.fillMaxWidth().heightIn(min = 64.dp).padding(start = 24.dp, end = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(40.dp), contentAlignment = Alignment.Center) { leading() }
            Column(Modifier.weight(1f).padding(start = 16.dp, end = 4.dp)) {
                Text(title, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(details, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
            buttons()
        }

    // Fully open at once: half-open, the forms would sit under the keyboard. No wider than Material's 640 dp on tablets.
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberBottomSheetState(SheetValue.Hidden, setOf(SheetValue.Hidden, SheetValue.Expanded))) {
        val focus = LocalFocusManager.current // the sheet's own (it is a window of its own), to put the keyboard away
        LaunchedEffect(linksMade) {
            if (linksMade > linksSeen) { password = ""; expires = null; allowUpload = false; focus.clearFocus() } // the new link is at the top
            linksSeen = linksMade
        }
        LaunchedEffect(peopleAdded) {
            if (peopleAdded > peopleSeen) { target = ""; canEdit = false; focus.clearFocus() }
            peopleSeen = peopleAdded
        }
        Column(Modifier.fillMaxWidth().imePadding().verticalScroll(scroll).padding(bottom = 24.dp)) {
            Text(stringResource(R.string.sharing_title, node.name), Modifier.padding(horizontal = 24.dp), style = MaterialTheme.typography.titleLarge,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
            val list = shares
            loadError?.let { error ->
                Row(Modifier.fillMaxWidth().padding(start = 24.dp, end = 12.dp, top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(error, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error)
                    TextButton(onClick = { loadError = null; retries++ }) { Text(stringResource(R.string.try_again)) }
                }
            }
            if (list == null && loadError == null) Box(Modifier.fillMaxWidth().padding(top = 16.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp) }
            val links = list.orEmpty().filter { it.type == "link" }
            val people = list.orEmpty().filter { it.type != "link" }

            // ---- links
            if (links.isNotEmpty()) Heading(R.string.links)
            links.forEach { sh ->
                ShareRow(
                    leading = { Icon(Icons.Outlined.Link, null, tint = MaterialTheme.colorScheme.onSurfaceVariant) },
                    title = stringResource(R.string.public_link),
                    details = listOfNotNull(
                        if (sh.hasPassword) stringResource(R.string.share_password) else null,
                        sh.expiresAt?.let { stringResource(R.string.share_expires, formatWhen(it)) }, // the day is enough here
                        if (sh.canEdit) stringResource(R.string.share_uploads) else null,
                    ).joinToString(" · ").ifEmpty { stringResource(R.string.share_anyone) }.sentence(),
                ) {
                    sh.url?.let { url ->
                        IconButton(onClick = { copyText(context, Services.api.url(url)) }) { Icon(Icons.Outlined.ContentCopy, stringResource(R.string.copy_link)) }
                        IconButton(onClick = { shareText(context, Services.api.url(url)) }) { Icon(Icons.Outlined.Share, stringResource(R.string.send_link)) }
                    }
                    IconButton(onClick = { stopping = sh }) { Icon(Icons.Outlined.LinkOff, stringResource(R.string.stop_sharing), tint = MaterialTheme.colorScheme.error) }
                }
            }

            // ---- a new link
            Heading(R.string.new_link)
            Text(stringResource(R.string.link_anyone, node.name), Modifier.padding(horizontal = 24.dp), style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
            // Shown as typed: it has to be passed on to whoever gets the link. The password keyboard keeps it out of suggestions.
            OutlinedTextField(password, { password = it }, Modifier.fillMaxWidth().padding(start = 24.dp, end = 24.dp, top = 12.dp),
                label = { Text(stringResource(R.string.link_password)) }, singleLine = true, isError = passwordTooShort,
                supportingText = if (passwordTooShort) { { Text(stringResource(R.string.link_password_short)) } } else null,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false))
            Row(Modifier.fillMaxWidth().padding(start = 8.dp, end = 12.dp, top = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Row(Modifier.weight(1f).heightIn(min = 48.dp).clickable(role = Role.Button) {
                    val d = expires ?: LocalDate.now().plusDays(7)
                    DatePickerDialog(context, { _, y, m, dd -> expires = LocalDate.of(y, m + 1, dd) }, d.year, d.monthValue - 1, d.dayOfMonth)
                        .apply { datePicker.minDate = System.currentTimeMillis() }.show()
                }.padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Outlined.EditCalendar, null, tint = MaterialTheme.colorScheme.primary)
                    Text(expires?.let { stringResource(R.string.link_expires_on, it.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))) }
                        ?: stringResource(R.string.link_expires_never), Modifier.padding(start = 16.dp), color = MaterialTheme.colorScheme.primary,
                        style = MaterialTheme.typography.labelLarge)
                }
                if (expires != null) IconButton(onClick = { expires = null }) { Icon(Icons.Outlined.Close, stringResource(R.string.link_remove_expiry)) }
            }
            // Public upload into shared folders (a "file drop"); files can't take uploads.
            if (node.isDir) SwitchRow(stringResource(R.string.link_allow_upload), allowUpload, Modifier.padding(horizontal = 24.dp)) { allowUpload = it }
            FilledTonalButton(enabled = !creating && !passwordTooShort, modifier = Modifier.align(Alignment.End).padding(end = 24.dp, top = 4.dp), onClick = {
                // Disabled until the answer is here (a second tap would make a second link); then the form is emptied
                // and the new link appears above, with its copy and send buttons.
                SharingWork.createLink(app, node.id, password, expires?.toString(), allowUpload && node.isDir)
            }) { Text(stringResource(R.string.create_link)) }

            HorizontalDivider(Modifier.padding(top = 16.dp), color = MaterialTheme.colorScheme.outlineVariant)

            // ---- people and groups
            Heading(R.string.people_and_groups)
            people.forEach { sh ->
                val group = sh.type == "group"
                ShareRow(
                    leading = {
                        if (group) Icon(Icons.Outlined.Groups, null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
                        else Avatar(sh.shareWithName ?: sh.shareWith ?: "", 40.dp, sh.shareWith, sh.shareWithAvatar)
                    },
                    title = if (group) stringResource(R.string.group_name, sh.shareWith ?: "") else sh.shareWithName?.ifBlank { null } ?: sh.shareWith ?: "",
                    details = stringResource(if (sh.canEdit) R.string.share_can_edit else R.string.share_read_only).sentence(),
                ) {
                    IconButton(onClick = { stopping = sh }) {
                        Icon(if (group) Icons.Outlined.GroupRemove else Icons.Outlined.PersonRemove, stringResource(R.string.stop_sharing), tint = MaterialTheme.colorScheme.error)
                    }
                }
            }
            OutlinedTextField(target, { target = it }, Modifier.fillMaxWidth().padding(start = 24.dp, end = 24.dp, top = 8.dp),
                label = { Text(stringResource(R.string.username_or_group)) }, singleLine = true,
                keyboardOptions = KeyboardOptions(autoCorrectEnabled = false))
            // People with their picture, then groups; five at most. Not the one already in the field.
            val typed = target.trim()
            val users = suggestions?.users.orEmpty().filter { it.id != typed }.take(5)
            users.forEach { u ->
                Row(Modifier.fillMaxWidth().clickable { target = u.id }.heightIn(min = 48.dp).padding(horizontal = 24.dp), verticalAlignment = Alignment.CenterVertically) {
                    Avatar(u.displayName.ifBlank { u.id }, 32.dp, u.id, u.avatar)
                    Text(if (u.displayName.isBlank()) u.id else "${u.displayName} (${u.id})", Modifier.padding(start = 12.dp), maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            suggestions?.groups.orEmpty().filter { "group:${it.id}" != typed }.take(5 - users.size).forEach { g ->
                Row(Modifier.fillMaxWidth().clickable { target = "group:${g.id}" }.heightIn(min = 48.dp).padding(horizontal = 24.dp), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(32.dp), contentAlignment = Alignment.Center) { Icon(Icons.Outlined.Groups, null) }
                    Text(stringResource(R.string.group_name, g.id), Modifier.padding(start = 12.dp), maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            SwitchRow(stringResource(R.string.can_edit), canEdit, Modifier.padding(horizontal = 24.dp)) { canEdit = it }
            FilledTonalButton(enabled = target.isNotBlank() && !adding, modifier = Modifier.align(Alignment.End).padding(end = 24.dp, top = 4.dp), onClick = {
                SharingWork.shareWith(app, node.id, target.trim(), canEdit) // disabled meanwhile: a second tap would share twice
            }) { Text(stringResource(R.string.share)) }
        }
    }

    stopping?.let { sh ->
        ConfirmDialog(stringResource(R.string.stop_sharing),
            if (sh.type == "link") stringResource(R.string.stop_link_text) else stringResource(R.string.stop_user_text, sh.shareWithName?.ifBlank { null } ?: sh.shareWith ?: "", node.name),
            stringResource(R.string.stop_sharing), { stopping = null }) {
            stopping = null
            SharingWork.stop(app, node.id, sh)
        }
    }
}
