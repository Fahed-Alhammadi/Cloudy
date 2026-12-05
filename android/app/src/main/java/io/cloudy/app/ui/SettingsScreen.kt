package io.cloudy.app.ui

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.outlined.Logout
import androidx.compose.material.icons.outlined.CloudDone
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Devices
import androidx.compose.material.icons.outlined.Fingerprint
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.Password
import androidx.compose.material.icons.outlined.PersonRemove
import androidx.compose.material.icons.outlined.PhotoCamera
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import io.cloudy.app.R
import io.cloudy.app.Services
import io.cloudy.app.data.AppLock
import io.cloudy.app.work.BackupSettings
import io.cloudy.app.work.Jobs
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.text.DateFormat
import java.util.Date

/** The server as people know it: without "https://". */
private fun serverName() = Services.session.server.substringAfter("://")

/** Storage used and the picture come only from `/api/me`: asked again when Settings or Account opens. */
@Composable
private fun RefreshAccount() = LaunchedEffect(Unit) {
    runCatching { Services.api.me() }.onSuccess { me ->
        val known = Services.session.user.value ?: return@onSuccess // signed out meanwhile
        Services.session.updateUser(me.copy(rootId = me.rootId.takeIf { r -> r > 0 } ?: known.rootId))
    }
}

/**
 * Settings, opened from the profile picture. On top the account as a card that opens the Account page (everything
 * about the account lives there: nothing of it is repeated here); under it the rows in sections without labels, like
 * Android's Settings, with About in its own last section.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(nav: NavController) {
    val context = LocalContext.current
    // Observed, so the storage numbers refreshed by /api/me show without leaving the screen.
    val u by Services.session.user.collectAsStateWithLifecycle()
    var lockOn by remember { mutableStateOf(AppLock.isEnabled(context)) }
    RefreshAccount()

    Scaffold(topBar = {
        TopAppBar(title = { Text(stringResource(R.string.settings)) },
            navigationIcon = { IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.back)) } })
    }) { pad ->
        Column(Modifier.padding(pad).fillMaxWidth().verticalScroll(rememberScrollState()).readableWidth().padding(bottom = 16.dp)) {
            SettingsGroup(Modifier.clickable(onClickLabel = stringResource(R.string.account), role = Role.Button) { nav.navigate("account") }) {
                Row(Modifier.padding(start = 16.dp, top = 16.dp, end = 12.dp, bottom = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Avatar(u?.displayName ?: "", 56.dp, u?.id, u?.avatar)
                    Column(Modifier.padding(start = 16.dp).weight(1f)) {
                        Text(u?.displayName?.ifBlank { null } ?: u?.id ?: "", style = MaterialTheme.typography.titleLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text("${u?.id} · ${serverName()}", style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, null, tint = MaterialTheme.colorScheme.outline)
                }
                StorageMeter(u, Modifier.padding(start = 16.dp, end = 16.dp, bottom = 16.dp))
            }
            SettingsGroup {
                SettingsEntry(stringResource(R.string.available_offline), Icons.Outlined.CloudDone, SettingColor.Purple) { nav.navigate("list/offline") }
                SettingsEntry(stringResource(R.string.deleted_files), Icons.Outlined.Delete, SettingColor.Gray) { nav.navigate("trash") }
            }
            SettingsGroup {
                SettingsEntry(stringResource(R.string.photo_backup), Icons.Outlined.PhotoCamera, SettingColor.Pink) { nav.navigate("backup") }
                val lockAvailable = remember { AppLock.isAvailable(context) }
                val confirmTitle = stringResource(R.string.app_lock_turn_on)
                ListItem(
                    modifier = Modifier.toggleRow(lockOn, enabled = lockAvailable || lockOn) { on ->
                        if (!on) { AppLock.setEnabled(context, false); lockOn = false }
                        // Turning it on asks once, so nobody locks themselves out by accident.
                        else context.findActivity()?.let { AppLock.confirm(it, confirmTitle) { AppLock.setEnabled(context, true); lockOn = true } }
                    },
                    colors = settingsRowColors(),
                    leadingContent = { SettingsBadge(Icons.Outlined.Fingerprint, SettingColor.Green) },
                    headlineContent = { Text(stringResource(R.string.app_lock)) },
                    supportingContent = { Text(stringResource(if (lockAvailable || lockOn) R.string.app_lock_summary else R.string.app_lock_unavailable)) },
                    trailingContent = { Switch(lockOn, onCheckedChange = null, enabled = lockAvailable || lockOn) },
                )
            }
            // Help, feedback, rating, the website, the privacy policy and the version all live in About.
            SettingsGroup {
                SettingsEntry(stringResource(R.string.about), Icons.Outlined.Info, SettingColor.Gray, stringResource(R.string.about_summary)) { nav.navigate("about") }
            }
            // Adding up the offline folder reads the disk: done in the background, shown when ready.
            val offlineBytes by produceState<Long?>(null) { value = withContext(Dispatchers.IO) { Services.offline.usedBytes() } }
            offlineBytes?.let {
                Text(stringResource(R.string.offline_storage, formatSize(it)),
                    Modifier.fillMaxWidth().padding(16.dp), textAlign = TextAlign.Center,
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.outline)
            }
        }
    }
}

/**
 * Settings → the account card: everything about the account in one place. The picture (tap to change or remove it)
 * and who is signed in where, the password and the signed-in devices, then Log out, and Delete account last, with
 * what it means under it (store rule: an account can be deleted from inside the app).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AccountScreen(nav: NavController) {
    val u by Services.session.user.collectAsStateWithLifecycle()
    var confirmLogout by rememberSaveable { mutableStateOf(false) }
    var deleteAccount by rememberSaveable { mutableStateOf(false) }
    RefreshAccount()

    Scaffold(topBar = {
        TopAppBar(title = { Text(stringResource(R.string.account)) },
            navigationIcon = { IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.back)) } })
    }) { pad ->
        Column(Modifier.padding(pad).fillMaxWidth().verticalScroll(rememberScrollState()).readableWidth().padding(bottom = 16.dp)) {
            Column(Modifier.fillMaxWidth().padding(start = 24.dp, end = 24.dp, top = 12.dp, bottom = 14.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                ProfilePicture(u, 88.dp)
                Text(u?.displayName?.ifBlank { null } ?: u?.id ?: "", Modifier.padding(top = 12.dp), style = MaterialTheme.typography.headlineSmall,
                    maxLines = 2, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center)
            }
            SettingsGroup {
                @Composable
                fun Detail(label: Int, value: String) = ListItem(colors = settingsRowColors(),
                    overlineContent = { Text(stringResource(label)) }, headlineContent = { Text(value) })
                val line = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f)
                Detail(R.string.username, u?.id ?: "")
                HorizontalDivider(Modifier.padding(start = 16.dp), color = line)
                Detail(R.string.server, serverName())
                HorizontalDivider(Modifier.padding(start = 16.dp), color = line)
                // Without a quota there is no bar to draw: a line like the two above.
                if (u?.quotaBytes == null) Detail(R.string.storage, stringResource(R.string.storage_used, formatSize(u?.used ?: 0)))
                else Column(Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) {
                    Text(stringResource(R.string.storage), Modifier.padding(bottom = 8.dp), style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                    StorageMeter(u)
                }
            }
            SettingsGroup {
                SettingsEntry(stringResource(R.string.change_password), Icons.Outlined.Password, SettingColor.Orange) { nav.navigate("password") }
                SettingsEntry(stringResource(R.string.devices), Icons.Outlined.Devices, SettingColor.Indigo) { nav.navigate("devices") }
            }
            SettingsGroup { SettingsDangerEntry(stringResource(R.string.log_out), Icons.AutoMirrored.Outlined.Logout) { confirmLogout = true } }
            SettingsGroup { SettingsDangerEntry(stringResource(R.string.delete_account), Icons.Outlined.PersonRemove) { deleteAccount = true } }
            Text(stringResource(R.string.delete_account_note), Modifier.padding(horizontal = 32.dp, vertical = 4.dp),
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
    if (deleteAccount) DeleteAccountDialog { deleteAccount = false }
    if (confirmLogout) ConfirmDialog(stringResource(R.string.log_out), stringResource(R.string.log_out_text), stringResource(R.string.log_out), { confirmLogout = false }) {
        confirmLogout = false
        // Signed out at once; the token is revoked in the background (no waiting for a slow or missing network).
        val server = Services.session.server
        Services.session.signOut()?.let { token -> Services.appScope.launch { Services.api.revoke(server, token) } }
    }
}

/**
 * Deletes the account and everything in it (App Store / Google Play rule: users can delete their account in the app).
 * Same wording and flow as the web and iPhone apps: explain what goes, confirm with the password, then sign out and
 * remove what this phone kept (offline copies, photo backup).
 */
