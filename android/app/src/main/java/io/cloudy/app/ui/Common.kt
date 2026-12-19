package io.cloudy.app.ui

import android.content.Context
import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.Article
import androidx.compose.material.icons.automirrored.outlined.InsertDriveFile
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.outlined.AudioFile
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.FolderZip
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.PictureAsPdf
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Slideshow
import androidx.compose.material.icons.outlined.TableChart
import androidx.compose.material.icons.outlined.VideoFile
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import coil3.compose.AsyncImage
import io.cloudy.app.R
import io.cloudy.app.Services
import io.cloudy.app.data.FileNode
import io.cloudy.app.data.User
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

// The colours, the theme and the Appearance setting are in Theme.kt.

fun formatSize(bytes: Long): String {
    val units = listOf("B", "KB", "MB", "GB", "TB")
    var n = bytes.toDouble()
    var i = 0
    while (n >= 1024 && i < units.size - 1) { n /= 1024; i++ }
    // Latin digits, isolated, so "9.0 MB" keeps its order inside right-to-left (Arabic) text.
    val text = if (i == 0) "$bytes B" else String.format(java.util.Locale.ROOT, if (n < 10) "%.1f %s" else "%.0f %s", n, units[i])
    return "\u2068$text\u2069"
}

private val dateFmt = DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT)
fun formatDate(iso: String): String =
    runCatching { dateFmt.format(Instant.parse(iso).atZone(ZoneId.systemDefault())) }.getOrDefault("")

private val timeFmt = DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT)
private val dayFmt = DateTimeFormatter.ofPattern("d MMM")
private val dayYearFmt = DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)

/** Short date for lists, like the iPhone app: time today, "12 Oct" this year, the full date before. */
fun formatWhen(iso: String): String = runCatching {
    val t = Instant.parse(iso).atZone(ZoneId.systemDefault())
    val today = java.time.LocalDate.now()
    when {
        t.toLocalDate() == today -> timeFmt.format(t)
        t.year == today.year -> dayFmt.format(t)
        else -> dayYearFmt.format(t)
    }
}.getOrDefault("")

/** The file's type, for its icon (Cloudy-redesign/icons/files: one set on every platform, blue folders in both modes). */
enum class FileType(@androidx.annotation.DrawableRes val icon: Int) {
    FOLDER(R.drawable.ic_file_folder), SHARED_FOLDER(R.drawable.ic_file_folder_shared), PDF(R.drawable.ic_file_pdf),
    DOCUMENT(R.drawable.ic_file_document), SPREADSHEET(R.drawable.ic_file_spreadsheet), PRESENTATION(R.drawable.ic_file_presentation),
    ARCHIVE(R.drawable.ic_file_archive), IMAGE(R.drawable.ic_file_image), VIDEO(R.drawable.ic_file_video), AUDIO(R.drawable.ic_file_audio),
    TEXT(R.drawable.ic_file_text), CODE(R.drawable.ic_file_code), OTHER(R.drawable.ic_file_other),
}

private val ARCHIVE_MIME = Regex("zip|tar|gzip|7z|rar|compressed")
private val ARCHIVE_EXT = setOf("zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar")
private val CODE_EXT = setOf("json", "xml", "yml", "yaml", "js", "mjs", "ts", "tsx", "jsx", "kt", "kts", "java", "swift", "py", "rb", "go", "rs",
    "c", "h", "cpp", "hpp", "cs", "php", "sh", "html", "htm", "css", "scss", "sql", "toml", "gradle")

/** A folder is drawn with people on it when it is shared: by its owner ([FileNode.shared]) or with this account. */
fun typeOf(node: FileNode): FileType {
    val m = node.mime
    val ext = node.name.substringAfterLast('.', "").lowercase()
    return when {
        node.isDir -> if (node.shared || node.shareId != null || (node.ownerName != null && node.owner != Services.session.user.value?.id)) FileType.SHARED_FOLDER else FileType.FOLDER
        m.startsWith("image/") -> FileType.IMAGE
        m.startsWith("video/") -> FileType.VIDEO
        m.startsWith("audio/") -> FileType.AUDIO
        m == "application/pdf" || ext == "pdf" -> FileType.PDF
        ARCHIVE_MIME.containsMatchIn(m) || ext in ARCHIVE_EXT -> FileType.ARCHIVE
        ext in setOf("xls", "xlsx", "ods", "csv", "numbers") -> FileType.SPREADSHEET
        ext in setOf("ppt", "pptx", "odp", "key") -> FileType.PRESENTATION
        ext in setOf("doc", "docx", "odt", "rtf", "pages") -> FileType.DOCUMENT
        ext in CODE_EXT -> FileType.CODE
        m.startsWith("text/") || m.contains("json") || m.contains("xml") -> FileType.TEXT
        else -> FileType.OTHER
    }
}

