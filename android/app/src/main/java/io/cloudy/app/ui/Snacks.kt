package io.cloudy.app.ui

import android.content.Context
import android.widget.Toast
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Snackbar
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.cloudy.app.R
import io.cloudy.app.Services
import io.cloudy.app.data.FileNode
import kotlinx.coroutines.launch

/**
 * The app's short messages, as snackbars above the navigation bar (board 15) while the main screen is on view;
 * a system toast otherwise (the app in the background, or a message from a sheet, which covers the snackbar).
 */
object Snacks {
    val host = SnackbarHostState()
    /** How many main screens are started (see [MainScreen]): only then is there a snackbar to show. */
    var attached by mutableIntStateOf(0)

    /** Shows [message]; with [action], a button that runs [onAction] (a longer snackbar, so there is time to tap it). */
    fun show(context: Context, message: String, action: String? = null, onAction: (() -> Unit)? = null) {
        if (attached <= 0) { systemToast(context, message); return }
        Services.appScope.launch {
            // A newer message replaces the one on screen instead of waiting behind it.
            host.currentSnackbarData?.dismiss()
            val result = host.showSnackbar(message, action, withDismissAction = false, duration = if (action != null) SnackbarDuration.Long else SnackbarDuration.Short)
            if (result == SnackbarResult.ActionPerformed) onAction?.invoke()
        }
    }

    /** After "Remove from Recent": says the files are still in their folders (only Recent changed). */
    fun removedFromRecent(context: Context, n: Int) {
        if (n <= 0) return
        val app = context.applicationContext
        show(app, app.resources.getQuantityString(R.plurals.n_removed_from_recent, n, n))
    }

    /**
     * After files went to the trash: "3 items moved to Deleted files", with Undo when they were all the user's own
     * (others' files go to their owner's trash, which only the owner can restore from). Undo puts them back where they
     * were (`POST /api/trash/{id}/restore`), then [reload] reads the list again. [failed]: how many of a selection
     * could not be deleted (named in the message).
     */
    fun trashed(context: Context, nodes: List<FileNode>, failed: Int = 0, reload: () -> Unit) {
        if (nodes.isEmpty()) return
        val app = context.applicationContext
        val me = Services.session.user.value?.id
        val own = nodes.all { it.owner == me }
        val moved = when {
            !own -> app.resources.getQuantityString(R.plurals.n_moved_to_owners_trash, nodes.size, nodes.size)
            nodes.size == 1 -> app.getString(R.string.name_moved_to_trash, nodes[0].name)
            else -> app.resources.getQuantityString(R.plurals.n_moved_to_trash, nodes.size, nodes.size)
        }
        // Some could not be deleted: said in the same message, so Undo stays offered for the ones that moved.
        val message = if (failed > 0) "$moved · ${app.getString(R.string.n_failed, failed)}" else moved
        if (!own) { show(app, message); return }
        show(app, message, app.getString(R.string.undo)) {
            Services.appScope.launch {
                val failed = nodes.count { n -> runCatching { Services.api.restore(n.id) }.isFailure }
                if (failed > 0) show(app, app.getString(R.string.n_failed, failed))
                reload()
            }
        }
    }
}

/** A plain system toast (for messages from a sheet or dialog, which would cover a snackbar). */
fun systemToast(context: Context, msg: String) = Toast.makeText(context.applicationContext, msg, Toast.LENGTH_SHORT).show()

/** The snackbar of board 15: 8 dp corners; dark navy with a light blue action in light mode, the raised surface in dark mode. */
@Composable
fun CloudySnackbarHost(modifier: Modifier = Modifier) {
    val dark = isDarkTheme()
    val c = MaterialTheme.colorScheme
    SnackbarHost(Snacks.host, modifier) { data ->
        Snackbar(data, Modifier.padding(horizontal = 4.dp), shape = RoundedCornerShape(8.dp),
            containerColor = if (dark) c.surfaceContainerHigh else c.inverseSurface,
            contentColor = if (dark) c.onSurface else c.inverseOnSurface,
            actionColor = if (dark) c.primary else c.inversePrimary,
            actionContentColor = if (dark) c.primary else c.inversePrimary)
    }
}
