package io.cloudy.app.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.widget.Toast
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.HelpOutline
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.outlined.LibraryBooks
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.Code
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Language
import androidx.compose.material.icons.outlined.Newspaper
import androidx.compose.material.icons.outlined.PrivacyTip
import androidx.compose.material.icons.outlined.StarOutline
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import io.cloudy.app.BuildConfig
import io.cloudy.app.R
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.util.Calendar

const val WEBSITE_URL = "https://fahed-alhammadi.github.io/Cloudy/"
const val PRIVACY_URL = "https://fahed-alhammadi.github.io/Cloudy/privacy-policy.html"
const val SOURCE_URL = "https://github.com/Fahed-Alhammadi/Cloudy"

/** The website's night-sky navy (#062b66) and sky blue (#4da3ff): the same in light and dark theme. */
private val NightSky = Color(0xFF062B66)
private val SkyBlue = Color(0xFF4DA3FF)

/** A few fixed stars (fractions of the panel, radius in dp, alpha), so the panel reads as the website's night sky. */
private val Stars = listOf(
    floatArrayOf(0.09f, 0.18f, 1.5f, 0.55f), floatArrayOf(0.22f, 0.62f, 1f, 0.35f), floatArrayOf(0.31f, 0.11f, 1f, 0.4f),
    floatArrayOf(0.72f, 0.14f, 1.5f, 0.5f), floatArrayOf(0.86f, 0.44f, 1f, 0.35f), floatArrayOf(0.93f, 0.12f, 1f, 0.45f),
    floatArrayOf(0.80f, 0.78f, 1.5f, 0.3f), floatArrayOf(0.14f, 0.86f, 1f, 0.3f),
)

// Bundled texts (assets/about/): the store notes and the repository's LICENSE are copied in at build time (see
// app/build.gradle.kts, task aboutAssets); the Apache License is a file in src/main/assets/about/.
private const val WHATS_NEW_ASSET = "about/whatsnew-en-US"
private const val LICENSE_ASSET = "about/LICENSE"
private const val APACHE_ASSET = "about/apache-2.0.txt"

/** About Cloudy, centred at this width on tablets and wide windows. */
private val AboutWidth = 600.dp

/**
 * More → About Cloudy (the owner's About design, 2026-12-14, same on every Cloudy app): the night-sky panel with the
 * icon, name, version (tap to copy) and developer, then Support, Project and Legal, and the copyright line.
 */
