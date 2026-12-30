package io.cloudy.app.ui

import android.app.UiModeManager
import android.content.Context
import android.content.res.Resources
import android.os.Build
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.SwitchColors
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.dp
import androidx.core.view.WindowCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.cloudy.app.R
import io.cloudy.app.ui.theme.CloudyTokens as T
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * More → Appearance: Light, Dark or the phone's own setting ("system", the default). Kept on this phone only (the
 * other devices keep theirs), applied at once everywhere: the colours, and the status and navigation bar icons.
 */
object Appearance {
    const val LIGHT = "light"
    const val DARK = "dark"
    const val SYSTEM = "system"
    private lateinit var prefs: android.content.SharedPreferences
    private val _mode = MutableStateFlow(SYSTEM)
    val mode: StateFlow<String> = _mode

    /** Called once from the Application, like the session (a small preferences file). */
    fun init(context: Context) {
        prefs = context.getSharedPreferences("appearance", Context.MODE_PRIVATE)
        _mode.value = prefs.getString("theme", SYSTEM)?.takeIf { it == LIGHT || it == DARK } ?: SYSTEM
    }

    fun set(mode: String) {
        _mode.value = mode
        prefs.edit().putString("theme", mode).apply()
    }
}

/** Whether the app draws dark now (the Appearance setting, or the phone's when that is "System default"). */
val LocalDarkTheme = staticCompositionLocalOf { false }

@Composable
fun isDarkTheme(): Boolean = LocalDarkTheme.current

// Material roles from the Cloudy tokens (theme/CloudyTokens.kt). Every role is set, so no Material default (purple) tone
// shows anywhere. The screens lie see-through over the ground (Glass.kt); every surface role is the solid colour of what
// opens over content: menus, sheets, dialogs, snackbars and the bottom bar. In dark mode blue text, radios and checkboxes
// use a light blue; filled buttons, the FAB and switch tracks keep #2563EB with white on it (see [PrimaryButton],
// [cloudySwitchColors]).
private val LightChosen = T.selectedLight.compositeOver(T.panelLight)
private val DarkChosen = T.selectedDark.compositeOver(T.panelDark)
private val LightColors = lightColorScheme(
    primary = T.primaryLight, onPrimary = Color.White, primaryContainer = LightChosen, onPrimaryContainer = T.primaryLight,
    inversePrimary = T.primaryDark,
    secondary = T.textMutedLight, onSecondary = Color.White, secondaryContainer = LightChosen, onSecondaryContainer = T.primaryLight,
    tertiary = T.infoTextLight, onTertiary = Color.White, tertiaryContainer = T.infoSoftLight, onTertiaryContainer = T.infoTextLight,
    background = T.backgroundLight, onBackground = T.textLight,
    surface = T.popLight, onSurface = T.textLight, surfaceVariant = T.highestLight, onSurfaceVariant = T.textMutedLight,
    surfaceTint = T.primaryLight, inverseSurface = T.textLight, inverseOnSurface = T.textDark,
    error = T.dangerTextLight, onError = Color.White, errorContainer = T.dangerSoftLight, onErrorContainer = T.dangerTextLight,
    outline = T.controlBorderLight, outlineVariant = T.lineLight, scrim = T.textLight,
    surfaceBright = T.popLight, surfaceDim = T.highestLight,
    surfaceContainerLowest = T.popLight, surfaceContainerLow = T.popLight, surfaceContainer = T.popLight,
    surfaceContainerHigh = T.popLight, surfaceContainerHighest = T.highestLight,
)
private val DarkColors = darkColorScheme(
    primary = T.primaryDark, onPrimary = T.backgroundDark, primaryContainer = DarkChosen, onPrimaryContainer = T.primaryDark,
    inversePrimary = T.primaryLight,
    secondary = T.textMutedDark, onSecondary = T.backgroundDark, secondaryContainer = DarkChosen, onSecondaryContainer = T.primaryDark,
    tertiary = T.infoTextDark, onTertiary = T.backgroundDark, tertiaryContainer = T.infoSoftDark, onTertiaryContainer = T.infoTextDark,
    background = T.backgroundDark, onBackground = T.textDark,
    surface = T.popDark, onSurface = T.textDark, surfaceVariant = T.highestDark, onSurfaceVariant = T.textMutedDark,
    surfaceTint = T.primaryDark, inverseSurface = T.highestLight, inverseOnSurface = T.textLight,
    error = T.dangerTextDark, onError = T.backgroundDark, errorContainer = T.dangerSoftDark, onErrorContainer = T.dangerTextDark,
    outline = T.controlBorderDark, outlineVariant = T.lineDark, scrim = Color.Black,
    surfaceBright = T.highestDark, surfaceDim = T.backgroundDark,
    surfaceContainerLowest = T.popDark, surfaceContainerLow = T.popDark, surfaceContainer = T.popDark,
    surfaceContainerHigh = T.popDark, surfaceContainerHighest = T.highestDark,
)