/** The file's type icon at [modifier]'s size (its own colours; nothing to tint). */
@Composable
fun FileIcon(node: FileNode, modifier: Modifier = Modifier.size(32.dp)) =
    androidx.compose.foundation.Image(androidx.compose.ui.res.painterResource(typeOf(node).icon), contentDescription = null, modifier = modifier)

/** The file's type icon in a [size] square (list rows, sheets). */
@Composable
fun FileTile(node: FileNode, size: Dp = 40.dp) = FileIcon(node, Modifier.size(size))

/**
 * Icon tints for the few coloured marks outside the file icons (the text editor's saved dot). Hues from the tokens.
 */
object SettingColor {
    val Green = io.cloudy.app.ui.theme.CloudyTokens.successFillLight
    val Orange = io.cloudy.app.ui.theme.CloudyTokens.warningFillLight
    val Indigo = androidx.compose.ui.graphics.Color(0xFF4F46E5)
}

/** Marks tuned for light backgrounds are lifted a little in dark mode so they keep their contrast. */
@Composable
fun Color.forTheme(): Color = if (isDarkTheme()) androidx.compose.ui.graphics.lerp(this, Color.White, 0.25f) else this

private val AVATAR_COLORS = listOf(0xFF0B6BCB, 0xFF0E9AA7, 0xFF1F9D55, 0xFFE8772E, 0xFFE0457B, 0xFF8B5CF6, 0xFFD93A3A, 0xFF3B66D9).map { Color(it) }

/** A stable color per name, so a person keeps their avatar color everywhere. */
fun avatarColor(name: String): Color = AVATAR_COLORS[Math.floorMod(name.hashCode(), AVATAR_COLORS.size)]

/**
 * A person as a circle: their profile picture when [userId] and [version] (the picture's version from the server) are
 * known, else white initials on the name's colour (the same colour as on the web and the iPhone). The initials stay
 * underneath, so a picture that can't load shows them.
 */
@Composable
fun Avatar(name: String, size: Dp = 40.dp, userId: String? = null, version: String? = null) {
    val initials = name.split(' ').filter { it.isNotBlank() }.take(2).joinToString("") { it.take(1) }.uppercase().ifEmpty { "?" }
    val color = avatarColor(name)
    // The circle has a fixed size, so the initials ignore the font scale (they would no longer fit), and so does their
    // line: at a large font scale the surrounding style's taller line pushed them out of the middle of a small circle.
    val fontSize = with(LocalDensity.current) { (size * 0.38f).toSp() }
    Box(Modifier.size(size).clip(CircleShape).background(color), contentAlignment = Alignment.Center) {
        Text(initials, color = Color.White, fontWeight = FontWeight.Medium, fontSize = fontSize, lineHeight = fontSize * 1.2f, maxLines = 1)
        if (userId != null && version != null) {
            AsyncImage(Services.api.avatarUrl(userId, version), null, Modifier.matchParentSize(), contentScale = ContentScale.Crop)
        }
    }
}

