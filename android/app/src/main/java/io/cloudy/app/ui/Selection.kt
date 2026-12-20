package io.cloudy.app.ui

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.DriveFileMove
import androidx.compose.material.icons.automirrored.outlined.Send
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.HistoryToggleOff
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.SelectAll
import androidx.compose.material.icons.outlined.Star
import androidx.compose.material.icons.outlined.StarOutline
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.cloudy.app.R
import io.cloudy.app.data.FileNode

// Multi-select, the same on Android, iOS and the web: long-press a file → "Select", tap more files, then act on
// all of them from the bar at the top (it takes the screen's header's place while files are selected).

/** What the selection bar offers, as [NodeList] works it out (null actions: not possible for this selection). */
class SelectionActions(
    val count: Int,
    val onClose: () -> Unit,
    val onSelectAll: () -> Unit,
    val onSend: () -> Unit,
    val onFavorite: () -> Unit,
    val onUnfavorite: (() -> Unit)?,
    val onMove: (() -> Unit)?,
    val onDelete: (() -> Unit)?,
    /** Recent only: takes the files out of Recent and leaves them where they are. */
    val onRemoveRecent: (() -> Unit)? = null,
)

/**
 * Lets a screen show the selection in its own top bar (Files: the board's contextual app bar) instead of the bar at
 * the bottom of [NodeList]: the list fills in [actions] while files are selected, and the screen can ask it to
 * select everything ([selectAll]).
 */
class SelectionHost {
    var actions by mutableStateOf<SelectionActions?>(null)
    val selectAll = kotlinx.coroutines.flow.MutableSharedFlow<Unit>(extraBufferCapacity = 1)
}

/** The top bar while files are selected: close, the count, then Send, Move, Favorite, Delete and the rest in ⋮. */
@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
fun SelectionTopBar(a: SelectionActions) {
    val colors = MaterialTheme.colorScheme
    var menu by remember { mutableStateOf(false) }
    androidx.compose.material3.TopAppBar(
        // Shrinks to fit ("123 selected" next to five buttons on a narrow phone) instead of being cut off.
        title = { Text(stringResource(R.string.n_selected, a.count), maxLines = 1, overflow = TextOverflow.Ellipsis,
            autoSize = androidx.compose.foundation.text.TextAutoSize.StepBased(minFontSize = 14.sp, maxFontSize = MaterialTheme.typography.titleLarge.fontSize)) },
        navigationIcon = { IconButton(onClick = a.onClose) { Icon(Icons.Outlined.Close, stringResource(R.string.clear_selection)) } },
        actions = {
            IconButton(onClick = a.onSend) { Icon(Icons.Outlined.Share, stringResource(R.string.share_selected)) }
            a.onMove?.let { IconButton(onClick = it) { Icon(Icons.AutoMirrored.Outlined.DriveFileMove, stringResource(R.string.move_selected)) } }
            IconButton(onClick = a.onFavorite) { Icon(Icons.Outlined.StarOutline, stringResource(R.string.favorite_selected)) }
            a.onDelete?.let { IconButton(onClick = it) { Icon(Icons.Outlined.Delete, stringResource(R.string.delete_selected)) } }
            Box {
                IconButton(onClick = { menu = true }) { Icon(Icons.Outlined.MoreVert, stringResource(R.string.more)) }
                DropdownMenu(menu, { menu = false }) {
                    DropdownMenuItem({ Text(stringResource(R.string.select_all)) }, leadingIcon = { Icon(Icons.Outlined.SelectAll, null) },
                        onClick = { menu = false; a.onSelectAll() })
                    a.onUnfavorite?.let { un ->
                        DropdownMenuItem({ Text(stringResource(R.string.remove_favorite)) }, leadingIcon = { Icon(Icons.Outlined.Star, null) },
                            onClick = { menu = false; un() })
                    }
                    a.onRemoveRecent?.let { rm ->
                        DropdownMenuItem({ Text(stringResource(R.string.remove_from_recent)) }, leadingIcon = { Icon(Icons.Outlined.HistoryToggleOff, null) },
                            onClick = { menu = false; rm() })
                    }
                }
            }
        },
        colors = androidx.compose.material3.TopAppBarDefaults.topAppBarColors(
            containerColor = colors.secondaryContainer, titleContentColor = colors.primary,
            navigationIconContentColor = colors.primary, actionIconContentColor = colors.primary),
    )
}

/** Sends several files (not links) to another app in one go; one file uses the normal single send. */
suspend fun sendManyToApp(context: Context, nodes: List<FileNode>) {
    if (nodes.size == 1) return sendToApp(context, nodes[0])
    val uris = ArrayList<Uri>(nodes.map { localCopy(context, it) })
    // "image/*" when all are images, and so on; anything mixed is "*/*".
    val type = nodes.map { it.mime.substringBefore('/').ifEmpty { "*" } }.distinct().singleOrNull()?.let { "$it/*" } ?: "*/*"
    val clip = ClipData.newRawUri(nodes[0].name, uris[0]).apply { uris.drop(1).forEach { addItem(ClipData.Item(it)) } }
    val intent = Intent(Intent.ACTION_SEND_MULTIPLE).setType(type)
        .putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        .apply { clipData = clip } // grants read access to every file
    context.startActivity(Intent.createChooser(intent, context.getString(R.string.send_n, nodes.size)))
}
