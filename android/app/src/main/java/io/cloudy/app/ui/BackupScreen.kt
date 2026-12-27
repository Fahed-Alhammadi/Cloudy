package io.cloudy.app.ui

import android.content.Context
import android.content.SharedPreferences
import android.net.Uri
import android.provider.MediaStore
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Cancel
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Sync
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material.icons.outlined.WifiOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import androidx.work.WorkInfo
import androidx.work.WorkManager
import io.cloudy.app.R
import io.cloudy.app.work.BackupSettings
import io.cloudy.app.work.BackupWorker
import io.cloudy.app.work.Jobs
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.withContext

/** What the backup jobs are doing now: a run (with how far it is), or a "Back up now" waiting for its network. */
private class BackupRun(val running: Boolean, val done: Int, val total: Int, val waiting: Boolean)

@Composable
private fun rememberBackupRun(): BackupRun {
    val context = LocalContext.current
    val run by remember {
        val wm = WorkManager.getInstance(context.applicationContext)
        combine(wm.getWorkInfosForUniqueWorkFlow("backup"), wm.getWorkInfosForUniqueWorkFlow("backup-now")) { a, b ->
            val now = (a + b).firstOrNull { it.state == WorkInfo.State.RUNNING }
            BackupRun(now != null, now?.progress?.getInt(BackupWorker.PROGRESS_DONE, 0) ?: 0,
                now?.progress?.getInt(BackupWorker.PROGRESS_TOTAL, 0) ?: 0, b.any { it.state == WorkInfo.State.ENQUEUED })
        }
    }.collectAsStateWithLifecycle(BackupRun(false, 0, 0, false))
    return run
}

/** The names of the photos and videos that could not be uploaded ("i<id>" / "v<id>"), read from the phone's media. */
private suspend fun failedNames(context: Context, keys: Collection<String>): List<String> = withContext(Dispatchers.IO) {
    keys.take(3).mapNotNull { key ->
        val collection = if (key.startsWith("v")) MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Images.Media.EXTERNAL_CONTENT_URI
        val id = key.drop(1).toLongOrNull() ?: return@mapNotNull null
        runCatching {
            context.contentResolver.query(collection, arrayOf(MediaStore.MediaColumns.DISPLAY_NAME), "${MediaStore.MediaColumns._ID} = ?",
                arrayOf(id.toString()), null)?.use { c -> if (c.moveToFirst()) c.getString(0) else null }
        }.getOrNull()
    }
}

