package io.cloudy.app.ui

import androidx.compose.material.icons.outlined.SwapVert
import io.cloudy.app.data.Transfers
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.DarkMode
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.Dns
import androidx.compose.material.icons.outlined.DownloadForOffline
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.PhotoCamera
import androidx.compose.material.icons.outlined.DataUsage
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import io.cloudy.app.R
import io.cloudy.app.Services
import io.cloudy.app.data.AppLock
import io.cloudy.app.data.Connection
import io.cloudy.app.data.shownName
import io.cloudy.app.ui.theme.CloudyTokens as T
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.text.DateFormat
import java.util.Date

/**
 * The More tab: the account as a card (opens Account), then everything that isn't a list of files, as rows with a
 * coloured tile, a line or a value on the right. Only things the app has today (no Transfers row yet).
 */
/** The last count of Deleted files for More, with when and for which account it was read. */
private object TrashCount {
    private var count: Int? = null
    private var account: String? = null
    private var at = 0L
    fun known(): Int? = count.takeIf { account == Services.session.accountId }
    fun fresh() = known() != null && android.os.SystemClock.elapsedRealtime() - at < 15_000
    fun keep(n: Int) { count = n; account = Services.session.accountId; at = android.os.SystemClock.elapsedRealtime() }
}

@Composable
fun MoreScreen(nav: NavController) {
    val context = LocalContext.current
    val u by Services.session.user.collectAsStateWithLifecycle()
    var lockOn by remember { mutableStateOf(AppLock.isEnabled(context)) }
    val appearance by Appearance.mode.collectAsStateWithLifecycle()
    RefreshAccount()
    // Counted in the background; shown when known. The server has no count of its own, so the whole list is read:
    // only while More is on view, not on a quick pass through it, and at most every 15 seconds.
    val trashCount by produceState(TrashCount.known()) {
        if (TrashCount.fresh()) return@produceState
        delay(500)
        runCatching { Services.api.trash().size }.getOrNull()?.let { value = it; TrashCount.keep(it) }
    }
    val offlineBytes by produceState<Long?>(null) { value = withContext(Dispatchers.IO) { Services.offline.usedBytes() } }
    val offlineFiles by produceState<Int?>(null) { Services.offline.ready(); value = Services.offline.pinned.size }

    GlassScaffold(topBar = { TabHeader(stringResource(R.string.tab_more)) }) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().verticalScroll(rememberScrollState()).readableWidth().padding(bottom = 16.dp + LocalEndSpace.current)) {
            // The account card.
            val colors = MaterialTheme.colorScheme
            PanelGroup(Modifier.clickable { nav.navigate("account") }) {
                Row(Modifier.padding(start = 16.dp, top = 16.dp, end = 12.dp, bottom = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                    Avatar(u?.displayName?.ifBlank { null } ?: u?.id ?: "", 48.dp, u?.id, u?.avatar)
                    Column(Modifier.padding(start = 16.dp).weight(1f)) {
                        Text(shownName(u?.displayName?.ifBlank { null } ?: u?.id ?: ""), style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text("${shownName(u?.id ?: "")} · ${serverName()}", style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant,
                            maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, null, tint = colors.onSurfaceVariant)
                }
            }

            PanelGroup {
            val backup = rememberBackupStatus().line()
            MoreRow(Icons.Outlined.PhotoCamera, T.tileBackup, stringResource(R.string.photo_backup), status = backup) { nav.navigate("backup") }
            HorizontalDivider()
            val active = Transfers.all.count { it.status == io.cloudy.app.data.Transfer.Status.ACTIVE || it.status == io.cloudy.app.data.Transfer.Status.WAITING }
            MoreRow(Icons.Outlined.SwapVert, T.tileTransfers, stringResource(R.string.transfers),
                value = if (active > 0) pluralStringResource(R.plurals.n_active, active, active) else null) { nav.navigate("transfers") }
            HorizontalDivider()
            MoreRow(Icons.Outlined.DownloadForOffline, T.tileOffline, stringResource(R.string.available_offline),
                value = offlineFiles?.let { pluralStringResource(R.plurals.n_files, it, it) }) { nav.navigate("offline") }
            HorizontalDivider()
            MoreRow(Icons.Outlined.DeleteOutline, T.tileOther, stringResource(R.string.deleted_files), value = trashCount?.toString()) { nav.navigate("trash") }
            }

            // Storage: what the account uses, with a bar when it has a quota.
            val used = u?.used ?: 0
            val quota = u?.quotaBytes
            PanelGroup { ListItem(
                colors = settingsRowColors(),
                modifier = Modifier.semantics(mergeDescendants = true) {},
                leadingContent = { ColorTile(Icons.Outlined.DataUsage, T.tileOther) },
                headlineContent = { Text(stringResource(R.string.storage)) },
                supportingContent = {
                    Column {
                        Text(if (quota != null && quota > 0) stringResource(R.string.storage_used_of, formatSize(used), formatSize(quota))
                            else stringResource(R.string.storage_used, formatSize(used)))
                        if (quota != null && quota > 0) LinearProgressIndicator(progress = { (used.toFloat() / quota).coerceIn(0f, 1f) },
                            modifier = Modifier.fillMaxWidth().padding(top = 8.dp).height(4.dp), drawStopIndicator = {}, gapSize = 0.dp)
                    }
                },
            ) }

            PanelGroup {
            val lockAvailable = remember { AppLock.isAvailable(context) }
            val confirmTitle = stringResource(R.string.app_lock_turn_on)
            ListItem(
                modifier = Modifier.toggleRow(lockOn, enabled = lockAvailable || lockOn) { on ->
                    if (!on) { AppLock.setEnabled(context, false); lockOn = false }
                    // Turning it on asks once, so nobody locks themselves out by accident.
                    else context.findActivity()?.let { AppLock.confirm(it, confirmTitle) { AppLock.setEnabled(context, true); lockOn = true } }
                },
                colors = settingsRowColors(),
                leadingContent = { ColorTile(Icons.Outlined.Lock, T.tileLock) },
                headlineContent = { Text(stringResource(R.string.app_lock)) },
                supportingContent = (if (lockAvailable || lockOn) null else stringResource(R.string.app_lock_unavailable))?.let { { Text(it) } },
                trailingContent = { Switch(lockOn, onCheckedChange = null, enabled = lockAvailable || lockOn, colors = cloudySwitchColors()) },
            )
            HorizontalDivider()
            MoreRow(Icons.Outlined.DarkMode, T.tileAppearance, stringResource(R.string.appearance), value = stringResource(themeName(appearance))) { nav.navigate("appearance") }
            HorizontalDivider()
            val server = rememberServerLine()
            MoreRow(Icons.Outlined.Dns, T.tileServer, stringResource(R.string.server_connection), status = server, after = serverName()) { nav.navigate("server") }
            }
            PanelGroup { ListItem(
                modifier = Modifier.clickable(role = Role.Button) { nav.navigate("about") },
                colors = settingsRowColors(),
                leadingContent = { Image(painterResource(R.drawable.ic_cloudy_tile), null, Modifier.size(32.dp)) },
                headlineContent = { Text(stringResource(R.string.about)) },
                supportingContent = { Text(stringResource(R.string.about_summary)) },
            ) }
            offlineBytes?.takeIf { it > 0 }?.let {
                Text(stringResource(R.string.offline_storage, formatSize(it)), Modifier.fillMaxWidth().padding(16.dp),
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = androidx.compose.ui.text.style.TextAlign.Center)
            }
        }
    }
}

private fun themeName(mode: String) = when (mode) {
    Appearance.LIGHT -> R.string.theme_light
    Appearance.DARK -> R.string.theme_dark
    else -> R.string.theme_system
}

/** A More row: tile, title, then a status line under it ([status], [after]) or a [value] on the right. */
@Composable
private fun MoreRow(icon: ImageVector, tile: Color, title: String, status: StatusLine? = null, after: String? = null, value: String? = null,
                    onClick: () -> Unit) {
    ListItem(
        modifier = Modifier.clickable(role = Role.Button, onClick = onClick),
        colors = settingsRowColors(),
        leadingContent = { ColorTile(icon, tile) },
        headlineContent = { Text(title) },
        supportingContent = status?.let { s ->
            {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(s.icon, null, tint = s.color, modifier = Modifier.size(16.dp))
                    Text(s.text, Modifier.padding(start = 4.dp), color = s.color, maxLines = 1)
                    if (after != null) Text(" · $after", maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        },
        trailingContent = value?.let { { Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) } },
    )
}

/** More → Appearance (board 13): Light, Dark or System default, kept on this phone. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AppearanceScreen(nav: NavController) {
    val mode by Appearance.mode.collectAsStateWithLifecycle()
    val colors = MaterialTheme.colorScheme
    GlassScaffold(topBar = { BackTopBar(stringResource(R.string.appearance), nav) }) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().verticalScroll(rememberScrollState()).readableWidth().padding(bottom = 16.dp + LocalEndSpace.current)) {
            // Two small phones, light and dark: what the choice means, at a glance (decoration only).
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).panel()
                .padding(vertical = 16.dp).clearAndSetSemantics { }, horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterHorizontally)) {
                MiniPhone(dark = false)
                MiniPhone(dark = true)
            }
            Text(stringResource(R.string.theme), Modifier.padding(start = 22.dp, top = 12.dp, bottom = 2.dp).semantics { heading() },
                color = colors.primary, style = MaterialTheme.typography.titleSmall)
            PanelGroup(Modifier.selectableGroup()) {
                listOf(Appearance.LIGHT to R.string.theme_light, Appearance.DARK to R.string.theme_dark, Appearance.SYSTEM to R.string.theme_system)
                    .forEachIndexed { i, (value, label) ->
                        if (i > 0) HorizontalDivider()
                        ListItem(
                            modifier = Modifier.selectable(selected = mode == value, role = Role.RadioButton) { Appearance.set(value) },
                            colors = settingsRowColors(),
                            leadingContent = { RadioButton(selected = mode == value, onClick = null) },
                            headlineContent = { Text(stringResource(label)) },
                            supportingContent = if (value == Appearance.SYSTEM) ({ Text(stringResource(R.string.theme_system_summary)) }) else null,
                        )
                    }
            }
            Row(Modifier.padding(horizontal = 22.dp, vertical = 12.dp), verticalAlignment = Alignment.Top) {
                Icon(Icons.Outlined.Info, null, tint = colors.onSurfaceVariant, modifier = Modifier.size(20.dp))
                Text(stringResource(R.string.appearance_note), Modifier.padding(start = 12.dp), style = MaterialTheme.typography.bodySmall,
                    color = colors.onSurfaceVariant)
            }
        }
    }
}

@Composable
private fun MiniPhone(dark: Boolean) {
    val ground = remember(dark) { GroundDrawable(dark) }
    val bar = if (dark) T.popDark else T.popLight
    val text = if (dark) T.textDark else T.textLight
    val line = if (dark) T.controlBorderDark.copy(alpha = 0.5f) else T.controlBorderLight.copy(alpha = 0.4f)
    val blue = Color(0xFF3B82F6)
    Column(Modifier.width(108.dp).height(184.dp).clip(RoundedCornerShape(20.dp)).border(4.dp, Color(0xFF1E293B), RoundedCornerShape(20.dp))
        .drawBehind {
            ground.setBounds(0, 0, size.width.toInt(), size.height.toInt())
            drawIntoCanvas { ground.draw(it.nativeCanvas) }
        }.padding(4.dp)) {
        Column(Modifier.weight(1f).padding(10.dp)) {
            Box(Modifier.width(40.dp).height(7.dp).clip(CircleShape).background(text))
            Column(Modifier.padding(top = 10.dp).fillMaxWidth().clip(RoundedCornerShape(8.dp)).background(if (dark) T.panelDark else T.panelLight).padding(horizontal = 6.dp, vertical = 7.dp),
                verticalArrangement = Arrangement.spacedBy(9.dp)) {
            repeat(4) { i ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(15.dp).clip(RoundedCornerShape(3.dp)).background(blue))
                    Box(Modifier.padding(start = 6.dp).width(if (i % 2 == 0) 46.dp else 34.dp).height(5.dp).clip(CircleShape).background(line))
                }
            }
            }
        }
        Row(Modifier.fillMaxWidth().height(24.dp).background(bar).padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween) {
            Box(Modifier.size(9.dp).clip(RoundedCornerShape(2.dp)).background(line))
            Box(Modifier.width(22.dp).height(11.dp).clip(CircleShape).background(if (dark) Color(0xFF1E3A8A) else Color(0xFFDBEAFE)))
            Box(Modifier.size(9.dp).clip(RoundedCornerShape(2.dp)).background(line))
            Box(Modifier.size(9.dp).clip(RoundedCornerShape(2.dp)).background(line))
        }
    }
}

/**
 * More → Server connection: whether the server answers, where it is, who is signed in, its version and when it last
 * answered, with Check again. No disconnect here: to use another server people log out in Account.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ServerScreen(nav: NavController) {
    val scope = rememberCoroutineScope()
    val u by Services.session.user.collectAsStateWithLifecycle()
    val state by Connection.state.collectAsStateWithLifecycle()
    val version by Connection.version.collectAsStateWithLifecycle()
    val lastContact by Connection.lastContact.collectAsStateWithLifecycle()
    var checking by remember { mutableStateOf(false) }
    val line = rememberServerLine()
    val colors = MaterialTheme.colorScheme

    suspend fun check() {
        checking = true
        runCatching { Services.api.me() }
        runCatching { Services.api.status() }.onSuccess { Connection.version.value = it.version }
        checking = false
    }
    LaunchedEffect(Unit) { check() }

    GlassScaffold(topBar = { BackTopBar(stringResource(R.string.server_connection), nav) }) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().verticalScroll(rememberScrollState()).readableWidth().padding(16.dp).padding(bottom = LocalEndSpace.current),
            horizontalAlignment = Alignment.CenterHorizontally) {
            Box(Modifier.padding(top = 8.dp).size(80.dp)) {
                ColorTile(Icons.Outlined.Dns, T.tileServer, 72.dp)
                Box(Modifier.align(Alignment.BottomEnd).size(28.dp).clip(CircleShape).background(colors.surface).padding(3.dp)
                    .clip(CircleShape).background(line.color), contentAlignment = Alignment.Center) {
                    Icon(line.icon, null, tint = if (isDarkTheme()) T.backgroundDark else Color.White, modifier = Modifier.size(16.dp))
                }
            }
            Text(line.text, Modifier.padding(top = 16.dp).semantics { heading() }, style = MaterialTheme.typography.headlineSmall)
            Text(stringResource(when (state) {
                Connection.State.OFFLINE -> R.string.server_offline_text
                Connection.State.CONNECTED -> R.string.server_online_text
                Connection.State.UNKNOWN -> R.string.server_checking
            }), Modifier.padding(top = 4.dp, bottom = 16.dp), style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant,
                textAlign = androidx.compose.ui.text.style.TextAlign.Center)

            Column(Modifier.fillMaxWidth().panel()) {
                InfoRow(stringResource(R.string.server_address), Services.session.server.trimEnd('/'))
                HorizontalDivider()
                InfoRow(stringResource(R.string.server_status), line.text, line.color)
                HorizontalDivider()
                InfoRow(stringResource(R.string.account), u?.id ?: "")
                HorizontalDivider()
                InfoRow(stringResource(R.string.server_version), version ?: "—")
                HorizontalDivider()
                InfoRow(stringResource(R.string.server_last_contact),
                    if (lastContact == 0L) stringResource(R.string.server_never)
                    else DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(lastContact)))
            }
            FilledTonalButton(onClick = { scope.launch { check() } }, enabled = !checking, modifier = Modifier.padding(top = 24.dp).fillMaxWidth()) {
                if (checking) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                else Text(stringResource(R.string.check_again))
            }
            Text(stringResource(R.string.server_other_note), Modifier.padding(top = 16.dp), style = MaterialTheme.typography.bodySmall,
                color = colors.onSurfaceVariant)
            Spacer(Modifier.height(8.dp))
        }
    }
}

@Composable
private fun InfoRow(label: String, value: String, valueColor: Color? = null) =
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp).semantics(mergeDescendants = true) {},
        verticalAlignment = Alignment.CenterVertically) {
        Text(label, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(value, Modifier.padding(start = 16.dp), style = MaterialTheme.typography.bodyMedium, color = valueColor ?: MaterialTheme.colorScheme.onSurface,
            maxLines = 2, overflow = TextOverflow.Ellipsis, textAlign = androidx.compose.ui.text.style.TextAlign.End)
    }
