package io.cloudy.app.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.outlined.ArrowDownward
import androidx.compose.material.icons.outlined.ArrowUpward
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.PhotoCamera
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.RemoveCircleOutline
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.SwapVert
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import io.cloudy.app.R
import io.cloudy.app.data.FileNode
import io.cloudy.app.data.Transfer
import io.cloudy.app.data.Transfer.Status
import io.cloudy.app.data.Transfers
import io.cloudy.app.data.shownName
import io.cloudy.app.ui.theme.CloudyTokens
import java.time.Instant
import kotlinx.coroutines.delay

/**
 * Transfers: the uploads and downloads of this run of the app (uploads from the folder screens and from other apps,
 * "Save to device", and files downloaded to open or send), with Camera backup when it is running. What each one
 * offers is what the code moving it can really do: files sent on their own can be paused (the server keeps what
 * arrived) and cancelled, downloads cancelled, failed uploads retried. Files sent together in one request can't be
 * stopped on their own.
 */
@Composable
fun TransfersScreen(nav: NavController) {
    var filter by rememberSaveable { mutableStateOf(0) } // 0 all, 1 uploads, 2 downloads
    val shown = Transfers.all.filter { filter == 0 || it.upload == (filter == 1) }
    val moving = shown.filter { !it.ended }
    val failed = shown.filter { it.status == Status.FAILED }
    val finished = shown.filter { it.status == Status.DONE || it.status == Status.CANCELLED }
    val backup = rememberBackupStatus()
    val showBackup = filter != 2 && backup.state == BackupState.RUNNING
    val backupTrouble = filter != 2 && backup.state in setOf(BackupState.FAILED, BackupState.NOT_UPLOADED, BackupState.NO_ACCESS)

    // Once a second while something moves, so a stalled transfer stops showing its old speed.
    var tick by remember { mutableIntStateOf(0) }
    val anyActive = moving.any { it.status == Status.ACTIVE }
    LaunchedEffect(anyActive) { while (anyActive) { delay(1000); tick++ } }
    GlassScaffold(topBar = {
        Column {
            BackTopBar(stringResource(R.string.transfers), nav) {
                var menu by remember { mutableStateOf(false) }
                val pausable = Transfers.all.filter { it.pause != null }
                val resumable = Transfers.all.filter { it.resume != null }
                Box {
                    IconButton(onClick = { menu = true }) { Icon(Icons.Outlined.MoreVert, stringResource(R.string.more)) }
                    GlassMenu(menu, { menu = false }) {
                        DropdownMenuItem({ Text(stringResource(R.string.pause_all)) }, leadingIcon = { Icon(Icons.Filled.Pause, null) },
                            enabled = pausable.isNotEmpty(), onClick = { menu = false; pausable.forEach { it.pause?.invoke() } })
                        DropdownMenuItem({ Text(stringResource(R.string.resume_all)) }, leadingIcon = { Icon(Icons.Filled.PlayArrow, null) },
                            enabled = resumable.isNotEmpty(), onClick = { menu = false; resumable.forEach { it.resume?.invoke() } })
                        DropdownMenuItem({ Text(stringResource(R.string.clear_completed)) }, leadingIcon = { Icon(Icons.Outlined.Check, null) },
                            enabled = Transfers.all.any { it.status == Status.DONE || it.status == Status.CANCELLED },
                            onClick = { menu = false; Transfers.clearCompleted() })
                    }
                }
            }
            Row(Modifier.clearSides().horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 4.dp), horizontalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(8.dp)) {
                listOf(R.string.filter_all, R.string.uploads, R.string.downloads).forEachIndexed { i, label ->
                    GlassChip(filter == i, stringResource(label), tick = true) { filter = i }
                }
            }
        }
    }) { pad ->
        if (moving.isEmpty() && failed.isEmpty() && finished.isEmpty() && !showBackup && !backupTrouble) {
            Box(Modifier.padding(pad)) {
                EmptyState(Icons.Outlined.SwapVert, stringResource(R.string.transfers_empty_text), title = stringResource(R.string.transfers_empty))
            }
            return@GlassScaffold
        }
        LazyColumn(Modifier.padding(pad).fillMaxSize().readableWidth(), contentPadding = PaddingValues(bottom = 24.dp + LocalEndSpace.current)) {
            if (moving.isNotEmpty() || showBackup) {
                item(key = "h-moving") { Section(stringResource(R.string.in_progress_n, moving.size + if (showBackup) 1 else 0)) }
                itemsIndexed(moving, key = { _, it -> it.id }) { i, it -> tick; TransferRow(it, Modifier.section(i == 0, i == moving.lastIndex && !showBackup)) }
                if (showBackup) item(key = "backup") { BackupRow(backup, Modifier.section(moving.isEmpty(), true)) { nav.navigate("backup") } }
            }
            if (failed.isNotEmpty() || backupTrouble) {
                item(key = "h-failed") { Section(stringResource(R.string.failed_n, failed.size + if (backupTrouble) 1 else 0)) }
                itemsIndexed(failed, key = { _, it -> it.id }) { i, it -> TransferRow(it, Modifier.section(i == 0, i == failed.lastIndex && !backupTrouble)) }
                if (backupTrouble) item(key = "backup") { BackupRow(backup, Modifier.section(failed.isEmpty(), true)) { nav.navigate("backup") } }
            }
            if (finished.isNotEmpty()) {
                item(key = "h-done") {
                    Section(stringResource(R.string.completed)) {
                        TextButton(onClick = { Transfers.clearCompleted() }) { Text(stringResource(R.string.clear)) }
                    }
                }
                itemsIndexed(finished, key = { _, it -> it.id }) { i, it -> TransferRow(it, Modifier.section(i == 0, i == finished.lastIndex)) }
            }
        }
    }
}