@Composable
fun AboutScreen(nav: NavController) {
    val context = LocalContext.current
    AboutScaffold(nav, R.string.about) {
        NightSkyPanel()

        SectionHeading(R.string.about_support)
        Card {
            AboutRow(R.string.help, Icons.AutoMirrored.Outlined.HelpOutline, external = true) { openUrl(context, HELP_URL) }
            RowDivider()
            AboutRow(R.string.send_feedback, Icons.Outlined.ChatBubbleOutline, external = true) { openUrl(context, FEEDBACK_URL) }
            RowDivider()
            AboutRow(R.string.rate_app, Icons.Outlined.StarOutline, external = true) { openStoreListing(context) }
        }

        SectionHeading(R.string.about_project)
        Card {
            AboutRow(R.string.website, Icons.Outlined.Language, external = true) { openUrl(context, WEBSITE_URL) }
            RowDivider()
            AboutRow(R.string.source_code, Icons.Outlined.Code, external = true) { openUrl(context, SOURCE_URL) }
            RowDivider()
            AboutRow(R.string.whats_new, Icons.Outlined.Newspaper) { nav.navigate("about/whatsnew") }
        }

        SectionHeading(R.string.about_legal)
        Card {
            AboutRow(R.string.privacy_policy, Icons.Outlined.PrivacyTip, external = true) { openUrl(context, PRIVACY_URL) }
            RowDivider()
            AboutRow(R.string.software_license, Icons.Outlined.Description, detail = "MIT") { nav.navigate("about/license") }
            RowDivider()
            // AndroidX, Kotlin, OkHttp, Coil, Media3 (Apache 2.0) and the ML Kit scanner ask for a notice.
            AboutRow(R.string.third_party_licenses, Icons.AutoMirrored.Outlined.LibraryBooks) { nav.navigate("about/thirdparty") }
        }

        val year = remember { Calendar.getInstance().get(Calendar.YEAR) }
        Text(stringResource(R.string.footer_copyright, year), Modifier.fillMaxWidth().padding(top = 28.dp, bottom = 16.dp),
            textAlign = TextAlign.Center, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** The one bold element: icon tile, name, version capsule and developer on the night sky. Grows with the text size. */
@Composable
private fun NightSkyPanel() {
    Box(Modifier.fillMaxWidth().clip(RoundedCornerShape(24.dp)).background(NightSky)) {
        Canvas(Modifier.matchParentSize().clearAndSetSemantics { }) {
            for (s in Stars) {
                drawCircle(Color.White.copy(alpha = s[3]), radius = s[2].dp.toPx(), center = Offset(size.width * s[0], size.height * s[1]))
            }
        }
        Column(Modifier.fillMaxWidth().padding(start = 24.dp, end = 24.dp, top = 20.dp, bottom = 16.dp),
            horizontalAlignment = Alignment.CenterHorizontally) {
            Image(painterResource(R.drawable.ic_cloudy_tile), null,
                Modifier.size(56.dp).shadow(10.dp, RoundedCornerShape(13.dp)).border(1.dp, Color.White.copy(alpha = 0.18f), RoundedCornerShape(13.dp)))
            Text("Cloudy", Modifier.padding(top = 10.dp).semantics { heading() }, color = Color.White,
                style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
            VersionCapsule()
            Text(stringResource(R.string.developed_by), color = Color.White.copy(alpha = 0.75f),
                style = MaterialTheme.typography.bodySmall, textAlign = TextAlign.Center)
        }
    }
}

/**
 * "Version X.Y.Z" (no build number). A tap copies "X.Y.Z": the capsule says "Copied" for 1.5 s and TalkBack says
 * "Version copied"; Android 13+ also shows its own clipboard confirmation, older versions get a toast.
 */
@Composable
private fun VersionCapsule() {
    val context = LocalContext.current
    val version = BuildConfig.VERSION_NAME
    val label = stringResource(R.string.version, version)
    val copiedLabel = stringResource(R.string.copied)
    val announced = stringResource(R.string.version_copied)
    val copyAction = stringResource(R.string.copy)
    var copies by remember { mutableIntStateOf(0) }
    var showing by remember { mutableIntStateOf(0) }
    LaunchedEffect(copies) {
        if (copies == 0) return@LaunchedEffect
        showing = copies
        delay(1500)
        showing = 0
    }
    val copied = showing != 0
    // The capsule is drawn small; the button around it is 48 dp tall (touch target).
    Box(Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp).clip(CircleShape)
        .clickable(role = Role.Button, onClickLabel = copyAction) {
            copyVersion(context, version, announced)
            copies++
        }
        .semantics {
            // Spoken as "Version 1.28.1, button, double-tap to copy"; after a tap the change is read out.
            contentDescription = if (copied) announced else label
            liveRegion = LiveRegionMode.Polite
        }, contentAlignment = Alignment.Center) {
        Box(Modifier.clip(CircleShape).background(Color.White.copy(alpha = 0.09f)).padding(horizontal = 12.dp, vertical = 5.dp)
            .clearAndSetSemantics { }, contentAlignment = Alignment.Center) {
            // Both texts take their place, so the capsule keeps its width when it says "Copied".
            Text(label, Modifier.alpha(if (copied) 0f else 1f), color = SkyBlue, style = MaterialTheme.typography.labelLarge)
            Text(copiedLabel, Modifier.alpha(if (copied) 1f else 0f), color = SkyBlue, style = MaterialTheme.typography.labelLarge)
        }
    }
}

private fun copyVersion(context: Context, version: String, announced: String) {
    context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText(announced, version))
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) Toast.makeText(context, announced, Toast.LENGTH_SHORT).show()
}

/** A section's title; [inset] lines it up with the rows of a card below it. */
@Composable
private fun SectionHeading(label: Int, inset: Boolean = true) =
    Text(stringResource(label), Modifier.fillMaxWidth().padding(horizontal = if (inset) 16.dp else 0.dp).padding(top = 24.dp, bottom = 8.dp)
        .semantics { heading() },
        style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary)

@Composable
private fun Card(content: @Composable () -> Unit) =
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(24.dp)).background(MaterialTheme.colorScheme.surfaceContainerLowest)) { content() }

@Composable
private fun RowDivider() =
    HorizontalDivider(Modifier.padding(start = 56.dp), color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f))

/** A row: accent symbol, title, an optional grey [detail], then ↗ when it leaves the app or › for a screen in Cloudy. */
@Composable
private fun AboutRow(label: Int, icon: ImageVector, detail: String? = null, external: Boolean = false, open: () -> Unit) =
    ListItem(modifier = Modifier.clickable(role = Role.Button, onClick = open), colors = settingsRowColors(),
        leadingContent = { Icon(icon, null, tint = MaterialTheme.colorScheme.primary) },
        headlineContent = { Text(stringResource(label)) },
        trailingContent = {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (detail != null) Text(detail, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (external) Icon(Icons.AutoMirrored.Outlined.OpenInNew, null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.outline)
                else Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, null, tint = MaterialTheme.colorScheme.outline)
            }
        })

/** The About pages' frame: app bar with Back, then a scrolling column at a readable, centred width. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AboutScaffold(nav: NavController, title: Int, content: @Composable () -> Unit) {
    Scaffold(topBar = {
        TopAppBar(title = { Text(stringResource(title)) }, navigationIcon = {
            IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.back)) }
        })
    }) { pad ->
        Column(Modifier.padding(pad).fillMaxWidth().verticalScroll(rememberScrollState()).readableWidth(AboutWidth)
            .padding(horizontal = 16.dp, vertical = 8.dp)) { content() }
    }
}

/** Reads a bundled text off the main thread; null while loading or when it can't be read. */
@Composable
private fun assetText(name: String): String? {
    val context = LocalContext.current
    val text by produceState<String?>(null, name) {
        value = withContext(Dispatchers.IO) { runCatching { context.assets.open(name).bufferedReader().use { it.readText() } }.getOrNull() }
    }
    return text
}