/** Pill-shaped search field (Material 3 search bar look) for lists that filter as you type. */
@Composable
fun SearchField(value: String, onChange: (String) -> Unit, placeholder: String, modifier: Modifier = Modifier) {
    val colors = MaterialTheme.colorScheme
    BasicTextField(value, onChange, singleLine = true, textStyle = MaterialTheme.typography.bodyLarge.copy(color = colors.onSurface),
        cursorBrush = SolidColor(colors.primary), keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        modifier = modifier.fillMaxWidth().height(52.dp).clip(CircleShape).background(colors.surfaceContainerHigh),
        decorationBox = { inner ->
            Row(Modifier.padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Outlined.Search, null, tint = colors.onSurfaceVariant)
                Box(Modifier.weight(1f).padding(start = 12.dp)) {
                    if (value.isEmpty()) Text(placeholder, color = colors.onSurfaceVariant, style = MaterialTheme.typography.bodyLarge)
                    inner()
                }
                if (value.isNotEmpty()) IconButton(onClick = { onChange("") }) { Icon(Icons.Outlined.Close, stringResource(R.string.cancel)) }
                else Box(Modifier.width(12.dp))
            }
        })
}

/** A short message: a snackbar while the app is on screen, else a system toast (see [Snacks]). */
fun toast(context: Context, msg: String) = Snacks.show(context, msg)

/**
 * The message for something the person did to a file or folder (open, send, share, rename…). When the Cloudy server
 * says the item is not there (deleted, or no longer shared with them), the list it was picked from was out of date:
 * every screen reloads its list ([Live.resync]), so the old row goes away. Not for loading a list itself: a list that
 * reloads on its own 404 would ask again for ever.
 */
fun actionError(context: Context, e: Throwable): String {
    // The server's 404 for a file or folder ("Not found"); its other 404s are about something else (a person, a share).
    if (e is io.cloudy.app.data.ApiException && e.said && e.status == 404 && e.message == "Not found") {
        io.cloudy.app.data.Live.resync()
        return context.getString(R.string.item_gone)
    }
    return e.message ?: context.getString(R.string.failed)
}

fun shareText(context: Context, text: String) {
    val send = Intent(Intent.ACTION_SEND).apply { type = "text/plain"; putExtra(Intent.EXTRA_TEXT, text) }
    context.startActivity(Intent.createChooser(send, null))
}

@Composable
fun Loading() = Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }

/**
 * An empty or failed list (board 15b): the symbol on a soft blue disc, a [title], one line on what to do, and
 * the next step as a button: [action] (e.g. Upload files), or "Try again" with [onRetry] (load errors).
 * Scrolls, so it also fits a short landscape window and keeps pull-to-refresh working around it.
 */
@Composable
fun EmptyState(icon: ImageVector, text: String, title: String? = null, onRetry: (() -> Unit)? = null,
               action: String? = null, actionIcon: ImageVector? = null, onAction: (() -> Unit)? = null) =
    Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(32.dp), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Box(Modifier.size(96.dp).clip(CircleShape).background(MaterialTheme.colorScheme.primaryContainer), contentAlignment = Alignment.Center) {
                Icon(icon, null, modifier = Modifier.size(44.dp), tint = MaterialTheme.colorScheme.primary)
            }
            if (title != null) Text(title, color = MaterialTheme.colorScheme.onSurface, textAlign = TextAlign.Center, style = MaterialTheme.typography.headlineSmall,
                modifier = Modifier.padding(top = 24.dp).widthIn(max = 360.dp).semantics { heading() })
            Text(text, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center, style = MaterialTheme.typography.bodyLarge,
                modifier = Modifier.padding(top = if (title != null) 8.dp else 20.dp).widthIn(max = 360.dp))
            val button = action?.let { it to onAction } ?: onRetry?.let { stringResource(R.string.try_again) to it }
            button?.let { (label, run) ->
                androidx.compose.material3.FilledTonalButton(onClick = { run?.invoke() }, modifier = Modifier.padding(top = 20.dp).heightIn(min = 48.dp)) {
                    (actionIcon ?: if (action == null) Icons.Outlined.Refresh else null)?.let { Icon(it, null, Modifier.size(20.dp)) ; Spacer(Modifier.width(8.dp)) }
                    Text(label)
                }
            }
        }
    }

/**
 * A line above a list when the server can't be reached: what is shown instead (the copy saved on this phone, the
 * last list loaded), with Try again when [onRetry] is set. Announced by TalkBack when it appears.
 */