/** Fields 13, menus and snackbars the same, chips pills, dialogs and sheets 24. */
private val CloudyShapes = Shapes(extraSmall = FieldShape, small = CircleShape, medium = RoundedCornerShape(20.dp),
    large = RoundedCornerShape(18.dp), extraLarge = RoundedCornerShape(24.dp))

/** Colours outside Material's roles: status text and fills, the favourite star. */
class CloudyColors(
    val success: Color, val warning: Color, val danger: Color,
    /** The fill of switches (#2563EB in both modes). */
    val primaryFill: Color,
    /** Behind a warning (Camera backup without photo access). */
    val warningSoft: Color,
)
private val LightExtra = CloudyColors(T.successTextLight, T.warningTextLight, T.dangerTextLight, T.primaryButton, T.warningSoftLight)
private val DarkExtra = CloudyColors(T.successTextDark, T.warningTextDark, T.dangerTextDark, T.primaryButton, T.warningSoftDark)
val LocalCloudyColors = staticCompositionLocalOf { LightExtra }

/** Cloudy's own colours (status text, fills) for the current theme. */
val cloudy: CloudyColors @Composable get() = LocalCloudyColors.current

/** The favourite star: amber, lighter in dark mode. */
val FavoriteColor: Color @Composable get() = if (isDarkTheme()) T.warningTextDark else T.warningFill

@Composable
fun CloudyTheme(content: @Composable () -> Unit) {
    val mode by Appearance.mode.collectAsStateWithLifecycle()
    val systemDark = isSystemInDarkTheme()
    val dark = when (mode) {
        Appearance.LIGHT -> false
        Appearance.DARK -> true
        else -> systemDark
    }
    // The bars' icons and the window behind the app follow the app's theme, not only the phone's.
    val view = LocalView.current
    if (!view.isInEditMode) SideEffect {
        val window = view.context.findActivity()?.window ?: return@SideEffect
        val bars = WindowCompat.getInsetsController(window, view)
        bars.isAppearanceLightStatusBars = !dark
        // Android 8.1 and 9 draw the 3-button bar on the theme's scrim (values/values-night: the phone's dark mode, not
        // the app's Appearance), so its buttons follow the phone there, else they vanished when the two differed. The
        // scrim's colour is not set from here: Window.setNavigationBarColor is deprecated, and Play flags apps that call
        // it (see themes.xml). From Android 10 on the system draws its own contrast and the app's mode decides.
        bars.isAppearanceLightNavigationBars = if (Build.VERSION.SDK_INT < 29) !systemDark else !dark
    }
    // The ground behind every screen is the window's background: drawn once, still while pages change and lists scroll.
    if (!view.isInEditMode) SideEffect {
        val activity = view.context.findActivity() ?: return@SideEffect
        if (activity.window.decorView.getTag(R.id.ground) == dark) return@SideEffect
        activity.window.decorView.setTag(R.id.ground, dark)
        activity.window.setBackgroundDrawable(GroundDrawable(dark))
        // The next start opens on the app's own theme, also when the phone's is the other one.
        if (Build.VERSION.SDK_INT >= 31) activity.splashScreen.setSplashScreenTheme(when (mode) {
            Appearance.LIGHT -> R.style.Theme_Cloudy_Start_Light
            Appearance.DARK -> R.style.Theme_Cloudy_Start_Dark
            else -> Resources.ID_NULL
        })
    }
    val strong = rememberStrongContrast()
    val glass = remember(dark, strong) { glassOf(dark, strong) }
    CompositionLocalProvider(LocalDarkTheme provides dark, LocalCloudyColors provides if (dark) DarkExtra else LightExtra, LocalGlass provides glass) {
        MaterialTheme(colorScheme = if (dark) DarkColors else LightColors, shapes = CloudyShapes, content = content)
    }
}

/** Android 14 and later: the contrast the person chose in the phone's settings (medium or high). */
@Composable
private fun rememberStrongContrast(): Boolean {
    val context = LocalContext.current
    var strong by remember { mutableStateOf(false) }
    if (Build.VERSION.SDK_INT >= 34) DisposableEffect(context) {
        val ui = context.getSystemService(UiModeManager::class.java)
        strong = ui.contrast >= 0.5f
        val listener = UiModeManager.ContrastChangeListener { strong = it >= 0.5f }
        ui.addContrastChangeListener(context.mainExecutor, listener)
        onDispose { ui.removeContrastChangeListener(listener) }
    }
    return strong
}

/** Switches: an on track of #2563EB with a white thumb in both modes. */
@Composable
fun cloudySwitchColors(): SwitchColors = SwitchDefaults.colors(
    checkedTrackColor = cloudy.primaryFill, checkedThumbColor = Color.White, checkedIconColor = cloudy.primaryFill,
    checkedBorderColor = cloudy.primaryFill,
)