@Composable
fun DeleteAccountDialog(onDismiss: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var password by rememberSaveable { mutableStateOf("") }
    var error by rememberSaveable { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val done = stringResource(R.string.delete_account_done)
    val unsupported = stringResource(R.string.delete_account_unsupported)
    AlertDialog(
        onDismissRequest = { if (!busy) onDismiss() },
        title = { Text(stringResource(R.string.delete_account_title)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(stringResource(R.string.delete_account_text))
                PasswordField(
                    password, { password = it; error = null }, stringResource(R.string.delete_account_password),
                    Modifier.fillMaxWidth().padding(top = 16.dp), enabled = !busy,
                    isError = error != null, supportingText = error?.let { { Text(it) } },
                )
            }
        },
        confirmButton = {
            TextButton(enabled = password.isNotEmpty() && !busy, onClick = {
                busy = true
                scope.launch {
                    try {
                        Services.api.deleteAccount(password)
                        BackupSettings(context).enabled = false
                        Jobs.schedule(context) // cancels the backup job
                        Services.offline.clearAll()
                        Services.session.signOut()
                        toast(context, done)
                    } catch (e: Exception) {
                        // Servers before 1.12 have no self-service deletion.
                        error = if ((e as? io.cloudy.app.data.ApiException)?.status == 404) unsupported else e.message ?: e.toString()
                    } finally {
                        busy = false
                    }
                }
            }) { Text(stringResource(R.string.delete_account), color = MaterialTheme.colorScheme.error) }
        },
        dismissButton = { TextButton(enabled = !busy, onClick = onDismiss) { Text(stringResource(R.string.cancel)) } },
    )
}

/** Settings → Photo backup, in the same cards as Settings: the main switch, what and when, where to, then the one button. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BackupScreen(nav: NavController) {
    val context = LocalContext.current
    val settings = remember { BackupSettings(context) }
    // The switch stays on while the "existing photos" question is open; both survive rotation.
    var enabled by rememberSaveable { mutableStateOf(settings.enabled) }
    var wifiOnly by remember { mutableStateOf(settings.wifiOnly) }
    var videos by remember { mutableStateOf(settings.includeVideos) }
    var folder by remember { mutableStateOf(settings.folder) }
    var askExisting by rememberSaveable { mutableStateOf(false) }
    var permissionDenied by rememberSaveable { mutableStateOf(false) }

    fun apply() {
        settings.enabled = enabled; settings.wifiOnly = wifiOnly; settings.includeVideos = videos
        settings.folder = folder.trim().ifEmpty { "Camera Uploads" }
        Jobs.schedule(context)
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted ->
        if (granted.values.all { it }) askExisting = true
        else { enabled = false; permissionDenied = true }
    }

    Scaffold(topBar = {
        TopAppBar(title = { Text(stringResource(R.string.photo_backup)) }, navigationIcon = { IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.back)) } })
    }) { pad ->
        Column(Modifier.padding(pad).imePadding().fillMaxWidth().verticalScroll(rememberScrollState()).readableWidth().padding(bottom = 16.dp)) {
            val rows = settingsRowColors()
            SettingsGroup {
                ListItem(headlineContent = { Text(stringResource(R.string.backup_auto)) }, supportingContent = { Text(stringResource(R.string.backup_auto_summary)) },
                    colors = rows,
                    modifier = Modifier.toggleRow(enabled) { on ->
                        if (on) {
                            enabled = true
                            if (Jobs.hasMediaPermission(context)) askExisting = true else permission.launch(Jobs.mediaPermissions())
                        } else { enabled = false; apply() }
                    },
                    trailingContent = { Switch(enabled, onCheckedChange = null) })
            }
            SettingsGroup {
                ListItem(headlineContent = { Text(stringResource(R.string.backup_videos)) }, colors = rows, modifier = Modifier.toggleRow(videos) { videos = it; apply() },
                    trailingContent = { Switch(videos, onCheckedChange = null) })
                ListItem(headlineContent = { Text(stringResource(R.string.backup_wifi)) }, colors = rows, modifier = Modifier.toggleRow(wifiOnly) { wifiOnly = it; apply() },
                    trailingContent = { Switch(wifiOnly, onCheckedChange = null) })
            }
            SettingsGroup {
                OutlinedTextField(folder, { folder = it; apply() }, label = { Text(stringResource(R.string.backup_folder)) }, singleLine = true,
                    modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 16.dp))
            }
            // The one filled button on the screen.
            Button(enabled = enabled, onClick = {
                apply(); Jobs.backupNow(context)
                toast(context, context.getString(if (Jobs.waitsForWifi(context)) R.string.backup_waits_wifi else R.string.backup_started))
            }, modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 10.dp)) { Text(stringResource(R.string.backup_now)) }
            if (settings.lastRun > 0) Text(stringResource(R.string.backup_last_run, DateFormat.getDateTimeInstance().format(Date(settings.lastRun)), settings.lastResult),
                Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.outline)
        }
    }
    // Declined (or declined before, so Android no longer shows its dialog): say why and offer the app's settings.
    if (permissionDenied) AlertDialog(
        onDismissRequest = { permissionDenied = false },
        title = { Text(stringResource(R.string.photo_backup)) },
        text = { Text(stringResource(R.string.backup_permission_needed)) },
        confirmButton = { TextButton(onClick = {
            permissionDenied = false
            runCatching { context.startActivity(android.content.Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))) }
        }) { Text(stringResource(R.string.open_settings)) } },
        dismissButton = { TextButton(onClick = { permissionDenied = false }) { Text(stringResource(R.string.cancel)) } },
    )
    if (askExisting) AlertDialog(
        onDismissRequest = {},
        title = { Text(stringResource(R.string.backup_existing_title)) },
        text = { Text(stringResource(R.string.backup_existing_text)) },
        confirmButton = { TextButton(onClick = { askExisting = false; settings.lastAdded = 0; settings.failed = emptyMap(); apply(); Jobs.backupNow(context) }) { Text(stringResource(R.string.backup_upload_all)) } },
        dismissButton = { TextButton(onClick = { askExisting = false; settings.lastAdded = System.currentTimeMillis() / 1000; settings.failed = emptyMap(); apply() }) { Text(stringResource(R.string.backup_only_new)) } },
    )
}
