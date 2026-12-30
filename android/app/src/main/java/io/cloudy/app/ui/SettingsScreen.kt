package io.cloudy.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.outlined.Logout
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Devices
import androidx.compose.material.icons.outlined.Password
import androidx.compose.material.icons.outlined.PersonRemove
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import io.cloudy.app.R
import io.cloudy.app.Services
import io.cloudy.app.data.shownName
import io.cloudy.app.ui.theme.CloudyTokens as T
import io.cloudy.app.work.BackupSettings
import io.cloudy.app.work.Jobs
import kotlinx.coroutines.launch

/** Storage used and the picture come only from `/api/me`: asked again when Settings or Account opens. */
@Composable
internal fun RefreshAccount() = LaunchedEffect(Unit) {
    runCatching { Services.api.me() }.onSuccess { me ->
        val known = Services.session.user.value ?: return@onSuccess // signed out meanwhile
        Services.session.updateUser(me.copy(rootId = me.rootId.takeIf { r -> r > 0 } ?: known.rootId))
    }
}

/**
 * More → the account card: everything about the account in one place, in More's style. The picture (tap to change
 * or remove it), the name, who is signed in where and the storage, then the password and the signed-in devices, then
 * Log out, and Delete account last with what it means under it (store rule: an account can be deleted in the app).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AccountScreen(nav: NavController) {
    val u by Services.session.user.collectAsStateWithLifecycle()
    var confirmLogout by rememberSaveable { mutableStateOf(false) }
    var deleteAccount by rememberSaveable { mutableStateOf(false) }
    RefreshAccount()

    GlassScaffold(topBar = { BackTopBar(stringResource(R.string.account), nav) }) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().verticalScroll(rememberScrollState()).readableWidth().padding(bottom = 24.dp + LocalEndSpace.current)) {
            val colors = MaterialTheme.colorScheme
            Column(Modifier.fillMaxWidth().padding(start = 24.dp, end = 24.dp, top = 8.dp, bottom = 16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                ProfilePicture(u, 96.dp)
                Text(shownName(u?.displayName?.ifBlank { null } ?: u?.id ?: ""), Modifier.padding(top = 14.dp).semantics { heading() },
                    style = MaterialTheme.typography.headlineSmall, maxLines = 2, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center)
                u?.email?.takeIf { it.isNotBlank() }?.let {
                    Text(it, style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            // The details: a label and its value per row, like Server connection.
            PanelGroup {
                @Composable
                fun Detail(label: Int, value: String) = Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(horizontal = 16.dp, vertical = 10.dp)
                    .semantics(mergeDescendants = true) { }, verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(label), Modifier.weight(0.4f), style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant)
                    Text(value, Modifier.weight(0.6f), style = MaterialTheme.typography.bodyLarge, textAlign = TextAlign.End, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
                Detail(R.string.username, shownName(u?.id ?: ""))
                HorizontalDivider()
                Detail(R.string.server, serverName())
                HorizontalDivider()
                Column(Modifier.padding(horizontal = 16.dp, vertical = 14.dp).semantics(mergeDescendants = true) { }) {
                    Text(stringResource(R.string.storage), Modifier.padding(bottom = 8.dp), style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant)
                    StorageMeter(u)
                }
            }
            PanelGroup {
                AccountRow(Icons.Outlined.Password, T.tileOther, stringResource(R.string.change_password)) { nav.navigate("password") }
                HorizontalDivider()
                AccountRow(Icons.Outlined.Devices, T.tileOther, stringResource(R.string.devices)) { nav.navigate("devices") }
            }
            PanelGroup {
                AccountRow(Icons.AutoMirrored.Outlined.Logout, T.tileDanger, stringResource(R.string.log_out), danger = true) { confirmLogout = true }
                HorizontalDivider()
                AccountRow(Icons.Outlined.PersonRemove, T.tileDanger, stringResource(R.string.delete_account), danger = true) { deleteAccount = true }
            }
            Text(stringResource(R.string.delete_account_note), Modifier.padding(horizontal = 32.dp),
                style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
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

/** An Account row like More's: a coloured tile, the title, an arrow; red for Log out and Delete account. */
@Composable
private fun AccountRow(icon: ImageVector, tile: Color, title: String, danger: Boolean = false, onClick: () -> Unit) =
    ListItem(
        modifier = Modifier.clickable(role = Role.Button, onClick = onClick),
        colors = settingsRowColors(),
        leadingContent = { ColorTile(icon, tile) },
        headlineContent = { Text(title, color = if (danger) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface) },
        trailingContent = if (danger) null else ({ Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, null, tint = MaterialTheme.colorScheme.onSurfaceVariant) }),
    )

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
                        error = if (e is io.cloudy.app.data.ApiException && e.said && e.status == 404) unsupported else e.message ?: e.toString()
                    } finally {
                        busy = false
                    }
                }
            }) { Text(stringResource(R.string.delete_account), color = MaterialTheme.colorScheme.error) }
        },
        dismissButton = { TextButton(enabled = !busy, onClick = onDismiss) { Text(stringResource(R.string.cancel)) } },
    )
}