@Composable
fun OfflineBanner(text: String, onRetry: (() -> Unit)? = null, action: Pair<String, () -> Unit>? = null) {
    val box = Modifier.padding(horizontal = 16.dp, vertical = 4.dp).fillMaxWidth().clip(RoundedCornerShape(12.dp))
        .background(MaterialTheme.colorScheme.surfaceContainerHigh).heightIn(min = 48.dp)
        .semantics { liveRegion = androidx.compose.ui.semantics.LiveRegionMode.Polite }
    if (action == null) Row(box.padding(start = 14.dp, end = 4.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Outlined.CloudOff, null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(20.dp))
        Text(text, Modifier.padding(start = 12.dp, end = 8.dp).weight(1f), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface)
        onRetry?.let { TextButton(onClick = it) { Text(stringResource(R.string.try_again)) } }
    }
    // With an action (Home: open the files kept offline) the buttons go under the text, so both fit on a phone.
    else Column(box.padding(start = 14.dp, end = 4.dp, top = 10.dp, bottom = 2.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Outlined.CloudOff, null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(20.dp))
            Text(text, Modifier.padding(start = 12.dp, end = 10.dp).weight(1f), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface)
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
            onRetry?.let { TextButton(onClick = it) { Text(stringResource(R.string.try_again)) } }
            TextButton(onClick = action.second) { Text(action.first) }
        }
    }
}

// ---------------------------------------------------------------- window sizes

/** The window's size in dp (the app's own window: split screen, a foldable's inner display, a desktop window). */
@Composable
internal fun windowSize(): androidx.compose.ui.unit.DpSize {
    val px = androidx.compose.ui.platform.LocalWindowInfo.current.containerSize
    return with(androidx.compose.ui.platform.LocalDensity.current) { androidx.compose.ui.unit.DpSize(px.width.toDp(), px.height.toDp()) }
}

/** Material's "medium" width and up: tablets, unfolded foldables, desktop windows. */
@Composable
fun wideWindow(): Boolean = windowSize().width >= 600.dp

/** A phone on its side: little height, so bars at the top and bottom cost too much of it. */
@Composable
fun shortWindow(): Boolean = windowSize().let { it.height < 480.dp && it.width > it.height }

/**
 * Wide windows and phones on their side have the navigation rail at the side instead of the bar at the bottom (see
 * MainScreen). The rail carries the profile picture then, so the screens leave theirs out.
 */
@Composable
fun hasRail(): Boolean = wideWindow() || shortWindow()

/** Keeps forms and settings at a comfortable line length on wide windows, centered (lists of files use the full width). */
fun Modifier.readableWidth(max: Dp = 720.dp): Modifier = wrapContentWidth(Alignment.CenterHorizontally).widthIn(max = max)

// ---------------------------------------------------------------- settings look (Settings, Account, Photo backup)

/** A card of rows, like one section of Android's Settings (sections have no header labels). */
@Composable
fun SettingsGroup(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) =
    // [modifier] comes after the clip, so a card that is one button (the account card) ripples inside its corners.
    Column(Modifier.padding(horizontal = 16.dp, vertical = 6.dp).fillMaxWidth().clip(RoundedCornerShape(24.dp))
        .background(MaterialTheme.colorScheme.surfaceContainerLowest).then(modifier), content = content)

/** Rows inside a [SettingsGroup] show the card behind them. */
@Composable
fun settingsRowColors() = ListItemDefaults.colors(containerColor = Color.Transparent)

/** Each entry has its own color, like Android's Settings: a pastel circle with the glyph in the deeper shade. */
@Composable
fun SettingsBadge(icon: ImageVector, color: Color, bg: Color? = null) {
    val tint = if (bg != null) color else color.forTheme()
    Box(Modifier.size(36.dp).clip(CircleShape).background(bg ?: tint.copy(alpha = if (isDarkTheme()) 0.22f else 0.14f)),
        contentAlignment = Alignment.Center) { Icon(icon, null, tint = tint, modifier = Modifier.size(20.dp)) }
}

/** A row that opens another screen: badge, label, an optional line under it, and the arrow. */
@Composable
fun SettingsEntry(label: String, icon: ImageVector, color: Color, summary: String? = null, onClick: () -> Unit) =
    ListItem(modifier = Modifier.clickable(onClick = onClick), colors = settingsRowColors(), leadingContent = { SettingsBadge(icon, color) },
        headlineContent = { Text(label) }, supportingContent = summary?.let { { Text(it) } },
        trailingContent = { Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, null, tint = MaterialTheme.colorScheme.outline) })