/**
 * License texts are wrapped at 80 columns for terminals; on a phone that leaves ragged lines. Paragraphs (split at blank
 * lines) become one line each, except blocks that are centred with spaces (the Apache License's title), which keep
 * their lines.
 */
private fun reflow(text: String): List<String> =
    text.replace("\r\n", "\n").split(Regex("\n\\s*\n")).mapNotNull { block ->
        val lines = block.lines().filter { it.isNotBlank() }
        when {
            lines.isEmpty() -> null
            lines.all { it.takeWhile { c -> c == ' ' }.length >= 20 } -> lines.joinToString("\n") { it.trim() }
            else -> lines.joinToString(" ") { it.trim() }
        }
    }

@Composable
private fun LicenseText(text: String?) {
    if (text == null) return
    SelectionContainer {
        Column {
            // The first block is the license's own title ("MIT License", "Apache License / Version 2.0 …").
            reflow(text).forEachIndexed { i, p ->
                Text(p, Modifier.padding(bottom = 12.dp), style = if (i == 0) MaterialTheme.typography.titleMedium else MaterialTheme.typography.bodyMedium)
            }
        }
    }
}

/** About → What's new: the store notes of this version (android/whatsnew/whatsnew-en-US), bundled in the app. */
@Composable
fun WhatsNewScreen(nav: NavController) {
    val text = assetText(WHATS_NEW_ASSET)
    AboutScaffold(nav, R.string.whats_new) {
        Text(stringResource(R.string.version, BuildConfig.VERSION_NAME), Modifier.padding(top = 8.dp, bottom = 16.dp),
            style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
        text?.lines()?.filter { it.isNotBlank() }?.forEach { line ->
            val bullet = line.trimStart().startsWith("•")
            if (bullet) Row(Modifier.padding(bottom = 12.dp).semantics(mergeDescendants = true) {}) {
                Text("•", Modifier.padding(end = 10.dp).clearAndSetSemantics { }, style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.primary)
                Text(line.trimStart().removePrefix("•").trim(), style = MaterialTheme.typography.bodyLarge)
            } else Text(line.trim(), Modifier.padding(bottom = 12.dp), style = MaterialTheme.typography.bodyLarge)
        }
    }
}

/** About → Software license: Cloudy's MIT License (the repository's LICENSE, bundled), readable offline. */
@Composable
fun SoftwareLicenseScreen(nav: NavController) {
    val text = assetText(LICENSE_ASSET)
    AboutScaffold(nav, R.string.software_license) {
        Spacer(Modifier.height(8.dp))
        LicenseText(text)
    }
}

/** A library Cloudy ships and the license it comes under. */
private class Library(val name: String, val license: Int)

// What app/build.gradle.kts pulls in (with the libraries those bring along), grouped by project. Everything but the
// ML Kit scanner is under the Apache License 2.0, printed once below the list.
private val Libraries = listOf(
    Library("Android Jetpack (AndroidX): Compose, Material 3, Activity, Navigation, Lifecycle, Core, WorkManager, Biometric, Fragment, Browser and their support libraries", R.string.apache_license),
    Library("AndroidX Media3 (ExoPlayer)", R.string.apache_license),
    Library("Kotlin standard library", R.string.apache_license),
    Library("kotlinx.coroutines", R.string.apache_license),
    Library("kotlinx.serialization", R.string.apache_license),
    Library("JetBrains Java Annotations", R.string.apache_license),
    Library("OkHttp", R.string.apache_license),
    Library("Okio", R.string.apache_license),
    Library("Coil", R.string.apache_license),
    Library("Guava", R.string.apache_license),
    Library("Accompanist", R.string.apache_license),
    Library("JSpecify", R.string.apache_license),
    Library("javax.inject", R.string.apache_license),
    Library("ML Kit document scanner (Google Play services)", R.string.google_play_terms),
)

/** About → Third-party licenses: the libraries in the app and the full Apache License 2.0 once (bundled asset). */
@Composable
fun ThirdPartyLicensesScreen(nav: NavController) {
    val apache = assetText(APACHE_ASSET)
    AboutScaffold(nav, R.string.third_party_licenses) {
        Text(stringResource(R.string.third_party_intro), Modifier.padding(top = 8.dp, bottom = 16.dp),
            style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Card {
            Libraries.forEachIndexed { i, lib ->
                if (i > 0) HorizontalDivider(Modifier.padding(start = 16.dp), color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f))
                ListItem(colors = settingsRowColors(), modifier = Modifier.semantics(mergeDescendants = true) {},
                    headlineContent = { Text(lib.name) },
                    supportingContent = { Text(stringResource(lib.license)) })
            }
        }
        SectionHeading(R.string.apache_license, inset = false)
        LicenseText(apache)
    }
}
