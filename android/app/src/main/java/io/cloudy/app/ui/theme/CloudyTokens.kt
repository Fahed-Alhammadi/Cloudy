// Generated from tokens.json by tools/build_tokens.py — do not edit by hand.
// Feed CloudyLight/CloudyDark into MaterialTheme(colorScheme = …); typography stays the system Roboto scale.
// Dark primary is the light blue #60A5FA (text, selection, radio) so blue text keeps 4.5:1 on #0B1120; filled
// buttons, the FAB and switch tracks use CloudyTokens.primaryButtonDark (#2563EB) with white content explicitly.
package io.cloudy.app.ui.theme

import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.ui.graphics.Color

object CloudyTokens {
    val backgroundLight = Color(0xFFF8FAFC)
    val surfaceLight = Color(0xFFFFFFFF)
    val elevatedLight = Color(0xFFF1F5F9)
    val textLight = Color(0xFF0F172A)
    val textMutedLight = Color(0xFF475569)
    val textSubtleLight = Color(0xFF64748B)
    val borderLight = Color(0xFFE2E8F0)
    val borderStrongLight = Color(0xFFCBD5E1)
    val primaryLight = Color(0xFF2563EB)
    val primaryHoverLight = Color(0xFF1D4ED8)
    val primaryPressedLight = Color(0xFF1E40AF)
    val onPrimaryLight = Color(0xFFFFFFFF)
    val selectedLight = Color(0xFFDBEAFE)
    val focusRingLight = Color(0xFF2563EB)
    val successTextLight = Color(0xFF15803D)
    val warningTextLight = Color(0xFFB45309)
    val dangerTextLight = Color(0xFFB91C1C)
    val infoTextLight = Color(0xFF0369A1)
    val successFillLight = Color(0xFF16A34A)
    val warningFillLight = Color(0xFFD97706)
    val dangerFillLight = Color(0xFFDC2626)
    val infoFillLight = Color(0xFF0284C7)
    val successSoftLight = Color(0xFFDCFCE7)
    val warningSoftLight = Color(0xFFFEF3C7)
    val dangerSoftLight = Color(0xFFFEE2E2)
    val infoSoftLight = Color(0xFFE0F2FE)
    val controlBorderLight = Color(0xFF8592A6)
    val onSelectedLight = Color(0xFF1D4ED8)
    val primaryButtonLight = Color(0xFF2563EB)
    val primaryButtonHoverLight = Color(0xFF1D4ED8)
    val primaryButtonPressedLight = Color(0xFF1E40AF)
    val toastLight = Color(0xFF0F172A)
    val backgroundDark = Color(0xFF0B1120)
    val surfaceDark = Color(0xFF151D2E)
    val elevatedDark = Color(0xFF202B3D)
    val textDark = Color(0xFFF8FAFC)
    val textMutedDark = Color(0xFF94A3B8)
    val textSubtleDark = Color(0xFF7C8BA1)
    val borderDark = Color(0xFF293449)
    val borderStrongDark = Color(0xFF3A475E)
    val primaryDark = Color(0xFF60A5FA)
    val primaryHoverDark = Color(0xFF93C5FD)
    val primaryPressedDark = Color(0xFF3B82F6)
    val onPrimaryDark = Color(0xFFFFFFFF)
    val primaryButtonDark = Color(0xFF2563EB)
    val selectedDark = Color(0xFF1C3053)
    val focusRingDark = Color(0xFF60A5FA)
    val successTextDark = Color(0xFF4ADE80)
    val warningTextDark = Color(0xFFFBBF24)
    val dangerTextDark = Color(0xFFF87171)
    val infoTextDark = Color(0xFF38BDF8)
    val successFillDark = Color(0xFF16A34A)
    val warningFillDark = Color(0xFFD97706)
    val dangerFillDark = Color(0xFFDC2626)
    val infoFillDark = Color(0xFF0284C7)
    val successSoftDark = Color(0xFF11321F)
    val warningSoftDark = Color(0xFF3A2A0B)
    val dangerSoftDark = Color(0xFF3B1518)
    val infoSoftDark = Color(0xFF0C2A3D)
    val controlBorderDark = Color(0xFF6B7A93)
    val onSelectedDark = Color(0xFF60A5FA)
    val primaryButtonHoverDark = Color(0xFF1D4ED8)
    val primaryButtonPressedDark = Color(0xFF1E40AF)
    val toastDark = Color(0xFF202B3D)
    val fileTypeFolder = Color(0xFF3B82F6)
    val fileTypeFolderBack = Color(0xFF2563EB)
    val fileTypePdf = Color(0xFFDC2626)
    val fileTypeDocument = Color(0xFF2563EB)
    val fileTypeSpreadsheet = Color(0xFF16A34A)
    val fileTypePresentation = Color(0xFFEA580C)
    val fileTypeArchive = Color(0xFFB45309)
    val fileTypeImage = Color(0xFF9333EA)
    val fileTypeVideo = Color(0xFFDB2777)
    val fileTypeAudio = Color(0xFF0D9488)
    val fileTypeText = Color(0xFF475569)
    val fileTypeCode = Color(0xFF4F46E5)
    val fileTypeOther = Color(0xFF64748B)
}

val CloudyLight = lightColorScheme(
    primary = Color(0xFF2563EB), onPrimary = Color(0xFFFFFFFF),
    primaryContainer = Color(0xFFDBEAFE), onPrimaryContainer = Color(0xFF1D4ED8),
    background = Color(0xFFF8FAFC), onBackground = Color(0xFF0F172A),
    surface = Color(0xFFFFFFFF), onSurface = Color(0xFF0F172A),
    surfaceVariant = Color(0xFFF1F5F9), onSurfaceVariant = Color(0xFF475569),
    surfaceContainer = Color(0xFFFFFFFF), surfaceContainerHigh = Color(0xFFF1F5F9),
    outline = Color(0xFF8592A6), outlineVariant = Color(0xFFE2E8F0),
    error = Color(0xFFB91C1C),
)

val CloudyDark = darkColorScheme(
    primary = Color(0xFF60A5FA), onPrimary = Color(0xFF0B1120),
    primaryContainer = Color(0xFF1C3053), onPrimaryContainer = Color(0xFF60A5FA),
    background = Color(0xFF0B1120), onBackground = Color(0xFFF8FAFC),
    surface = Color(0xFF151D2E), onSurface = Color(0xFFF8FAFC),
    surfaceVariant = Color(0xFF202B3D), onSurfaceVariant = Color(0xFF94A3B8),
    surfaceContainer = Color(0xFF151D2E), surfaceContainerHigh = Color(0xFF202B3D),
    outline = Color(0xFF6B7A93), outlineVariant = Color(0xFF293449),
    error = Color(0xFFF87171),
)