/** A row for something that can't be taken back (log out, delete account): red label on the error tones. */
@Composable
fun SettingsDangerEntry(label: String, icon: ImageVector, onClick: () -> Unit) =
    ListItem(modifier = Modifier.clickable(onClick = onClick), colors = settingsRowColors(),
        leadingContent = { SettingsBadge(icon, MaterialTheme.colorScheme.error, MaterialTheme.colorScheme.errorContainer) },
        headlineContent = { Text(label, color = MaterialTheme.colorScheme.error) })

/** Storage used, with a bar when the account has a quota (the account card in Settings, the Account page). */
@Composable
fun StorageMeter(user: User?, modifier: Modifier = Modifier) {
    val used = user?.used ?: 0
    val quota = user?.quotaBytes
    Column(modifier) {
        if (quota != null && quota > 0) LinearProgressIndicator(progress = { (used.toFloat() / quota).coerceIn(0f, 1f) },
            modifier = Modifier.fillMaxWidth().padding(bottom = 6.dp).height(8.dp).clip(RoundedCornerShape(4.dp)), drawStopIndicator = {}, gapSize = 0.dp)
        Text(if (quota != null) stringResource(R.string.storage_used_of, formatSize(used), formatSize(quota)) else stringResource(R.string.storage_used, formatSize(used)),
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/**
 * The signed-in user's picture as a button that opens Settings: in the top bar of every tab's first screen, or at
 * the bottom of the navigation rail when there is one.
 */
@Composable
fun ProfileButton(modifier: Modifier = Modifier, onClick: () -> Unit) {
    val user by Services.session.user.collectAsStateWithLifecycle()
    val label = stringResource(R.string.settings)
    IconButton(onClick, modifier.semantics { contentDescription = label }) {
        // TalkBack says "Settings", not the initials in the circle.
        Box(Modifier.clearAndSetSemantics { }) { Avatar(user?.displayName ?: "", 32.dp, user?.id, user?.avatar) }
    }
}

/**
 * The header of a tab's first screen (Files, Photos, Shared, More): the title in large type and the actions on the
 * same 72 dp row, on the page colour. It insets itself for the status bar and a cutout at the side.
 */
@Composable
fun TabHeader(title: String, modifier: Modifier = Modifier, actions: @Composable RowScope.() -> Unit = {}) =
    Row(modifier.fillMaxWidth().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
        .height(72.dp).padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(title, Modifier.weight(1f).semantics { heading() }, style = MaterialTheme.typography.headlineMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
        actions()
    }

/** The bar of a screen opened from somewhere (64 dp): the back arrow, the title and its actions. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BackTopBar(title: String, nav: NavController, actions: @Composable RowScope.() -> Unit = {}) =
    TopAppBar(title = { Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
        navigationIcon = { IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.back)) } },
        actions = actions)

/** A white symbol on a coloured rounded tile (More's rows, like the iPhone's Settings). */
@Composable
fun ColorTile(icon: ImageVector, color: Color, size: Dp = 40.dp) =
    Box(Modifier.size(size).clip(RoundedCornerShape(size * 0.3f)).background(color), contentAlignment = Alignment.Center) {
        Icon(icon, null, tint = Color.White, modifier = Modifier.size(size * 0.55f))
    }

/** A section title with an optional "See all" at its end (Home). */
@Composable
fun SectionHeader(title: String, onSeeAll: (() -> Unit)? = null) =
    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(start = 16.dp, end = 8.dp, top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(title, Modifier.weight(1f).semantics { heading() }, style = MaterialTheme.typography.titleMedium)
        if (onSeeAll != null) {
            val label = stringResource(R.string.see_all_of, title)
            TextButton(onClick = onSeeAll, modifier = Modifier.semantics { contentDescription = label }) { Text(stringResource(R.string.see_all)) }
        }
    }

/** A list date like the boards: "Today, 11:20", "Yesterday, 18:42", "Jan 20", "Jan 20, 2025". */
fun formatWhenLong(context: Context, iso: String): String = runCatching {
    val t = Instant.parse(iso).atZone(ZoneId.systemDefault())
    val today = java.time.LocalDate.now()
    val locale = java.util.Locale.getDefault()
    when {
        t.toLocalDate() == today -> context.getString(R.string.today_at, timeFmt.format(t))
        t.toLocalDate() == today.minusDays(1) -> context.getString(R.string.yesterday_at, timeFmt.format(t))
        t.year == today.year -> DateTimeFormatter.ofPattern(android.text.format.DateFormat.getBestDateTimePattern(locale, "MMMd"), locale).format(t)
        else -> DateTimeFormatter.ofPattern(android.text.format.DateFormat.getBestDateTimePattern(locale, "yMMMd"), locale).format(t)
    }
}.getOrDefault("")

/** A row's second line: "2.4 MB · Today, 11:20"; folders "24 items · 1.1 GB" when the count is known. */
fun rowDetails(context: Context, node: FileNode): String {
    val count = node.items?.let { context.resources.getQuantityString(R.plurals.n_items, it, it) }
    return if (node.isDir) listOfNotNull(count, formatSize(node.size).takeIf { count != null || node.size > 0 }, formatWhenLong(context, node.mtime).ifEmpty { null }.takeIf { count == null }).joinToString(" · ")
    else listOfNotNull(formatSize(node.size), formatWhenLong(context, node.mtime).ifEmpty { null }).joinToString(" · ")
}

@Composable
fun TextPrompt(
    title: String, initial: String = "", label: String = stringResource(R.string.name), confirm: String = stringResource(R.string.ok),
    keepExtension: Boolean = true, onDismiss: () -> Unit, onConfirm: (String) -> Unit,
) {
    // The suggested name starts selected (without its extension), so typing replaces it; survives rotation.
    var value by androidx.compose.runtime.saveable.rememberSaveable(stateSaver = androidx.compose.ui.text.input.TextFieldValue.Saver) {
        val dot = if (keepExtension) initial.lastIndexOf('.') else -1
        mutableStateOf(androidx.compose.ui.text.input.TextFieldValue(initial, androidx.compose.ui.text.TextRange(0, if (dot > 0) dot else initial.length)))
    }
    val focus = remember { androidx.compose.ui.focus.FocusRequester() }
    LaunchedEffect(Unit) { runCatching { focus.requestFocus() } }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = { OutlinedTextField(value, { value = it }, label = { Text(label) }, singleLine = true,
            modifier = Modifier.focusRequester(focus)) },
        confirmButton = { TextButton(enabled = value.text.isNotBlank(), onClick = { onConfirm(value.text.trim()) }) { Text(confirm) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) } },
    )
}

@Composable
fun ConfirmDialog(title: String, text: String, confirm: String, onDismiss: () -> Unit, onConfirm: () -> Unit) =
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = { Text(text) },
        confirmButton = { TextButton(onClick = onConfirm) { Text(confirm, color = MaterialTheme.colorScheme.error) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) } },
    )

