package io.cloudy.app.ui

import android.content.Context
import android.content.SharedPreferences
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Sync
import androidx.compose.material.icons.outlined.PauseCircleOutline
import androidx.compose.material.icons.outlined.RemoveCircleOutline
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.material3.MaterialTheme
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.work.WorkInfo
import androidx.work.WorkManager
import io.cloudy.app.R
import io.cloudy.app.Services
import io.cloudy.app.data.Connection
import io.cloudy.app.data.Transfer
import io.cloudy.app.data.Transfers
import io.cloudy.app.work.BackupSettings
import io.cloudy.app.work.Jobs
import kotlinx.coroutines.flow.combine

/** A status line: its icon (never colour alone), its words and their colour. */
class StatusLine(val icon: ImageVector, val text: String, val color: Color, val good: Boolean)

/** What Camera backup is doing, from its settings and the backup jobs (Home's card, More, Photos' chip). */
enum class BackupState { OFF, ON, RUNNING, NO_ACCESS, NOT_UPLOADED, FAILED }

class BackupStatus(val state: BackupState, val notUploaded: Int)

/**
 * Camera backup's state, kept current: the settings file is watched (a run writes its outcome there) and so are the
 * two backup jobs (running or not).
 */
@Composable
fun rememberBackupStatus(): BackupStatus {
    val context = LocalContext.current
    val settings = remember { BackupSettings(context) }
    // Goes up whenever the backup's settings change (switched, a run finished): read them again.
    var changes by remember { mutableIntStateOf(0) }
    DisposableEffect(Unit) {
        val prefs = context.getSharedPreferences("backup", Context.MODE_PRIVATE)
        val listener = SharedPreferences.OnSharedPreferenceChangeListener { _, _ -> changes++ }
        prefs.registerOnSharedPreferenceChangeListener(listener)
        onDispose { prefs.unregisterOnSharedPreferenceChangeListener(listener) }
    }
    val running by remember {
        val wm = WorkManager.getInstance(context.applicationContext)
        combine(wm.getWorkInfosForUniqueWorkFlow("backup"), wm.getWorkInfosForUniqueWorkFlow("backup-now")) { a, b ->
            (a + b).any { it.state == WorkInfo.State.RUNNING }
        }
    }.collectAsStateWithLifecycle(false)
    // Read again after every change of the settings.
    val enabled = remember(changes) { settings.enabled }
    val failed = remember(changes) { if (enabled) settings.failed.size else 0 }
    val lastFailed = remember(changes) { settings.lastFailed }
    val state = when {
        !enabled -> BackupState.OFF
        !Jobs.hasMediaPermission(context) -> BackupState.NO_ACCESS
        running -> BackupState.RUNNING
        lastFailed -> BackupState.FAILED
        failed > 0 -> BackupState.NOT_UPLOADED
        else -> BackupState.ON
    }
    return BackupStatus(state, failed)
}

/** The backup's state as one short line ("On", "Backing up", "3 not uploaded"…). */
@Composable
fun BackupStatus.line(): StatusLine {
    val c = cloudy
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    return when (state) {
        BackupState.OFF -> StatusLine(Icons.Outlined.RemoveCircleOutline, stringResource(R.string.backup_state_off), muted, false)
        BackupState.ON -> StatusLine(Icons.Outlined.CheckCircle, stringResource(R.string.backup_state_on), c.success, true)
        BackupState.RUNNING -> StatusLine(Icons.Outlined.Sync, stringResource(R.string.backup_state_running), MaterialTheme.colorScheme.primary, true)
        BackupState.NO_ACCESS -> StatusLine(Icons.Outlined.ErrorOutline, stringResource(R.string.backup_state_no_access), c.warning, false)
        BackupState.NOT_UPLOADED -> StatusLine(Icons.Outlined.ErrorOutline, pluralStringResource(R.plurals.n_not_uploaded, notUploaded, notUploaded), c.warning, false)
        BackupState.FAILED -> StatusLine(Icons.Outlined.ErrorOutline, stringResource(R.string.backup_state_failed), c.danger, false)
    }
}

/** Whether the server answers, as the app's own requests found it (see [Connection]). */
@Composable
fun rememberServerLine(): StatusLine {
    val state by Connection.state.collectAsStateWithLifecycle()
    val c = cloudy
    return when (state) {
        Connection.State.CONNECTED -> StatusLine(Icons.Outlined.CheckCircle, stringResource(R.string.server_connected), c.success, true)
        Connection.State.OFFLINE -> StatusLine(Icons.Outlined.CloudOff, stringResource(R.string.server_offline), c.danger, false)
        Connection.State.UNKNOWN -> StatusLine(Icons.Outlined.Sync, stringResource(R.string.server_checking), MaterialTheme.colorScheme.onSurfaceVariant, false)
    }
}

/** The server as people know it: without "https://". */
fun serverName() = Services.session.server.substringAfter("://").trimEnd('/')

/** The uploads and downloads of this run of the app as one short line ("2 active", "1 failed", "None"). */
@Composable
fun rememberTransfersLine(): StatusLine {
    val all = Transfers.all
    val active = all.count { it.status == Transfer.Status.ACTIVE || it.status == Transfer.Status.WAITING }
    val paused = all.count { it.status == Transfer.Status.PAUSED }
    val failed = all.count { it.status == Transfer.Status.FAILED }
    val c = cloudy
    return when {
        active > 0 -> StatusLine(Icons.Outlined.Sync, pluralStringResource(R.plurals.n_active, active, active), MaterialTheme.colorScheme.primary, true)
        paused > 0 -> StatusLine(Icons.Outlined.PauseCircleOutline, pluralStringResource(R.plurals.n_paused, paused, paused), MaterialTheme.colorScheme.onSurfaceVariant, true)
        failed > 0 -> StatusLine(Icons.Outlined.ErrorOutline, pluralStringResource(R.plurals.n_failed_transfers, failed, failed), c.danger, false)
        else -> StatusLine(Icons.Outlined.CheckCircle, stringResource(R.string.transfers_none), MaterialTheme.colorScheme.onSurfaceVariant, true)
    }
}
