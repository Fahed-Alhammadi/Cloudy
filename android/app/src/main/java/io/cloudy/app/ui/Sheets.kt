package io.cloudy.app.ui

import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.cloudy.app.R
import io.cloudy.app.Services
import io.cloudy.app.data.FileNode
import io.cloudy.app.data.ListCache
import io.cloudy.app.data.shownName

// The parts of the bottom sheets (boards 08 and 09): a file's header, rows of actions, dividers between groups.

/** "PDF document", "Spreadsheet", "Folder"…: what a file is, in words (the sheet's header, Details). */
fun kindLabel(context: Context, node: FileNode): String = context.getString(when (typeOf(node)) {
    FileType.FOLDER -> R.string.kind_folder
    FileType.SHARED_FOLDER -> R.string.kind_shared_folder
    FileType.PDF -> R.string.kind_pdf
    FileType.DOCUMENT -> R.string.kind_document
    FileType.SPREADSHEET -> R.string.kind_spreadsheet
    FileType.PRESENTATION -> R.string.kind_presentation
    FileType.ARCHIVE -> R.string.kind_archive
    FileType.IMAGE -> R.string.kind_image
    FileType.VIDEO -> R.string.kind_video
    FileType.AUDIO -> R.string.kind_audio
    FileType.TEXT -> R.string.kind_text
    FileType.CODE -> R.string.kind_code
    FileType.OTHER -> R.string.kind_file
})

/** The file the sheet is about: its icon, name, and "PDF document · 2.4 MB · Today, 11:20". */
@Composable
fun SheetFileHeader(node: FileNode) {
    val context = LocalContext.current
    Row(Modifier.fillMaxWidth().padding(start = 24.dp, end = 24.dp, top = 4.dp, bottom = 16.dp), verticalAlignment = Alignment.CenterVertically) {
        FileLead(node, 40.dp)
        Column(Modifier.padding(start = 16.dp)) {
            Text(shownName(node.name), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
            val details = listOfNotNull(kindLabel(context, node), if (node.isDir) null else formatSize(node.size), formatWhenLong(context, node.mtime).ifEmpty { null })
            Text(details.joinToString(" · "), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
fun SheetDivider() = HorizontalDivider(Modifier.padding(vertical = 4.dp), color = MaterialTheme.colorScheme.outlineVariant)

/** One action: an outlined symbol and its name, 52 dp tall; [danger] in red (Delete). */
@Composable
fun SheetAction(label: String, icon: ImageVector, danger: Boolean = false, onClick: () -> Unit) {
    val color = if (danger) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface
    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).clickable(role = Role.Button, onClick = onClick).padding(horizontal = 24.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, tint = if (danger) color else MaterialTheme.colorScheme.onSurfaceVariant)
        Text(label, Modifier.padding(start = 20.dp), style = MaterialTheme.typography.bodyLarge, color = color)
    }
}

/** A row of the create sheet (board 08): the symbol on a light blue disc, the name, and a line about it. */
@Composable
fun CreateAction(label: String, detail: String?, icon: ImageVector, onClick: () -> Unit) =
    Row(Modifier.fillMaxWidth().heightIn(min = 64.dp).clickable(role = Role.Button, onClick = onClick).padding(horizontal = 24.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(40.dp).clip(CircleShape).background(glass.selected), contentAlignment = Alignment.Center) {
            Icon(icon, null, Modifier.size(22.dp), tint = MaterialTheme.colorScheme.primary)
        }
        Column(Modifier.padding(start = 16.dp)) {
            Text(label, style = MaterialTheme.typography.bodyLarge)
            detail?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
    }

/** Details of one file or folder: what it is, its size, when it changed, where it is and whose it is. */
@Composable
fun DetailsDialog(node: FileNode, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val me = Services.session.user.value
    val files = stringResource(R.string.tab_files)
    val location = node.path?.trim('/')?.substringBeforeLast('/', "")?.let { if (it.isEmpty()) files else "$files / $it" }
        ?: node.location?.let { if (it.isEmpty()) files else it }
        ?: node.parentId?.let { ListCache.node(it) }?.let { p -> if (p.parentId == null) files else p.name }
    val rows = listOfNotNull(
        R.string.details_kind to kindLabel(context, node),
        if (node.isDir && node.size <= 0) null else R.string.details_size to formatSize(node.size),
        formatDate(node.mtime).ifEmpty { null }?.let { R.string.details_modified to it },
        location?.let { R.string.details_location to shownName(it) },
        if (node.owner.isNotEmpty() && node.owner != me?.id) R.string.details_owner to shownName(node.ownerName ?: node.owner) else null,
        if (node.canEdit != null && node.owner != me?.id) R.string.details_access to context.getString(if (node.canEdit) R.string.can_edit else R.string.view_only) else null,
        if (node.shared) R.string.details_sharing to context.getString(R.string.details_shared_yes) else null,
    )
    AlertDialog(
        onDismissRequest = onDismiss,
        icon = { FileTile(node, 40.dp) },
        title = { Text(shownName(node.name), maxLines = 2, overflow = TextOverflow.Ellipsis) },
        text = {
            Column {
                rows.forEach { (label, value) ->
                    Column(Modifier.fillMaxWidth().padding(vertical = 6.dp)) {
                        Text(stringResource(label), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(value, style = MaterialTheme.typography.bodyLarge)
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.done)) } },
    )
}