/**
 * A label with a switch at the end. The whole row toggles it (a bigger target) and TalkBack reads both together
 * ("All day, switch, on") instead of a bare "switch, off".
 */
@Composable
fun SwitchRow(label: String, checked: Boolean, modifier: Modifier = Modifier, enabled: Boolean = true, onChange: (Boolean) -> Unit) =
    Row(modifier.fillMaxWidth().heightIn(min = 48.dp)
        .toggleable(checked, enabled = enabled, role = androidx.compose.ui.semantics.Role.Switch, onValueChange = onChange),
        verticalAlignment = Alignment.CenterVertically) {
        Text(label, Modifier.weight(1f))
        androidx.compose.material3.Switch(checked, onCheckedChange = null, enabled = enabled, colors = cloudySwitchColors())
    }

/** A switch in Cloudy's colours with a tick on its thumb when on (boards 10, 11). [onChange] null: the row toggles it. */
@Composable
fun CheckSwitch(checked: Boolean, onChange: ((Boolean) -> Unit)?, modifier: Modifier = Modifier, enabled: Boolean = true) =
    androidx.compose.material3.Switch(checked, onChange, modifier, enabled = enabled, colors = cloudySwitchColors(),
        thumbContent = if (checked) { { Icon(Icons.Filled.Check, null, Modifier.size(androidx.compose.material3.SwitchDefaults.IconSize)) } } else null)