/** A row's part of its section's panel. */
@Composable
private fun Modifier.section(first: Boolean, last: Boolean) = padding(horizontal = 16.dp).panel(first, last)

@Composable
private fun Section(title: String, action: @Composable () -> Unit = {}) =
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(start = 22.dp, end = 10.dp, top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(title, Modifier.weight(1f).semantics { heading() }, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        action()
    }

/** "72 MB of 124 MB · 8.2 MB/s". */
@Composable
private fun amounts(t: Transfer): String = buildList {
    add(if (t.size >= 0) stringResource(R.string.size_of, formatSize(t.sent), formatSize(t.size)) else formatSize(t.sent))
    // The speed only while bytes are moving: a stalled connection shows none rather than the last one.
    if (t.rate > 0 && android.os.SystemClock.elapsedRealtime() - t.lastProgressAt < 3000) add(stringResource(R.string.per_second, formatSize(t.rate)))
}.joinToString(" · ")

private fun percent(t: Transfer) = if (t.size > 0) (t.sent * 100 / t.size).toInt().coerceIn(0, 100) else null

@Composable
private fun TransferRow(t: Transfer, modifier: Modifier) {
    val colors = MaterialTheme.colorScheme
    val c = cloudy
    val node = FileNode(id = -t.id, name = t.name, isDir = false, size = t.size.coerceAtLeast(0), mime = t.mime)
    var menu by remember { mutableStateOf(false) }
    // A tap opens the choices this one has (pause, resume, cancel, retry, remove); the button at the end is the main one.
    val choices = listOfNotNull(
        t.pause?.let { R.string.pause to it }, t.resume?.let { R.string.resume to it }, t.retry?.let { R.string.retry to it },
        t.cancel?.let { R.string.cancel to it },
        if (t.ended) R.string.remove_from_list to { Transfers.forget(t) } else null,
    )
    ListItem(
        modifier = modifier.clickable(enabled = choices.isNotEmpty(), role = Role.Button) { menu = true },
        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
        leadingContent = { FileTile(node, 40.dp) },
        headlineContent = { Text(shownName(t.name), maxLines = 1, overflow = TextOverflow.Ellipsis) },
        supportingContent = {
            Column {
                val pct = percent(t)
                val (icon, text, color) = when (t.status) {
                    Status.ACTIVE -> Triple(if (t.upload) Icons.Outlined.ArrowUpward else Icons.Outlined.ArrowDownward,
                        listOfNotNull(
                            if (t.upload) t.folder?.let { stringResource(R.string.uploading_to, shownName(it)) } ?: stringResource(R.string.uploading)
                            else stringResource(R.string.downloading),
                            pct?.let { "$it%" }).joinToString(" · "), colors.onSurfaceVariant)
                    Status.WAITING -> Triple(Icons.Outlined.Schedule, stringResource(R.string.waiting), colors.onSurfaceVariant)
                    Status.PAUSED -> Triple(Icons.Filled.Pause, listOfNotNull(stringResource(R.string.paused), pct?.let { "$it%" }).joinToString(" · "), colors.onSurfaceVariant)
                    Status.FAILED -> Triple(Icons.Outlined.ErrorOutline, t.error ?: stringResource(R.string.failed), c.danger)
                    Status.CANCELLED -> Triple(Icons.Outlined.RemoveCircleOutline, stringResource(R.string.cancelled), colors.onSurfaceVariant)
                    Status.DONE -> Triple(null, listOfNotNull(
                        if (t.upload) t.folder?.let { stringResource(R.string.uploaded_to, shownName(it)) } ?: stringResource(R.string.uploaded)
                        else stringResource(R.string.downloaded),
                        t.size.takeIf { it >= 0 }?.let { formatSize(it) },
                        formatWhen(Instant.ofEpochMilli(t.endedAt).toString())).joinToString(" · "), colors.onSurfaceVariant)
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (icon != null) Icon(icon, null, Modifier.padding(end = 4.dp).size(16.dp), tint = color)
                    Text(text, color = color, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                if (t.status == Status.ACTIVE || t.status == Status.PAUSED) {
                    val p = if (t.size > 0) (t.sent.toFloat() / t.size).coerceIn(0f, 1f) else null
                    val mod = Modifier.fillMaxWidth().padding(top = 8.dp).height(4.dp)
                    if (p != null || t.status == Status.PAUSED) LinearProgressIndicator(progress = { p ?: 0f }, modifier = mod)
                    else LinearProgressIndicator(mod)
                    Text(amounts(t), Modifier.padding(top = 6.dp), style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
                }
            }
        },
        trailingContent = {
            Box {
                when {
                    t.pause != null -> IconButton(onClick = { t.pause?.invoke() }) { Icon(Icons.Filled.Pause, stringResource(R.string.pause_name, shownName(t.name)), tint = colors.onSurfaceVariant) }
                    t.resume != null -> IconButton(onClick = { t.resume?.invoke() }) { Icon(Icons.Filled.PlayArrow, stringResource(R.string.resume_name, shownName(t.name)), tint = colors.primary) }
                    t.retry != null -> IconButton(onClick = { t.retry?.invoke() }) { Icon(Icons.Outlined.Refresh, stringResource(R.string.retry_name, shownName(t.name)), tint = colors.onSurfaceVariant) }
                    t.cancel != null -> IconButton(onClick = { t.cancel?.invoke() }) { Icon(Icons.Outlined.Close, stringResource(R.string.cancel_name, shownName(t.name)), tint = colors.onSurfaceVariant) }
                    t.status == Status.DONE -> Icon(Icons.Filled.CheckCircle, stringResource(R.string.done), tint = c.success, modifier = Modifier.padding(12.dp))
                    t.status == Status.FAILED -> IconButton(onClick = { Transfers.forget(t) }) { Icon(Icons.Outlined.Close, stringResource(R.string.remove_name, shownName(t.name)), tint = colors.onSurfaceVariant) }
                }
                GlassMenu(menu, { menu = false }) {
                    choices.forEach { (label, run) -> DropdownMenuItem({ Text(stringResource(label)) }, onClick = { menu = false; run() }) }
                }
            }
        },
    )
}

/** Camera backup while it runs or needs attention; it has its own screen with the details. */
@Composable
private fun BackupRow(status: BackupStatus, modifier: Modifier, onClick: () -> Unit) {
    val line = status.line()
    ListItem(
        modifier = modifier.clickable(role = Role.Button, onClick = onClick),
        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
        leadingContent = { ColorTile(Icons.Outlined.PhotoCamera, CloudyTokens.tileBackup, 36.dp) },
        headlineContent = { Text(stringResource(R.string.photo_backup)) },
        supportingContent = {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(line.icon, null, Modifier.padding(end = 4.dp).size(16.dp), tint = line.color)
                Text(line.text, color = line.color, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        },
    )
}

