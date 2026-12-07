package io.cloudy.app.ui

import android.content.Context
import android.graphics.drawable.ColorDrawable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.ButtonColors
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SwitchColors
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalView
import androidx.core.view.WindowCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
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

// Material roles from the Cloudy tokens (Cloudy-redesign/tokens, generated into theme/CloudyTokens.kt). Every role is
// set, so no Material default (purple) tone shows anywhere. Lists, bars and screens sit on the page colour; cards,
// sheets, menus and the navigation bar are the raised surface. In dark mode blue text, radios and checkboxes use the
// light blue (#60A5FA, 4.5:1 on the page); filled buttons, the FAB and switch tracks keep #2563EB with white on it
// (see [cloudyButtonColors], [cloudySwitchColors]).
private val LightColors = lightColorScheme(
    primary = T.primaryLight, onPrimary = T.onPrimaryLight, primaryContainer = T.selectedLight, onPrimaryContainer = T.onSelectedLight,
    inversePrimary = Color(0xFF93C5FD),
    secondary = T.textMutedLight, onSecondary = Color.White, secondaryContainer = T.selectedLight, onSecondaryContainer = T.onSelectedLight,
    tertiary = T.infoTextLight, onTertiary = Color.White, tertiaryContainer = T.infoSoftLight, onTertiaryContainer = T.infoTextLight,
    background = T.backgroundLight, onBackground = T.textLight,
    surface = T.backgroundLight, onSurface = T.textLight, surfaceVariant = T.elevatedLight, onSurfaceVariant = T.textMutedLight,
    surfaceTint = T.primaryLight, inverseSurface = T.toastLight, inverseOnSurface = Color(0xFFF8FAFC),
    error = T.dangerTextLight, onError = Color.White, errorContainer = T.dangerSoftLight, onErrorContainer = T.dangerTextLight,
    outline = T.controlBorderLight, outlineVariant = T.borderLight, scrim = Color.Black,
    surfaceBright = T.surfaceLight, surfaceDim = Color(0xFFE2E8F0),
    surfaceContainerLowest = T.surfaceLight, surfaceContainerLow = T.surfaceLight, surfaceContainer = T.surfaceLight,
    surfaceContainerHigh = T.elevatedLight, surfaceContainerHighest = Color(0xFFE8EDF3),
)
private val DarkColors = darkColorScheme(
    primary = T.primaryDark, onPrimary = T.backgroundDark, primaryContainer = T.selectedDark, onPrimaryContainer = T.onSelectedDark,
    inversePrimary = T.primaryLight,
    secondary = T.textMutedDark, onSecondary = T.backgroundDark, secondaryContainer = T.selectedDark, onSecondaryContainer = T.onSelectedDark,
    tertiary = T.infoTextDark, onTertiary = T.backgroundDark, tertiaryContainer = T.infoSoftDark, onTertiaryContainer = T.infoTextDark,
    background = T.backgroundDark, onBackground = T.textDark,
    surface = T.backgroundDark, onSurface = T.textDark, surfaceVariant = T.elevatedDark, onSurfaceVariant = T.textMutedDark,
    surfaceTint = T.primaryDark, inverseSurface = Color(0xFFE2E8F0), inverseOnSurface = T.textLight,
    error = T.dangerTextDark, onError = T.backgroundDark, errorContainer = T.dangerSoftDark, onErrorContainer = T.dangerTextDark,
    outline = T.controlBorderDark, outlineVariant = T.borderDark, scrim = Color.Black,
    surfaceBright = T.elevatedDark, surfaceDim = T.backgroundDark,
    surfaceContainerLowest = T.surfaceDark, surfaceContainerLow = T.surfaceDark, surfaceContainer = T.surfaceDark,
    surfaceContainerHigh = T.elevatedDark, surfaceContainerHighest = T.borderDark,
)

/** Colours outside Material's roles: status text and fills, the favourite star. */
class CloudyColors(
    val success: Color, val warning: Color, val danger: Color, val info: Color,
    val successFill: Color, val infoFill: Color,
    /** The fill of buttons, the FAB and switches (#2563EB in both modes). */
    val primaryFill: Color,
    val subtle: Color,
    /** Behind a warning (Camera backup without photo access). */
    val warningSoft: Color,
)
private val LightExtra = CloudyColors(T.successTextLight, T.warningTextLight, T.dangerTextLight, T.infoTextLight,
    T.successFillLight, T.infoFillLight, T.primaryButtonLight, T.textSubtleLight, T.warningSoftLight)
private val DarkExtra = CloudyColors(T.successTextDark, T.warningTextDark, T.dangerTextDark, T.infoTextDark,
    T.successFillDark, T.infoFillDark, T.primaryButtonDark, T.textSubtleDark, T.warningSoftDark)
val LocalCloudyColors = staticCompositionLocalOf { LightExtra }

/** Cloudy's own colours (status text, fills) for the current theme. */
val cloudy: CloudyColors @Composable get() = LocalCloudyColors.current

/** The favourite star: the warning fill (amber), readable on light and dark. */
val FavoriteColor = T.warningFillLight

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
        bars.isAppearanceLightNavigationBars = if (android.os.Build.VERSION.SDK_INT < 29) !systemDark else !dark
        window.setBackgroundDrawable(ColorDrawable((if (dark) T.backgroundDark else T.backgroundLight).toArgb()))
    }
    CompositionLocalProvider(LocalDarkTheme provides dark, LocalCloudyColors provides if (dark) DarkExtra else LightExtra) {
        MaterialTheme(colorScheme = if (dark) DarkColors else LightColors, content = content)
    }
}

/** Filled buttons: #2563EB with white in both modes (the dark scheme's primary is the light text blue). */
@Composable
fun cloudyButtonColors(): ButtonColors = ButtonDefaults.buttonColors(containerColor = cloudy.primaryFill, contentColor = Color.White)

/** Switches: an on track of #2563EB with a white thumb in both modes. */
@Composable
fun cloudySwitchColors(): SwitchColors = SwitchDefaults.colors(
    checkedTrackColor = cloudy.primaryFill, checkedThumbColor = Color.White, checkedIconColor = cloudy.primaryFill,
    checkedBorderColor = cloudy.primaryFill,
)