/** For a ListItem whose trailing Switch (with `onCheckedChange = null`) it toggles, as one TalkBack element. */
fun Modifier.toggleRow(checked: Boolean, enabled: Boolean = true, onChange: (Boolean) -> Unit): Modifier =
    toggleable(checked, enabled = enabled, role = androidx.compose.ui.semantics.Role.Switch, onValueChange = onChange)

/** Lets rememberSaveable keep a @Serializable model, so an open form survives rotation and process death. */
val saveJson = Json { ignoreUnknownKeys = true }

inline fun <reified T : Any> jsonSaver(): Saver<T?, String> = Saver(
    save = { it?.let { v -> saveJson.encodeToString(v) } },
    restore = { saveJson.decodeFromString<T>(it) },
)

/**
 * Keeps a floating button clear of a navigation bar or camera cutout at the side (landscape, 3-button navigation):
 * the app is edge-to-edge, and Scaffold only insets the FAB at the bottom.
 */
@Composable
fun Modifier.sideInsets(): Modifier = windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.End))

/** Password field with an eye button that shows or hides what was typed (login, delete account). */
@Composable
fun PasswordField(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    modifier: androidx.compose.ui.Modifier = androidx.compose.ui.Modifier,
    enabled: Boolean = true,
    isError: Boolean = false,
    supportingText: (@Composable () -> Unit)? = null,
    imeAction: ImeAction = ImeAction.Default,
    keyboardActions: androidx.compose.foundation.text.KeyboardActions = androidx.compose.foundation.text.KeyboardActions.Default,
    leadingIcon: (@Composable () -> Unit)? = null,
) {
    var visible by androidx.compose.runtime.saveable.rememberSaveable { mutableStateOf(false) }
    OutlinedTextField(
        value, onValueChange, modifier, enabled = enabled, singleLine = true, isError = isError,
        label = { Text(label) }, supportingText = supportingText, leadingIcon = leadingIcon,
        visualTransformation = if (visible) androidx.compose.ui.text.input.VisualTransformation.None
            else androidx.compose.ui.text.input.PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = androidx.compose.ui.text.input.KeyboardType.Password, autoCorrectEnabled = false, imeAction = imeAction),
        keyboardActions = keyboardActions,
        trailingIcon = {
            // 48 dp touch target (IconButton), spoken as "Show password" / "Hide password".
            IconButton(onClick = { visible = !visible }) {
                Icon(if (visible) Icons.Outlined.VisibilityOff else Icons.Outlined.Visibility,
                    androidx.compose.ui.res.stringResource(if (visible) io.cloudy.app.R.string.hide_password else io.cloudy.app.R.string.show_password))
            }
        },
    )
}

// Links shown in the app (same targets as the iPhone app).
const val HELP_URL = "https://fahed-alhammadi.github.io/Cloudy/support.html"
const val INSTALL_URL = "https://github.com/Fahed-Alhammadi/Cloudy#install"
const val FEEDBACK_URL = "https://github.com/Fahed-Alhammadi/Cloudy/issues"

/** Opens a web page in the browser; quietly does nothing when no app can open it. */
fun openUrl(context: Context, url: String) {
    runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, android.net.Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
}

/** Play Store page of the app (fixed id: debug builds are io.cloudy.app.debug, which is not on Play). */
fun openStoreListing(context: Context) {
    val market = Intent(Intent.ACTION_VIEW, android.net.Uri.parse("market://details?id=io.cloudy.app")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    if (runCatching { context.startActivity(market) }.isFailure) openUrl(context, "https://play.google.com/store/apps/details?id=io.cloudy.app")
}

/** Bar and rail labels grow with the system text size only up to 1.3×: larger, "Photos" and "Shared" were cut short. */
@Composable
fun cappedText(style: androidx.compose.ui.text.TextStyle, max: Float = 1.3f): androidx.compose.ui.text.TextStyle {
    val scale = androidx.compose.ui.platform.LocalDensity.current.fontScale
    return if (scale <= max) style else style.copy(fontSize = style.fontSize * (max / scale), lineHeight = style.lineHeight * (max / scale))
}