/**
 * More → Camera backup (boards 11, 11b): the main switch, what the backup is doing now, its settings (Wi-Fi only,
 * videos, upload folder), then how the last run went, the photos that could not be uploaded (with Retry) and a word
 * on Android's scheduling. Photo access is asked for only when the switch is turned on; without it a card says why
 * in one line and opens the app's settings. The work itself is all in Workers.kt (one run at a time, Wi-Fi only,
 * failed photos tried again daily).
 */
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
    var editFolder by rememberSaveable { mutableStateOf(false) }
    var askRecheck by rememberSaveable { mutableStateOf(false) }
    /** The user said no to photo access (here, or in the system settings since): the card stays until access is given. */
    var denied by rememberSaveable { mutableStateOf(false) }
    var access by remember { mutableStateOf(Jobs.hasMediaPermission(context)) }
    // Back from the system settings: look again.
    LifecycleResumeEffect(Unit) {
        access = Jobs.hasMediaPermission(context)
        if (access) denied = false
        onPauseOrDispose { }
    }
    // A run writes its outcome into the settings: read them again when they change.
    var changes by remember { mutableIntStateOf(0) }
    DisposableEffect(Unit) {
        val prefs = context.getSharedPreferences("backup", Context.MODE_PRIVATE)
        val listener = SharedPreferences.OnSharedPreferenceChangeListener { _, _ -> changes++ }
        prefs.registerOnSharedPreferenceChangeListener(listener)
        onDispose { prefs.unregisterOnSharedPreferenceChangeListener(listener) }
    }
    val lastRun = remember(changes) { settings.lastRun }
    val lastResult = remember(changes) { settings.lastResult }
    val failed = remember(changes) { settings.failed.keys.sorted() }
    val names by produceState(emptyList<String>(), failed) { value = failedNames(context, failed) }
    val run = rememberBackupRun()

    fun apply() {
        settings.enabled = enabled; settings.wifiOnly = wifiOnly; settings.includeVideos = videos
        settings.folder = folder.trim().ifEmpty { "Camera Uploads" }
        Jobs.schedule(context)
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted ->
        access = Jobs.hasMediaPermission(context)
        if (granted.values.all { it }) { denied = false; askExisting = true }
        else { enabled = false; denied = true; apply() }
    }
    // Turned on in Cloudy, but access was taken away in the system settings since: the same card.
    val noAccess = denied || (enabled && !access)

    Scaffold(topBar = { BackTopBar(stringResource(R.string.photo_backup), nav) }) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().verticalScroll(rememberScrollState()).readableWidth().padding(bottom = 24.dp)) {
            val colors = MaterialTheme.colorScheme
            val on = enabled && !noAccess
            // The main switch: a card that turns blue when on.
            Row(Modifier.padding(horizontal = 16.dp, vertical = 8.dp).fillMaxWidth().clip(RoundedCornerShape(16.dp))
                .background(if (on) colors.primaryContainer else colors.surfaceContainerHigh)
                .toggleRow(on) { want ->
                    if (want) {
                        enabled = true
                        if (Jobs.hasMediaPermission(context)) { access = true; askExisting = true } else permission.launch(Jobs.mediaPermissions())
                    } else { enabled = false; apply() }
                }
                .heightIn(min = 72.dp).padding(horizontal = 20.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(stringResource(R.string.backup_main), style = MaterialTheme.typography.titleLarge,
                        color = if (on) colors.onPrimaryContainer else colors.onSurface)
                    Text(stringResource(R.string.backup_auto_summary), style = MaterialTheme.typography.bodyMedium,
                        color = if (on) colors.onPrimaryContainer else colors.onSurfaceVariant)
                }
                CheckSwitch(on, null)
            }

            if (noAccess) {
                // Board 11b: why, in one line, and the way to fix it. Never a prompt of our own before Android's.
                Row(Modifier.padding(horizontal = 16.dp, vertical = 8.dp).fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(cloudy.warningSoft)
                    .padding(16.dp).semantics(mergeDescendants = false) { liveRegion = LiveRegionMode.Polite }) {
                    Icon(Icons.Outlined.WarningAmber, null, tint = cloudy.warning, modifier = Modifier.size(24.dp))
                    Column(Modifier.padding(start = 12.dp).weight(1f)) {
                        Text(stringResource(R.string.backup_no_access_title), style = MaterialTheme.typography.titleMedium, color = colors.onSurface)
                        Text(stringResource(R.string.backup_no_access_text), Modifier.padding(top = 4.dp), style = MaterialTheme.typography.bodyMedium,
                            color = colors.onSurface)
                        Button(colors = cloudyButtonColors(), modifier = Modifier.padding(top = 12.dp), onClick = {
                            runCatching { context.startActivity(android.content.Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                Uri.fromParts("package", context.packageName, null))) }
                        }) {
                            Icon(Icons.Outlined.Settings, null, Modifier.size(18.dp))
                            Text(stringResource(R.string.open_settings), Modifier.padding(start = 8.dp))
                        }
                    }
                }
            } else if (on && (run.running || run.waiting)) {
                // What the backup is doing right now (board 11).
                Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp).fillMaxWidth().clip(RoundedCornerShape(16.dp))
                    .border(1.dp, colors.outlineVariant, RoundedCornerShape(16.dp)).background(colors.surfaceContainerLowest).padding(16.dp)
                    .semantics(mergeDescendants = true) { }) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(if (run.running) Icons.Outlined.Sync else Icons.Outlined.WifiOff, null, tint = colors.primary, modifier = Modifier.size(24.dp))
                        Column(Modifier.padding(start = 14.dp).weight(1f)) {
                            Text(stringResource(if (run.running) R.string.backup_state_running else R.string.backup_waiting), style = MaterialTheme.typography.titleMedium)
                            Text(when {
                                !run.running -> stringResource(R.string.backup_waits_wifi)
                                run.total > 0 -> stringResource(R.string.backup_progress, run.done, run.total)
                                else -> stringResource(R.string.backup_progress_starting)
                            }, style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant)
                        }
                    }
                    if (run.running) {
                        if (run.total > 0) LinearProgressIndicator({ run.done.toFloat() / run.total }, Modifier.padding(top = 14.dp).fillMaxWidth(), color = cloudy.primaryFill)
                        else LinearProgressIndicator(Modifier.padding(top = 14.dp).fillMaxWidth(), color = cloudy.primaryFill)
                    }
                }
            }

            // The settings: dimmed while Cloudy can't see the photos (board 11b).
            val usable = !noAccess
            Column(Modifier.alpha(if (usable) 1f else 0.45f)) {
                SectionTitle(stringResource(R.string.backup_settings), usable)
                ListItem(headlineContent = { Text(stringResource(R.string.backup_wifi)) }, supportingContent = { Text(stringResource(R.string.backup_wifi_summary)) },
                    colors = settingsRowColors(), modifier = Modifier.toggleRow(wifiOnly, usable) { wifiOnly = it; apply() },
                    trailingContent = { CheckSwitch(wifiOnly, null, enabled = usable) })
                ListItem(headlineContent = { Text(stringResource(R.string.backup_videos)) }, supportingContent = { Text(stringResource(R.string.backup_videos_summary)) },
                    colors = settingsRowColors(), modifier = Modifier.toggleRow(videos, usable) { videos = it; apply() },
                    trailingContent = { CheckSwitch(videos, null, enabled = usable) })
                ListItem(headlineContent = { Text(stringResource(R.string.backup_folder)) },
                    supportingContent = { Text(stringResource(R.string.backup_folder_place, folder)) },
                    colors = settingsRowColors(), modifier = Modifier.clickable(enabled = usable) { editFolder = true })
            }

            SectionTitle(stringResource(R.string.backup_status), true)
            ListItem(headlineContent = { Text(stringResource(R.string.backup_last)) }, colors = settingsRowColors(),
                supportingContent = {
                    Text(if (lastRun <= 0) stringResource(R.string.backup_never)
                        else formatWhenLong(context, java.time.Instant.ofEpochMilli(lastRun).toString()) + (if (lastResult.isNotEmpty()) "\n$lastResult" else ""))
                })
            if (failed.isNotEmpty() && enabled) {
                ListItem(colors = settingsRowColors(),
                    leadingContent = { Icon(Icons.Filled.Cancel, null, tint = cloudy.danger, modifier = Modifier.size(28.dp)) },
                    headlineContent = { Text(pluralStringResource(R.plurals.n_couldnt_upload, failed.size, failed.size)) },
                    supportingContent = {
                        Text((names.takeIf { it.isNotEmpty() }?.joinToString(", ")?.let { "$it · " } ?: "") + stringResource(R.string.backup_retry_daily))
                    },
                    trailingContent = {
                        TextButton(enabled = usable, onClick = {
                            Jobs.backupNow(context)
                            toast(context, context.getString(if (Jobs.waitsForWifi(context)) R.string.backup_waits_wifi else R.string.backup_started))
                        }) { Text(stringResource(R.string.retry)) }
                    })
            }
            // "Back up now" (it also tries the failed ones): the one button of the page.
            OutlinedButton(enabled = on && !run.running, onClick = {
                apply(); Jobs.backupNow(context)
                toast(context, context.getString(if (Jobs.waitsForWifi(context)) R.string.backup_waits_wifi else R.string.backup_started))
            }, modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 8.dp)) { Text(stringResource(R.string.backup_now)) }
            TextButton(enabled = on && !run.running, onClick = { askRecheck = true },
                modifier = Modifier.padding(start = 16.dp, end = 16.dp)) { Text(stringResource(R.string.backup_recheck)) }
            Row(Modifier.padding(start = 16.dp, end = 16.dp, top = 20.dp), verticalAlignment = Alignment.Top) {
                Icon(Icons.Outlined.Info, null, tint = colors.onSurfaceVariant, modifier = Modifier.size(20.dp))
                Text(stringResource(R.string.backup_note), Modifier.padding(start = 12.dp), style = MaterialTheme.typography.bodySmall,
                    color = colors.onSurfaceVariant)
            }
        }
    }
    if (editFolder) TextPrompt(stringResource(R.string.backup_folder), folder, confirm = stringResource(R.string.save), keepExtension = false,
        onDismiss = { editFolder = false }) { name -> editFolder = false; folder = name; apply() }
    if (askRecheck) AlertDialog(
        onDismissRequest = { askRecheck = false },
        title = { Text(stringResource(R.string.backup_recheck_title)) },
        text = { Text(stringResource(if (settings.startedAt > 0) R.string.backup_recheck_text_new else R.string.backup_recheck_text)) },
        confirmButton = { TextButton(onClick = {
            askRecheck = false; settings.recheck = true; apply(); Jobs.backupNow(context)
            toast(context, context.getString(if (Jobs.waitsForWifi(context)) R.string.backup_waits_wifi else R.string.backup_started))
        }) { Text(stringResource(R.string.backup_recheck_confirm)) } },
        dismissButton = { TextButton(onClick = { askRecheck = false }) { Text(stringResource(R.string.cancel)) } },
    )
    if (askExisting) AlertDialog(
        onDismissRequest = {},
        title = { Text(stringResource(R.string.backup_existing_title)) },
        text = { Text(stringResource(R.string.backup_existing_text)) },
        confirmButton = { TextButton(onClick = { askExisting = false; settings.lastAdded = 0; settings.startedAt = 0; settings.failed = emptyMap(); apply(); Jobs.backupNow(context) }) { Text(stringResource(R.string.backup_upload_all)) } },
        dismissButton = { TextButton(onClick = { askExisting = false; settings.lastAdded = System.currentTimeMillis() / 1000; settings.startedAt = settings.lastAdded; settings.failed = emptyMap(); apply() }) { Text(stringResource(R.string.backup_only_new)) } },
    )
}

/** A section's title on a settings page (board 11: "Settings", "Status"), blue when its rows can be used. */
@Composable
private fun SectionTitle(text: String, active: Boolean) =
    Text(text, Modifier.padding(start = 16.dp, end = 16.dp, top = 20.dp, bottom = 4.dp).semantics { heading() },
        style = MaterialTheme.typography.titleSmall, color = if (active) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant)

