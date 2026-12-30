// Cloudy's colours on Android, edited by hand (the file was once generated; the generator is gone). The same glass recipe
// as the web app, the desktop app and the iPhone app: a soft field of colour, clear panels on it, solid menus and sheets.
// Dark primary is a light blue (text, selection, radio) so blue text keeps 4.5:1; filled buttons, the FAB and switch tracks
// use primaryButton (#2563EB) with white content in both modes. Text is 4.5:1 or more on the ground, on a panel and on a
// selected row, outlines of fields and boxes 3:1: measure again when a value changes.
package io.cloudy.app.ui.theme

import androidx.compose.ui.graphics.Color

object CloudyTokens {
    // The ground's plain colour: also the window before the app has drawn (res/values/colors.xml: window_bg).
    val backgroundLight = Color(0xFFE8F0FC)
    val backgroundDark = Color(0xFF090E1C)

    // What opens over content (menus, sheets, dialogs, snackbars) and the bottom bar: solid.
    val popLight = Color(0xFFFCFDFF)
    val popDark = Color(0xFF172138)
    val highestLight = Color(0xFFE1E9F5)
    val highestDark = Color(0xFF26324F)

    // On the ground, see-through: panels, fields and quiet buttons (well), a pressed or filled area (fill), a chosen row.
    val panelLight = Color(0xFFFFFFFF).copy(alpha = 0.68f)
    val panelDark = Color(0xFF162038).copy(alpha = 0.64f)
    val wellLight = Color(0xFFFFFFFF).copy(alpha = 0.55f)
    val wellDark = Color(0xFF080E1E).copy(alpha = 0.40f)
    val fillLight = Color(0xFF123C8C).copy(alpha = 0.07f)
    val fillDark = Color(0xFFA0BEFF).copy(alpha = 0.11f)
    val selectedLight = Color(0xFF2563EB).copy(alpha = 0.13f)
    val selectedDark = Color(0xFF3B7BF6).copy(alpha = 0.27f)

    // A panel's edges: the bright upper one, the faint line around it, the lines between rows, and its shadow.
    val rimLight = Color(0xFFFFFFFF)
    val rimDark = Color(0xFFFFFFFF).copy(alpha = 0.15f)
    val ringLight = Color(0xFF122C60).copy(alpha = 0.07f)
    val ringDark = Color(0xFFAAC3FF).copy(alpha = 0.10f)
    val lineLight = Color(0xFF122C60).copy(alpha = 0.12f)
    val lineDark = Color(0xFFAAC3FF).copy(alpha = 0.13f)
    val shadowLight = Color(0xFF14388C).copy(alpha = 0.42f)
    val shadowDark = Color(0xFF000000)

    val textLight = Color(0xFF0F172A)
    val textDark = Color(0xFFF8FAFC)
    val textMutedLight = Color(0xFF475569)
    val textMutedDark = Color(0xFFA3B1C6)
    val controlBorderLight = Color(0xFF6B7A93)
    val controlBorderDark = Color(0xFF7486A6)

    /** Blue text, icons and marks. */
    val primaryLight = Color(0xFF1D4ED8)
    val primaryDark = Color(0xFF7DB4FF)
    /** The brand blue: filled buttons (from [primaryButtonTop] at the top), the FAB, switches. */
    val primaryButton = Color(0xFF2563EB)
    val primaryButtonTop = Color(0xFF3B7BF6)

    val successTextLight = Color(0xFF147238)
    val warningTextLight = Color(0xFF9A4508)
    val dangerTextLight = Color(0xFFB01919)
    val infoTextLight = Color(0xFF0369A1)
    val successTextDark = Color(0xFF4ADE80)
    val warningTextDark = Color(0xFFFBBF24)
    val dangerTextDark = Color(0xFFF87171)
    val infoTextDark = Color(0xFF38BDF8)
    val successFill = Color(0xFF16A34A)
    val warningFill = Color(0xFFD97706)
    val infoFill = Color(0xFF0284C7)
    val warningSoftLight = Color(0xFFFEF3C7)
    val dangerSoftLight = Color(0xFFFEE2E2)
    val infoSoftLight = Color(0xFFE0F2FE)
    val warningSoftDark = Color(0xFF3A2A0B)
    val dangerSoftDark = Color(0xFF3B1518)
    val infoSoftDark = Color(0xFF0C2A3D)

    // The coloured tiles behind menu icons: one meaning, one colour, the same in all Cloudy apps.
    val tileBackup = Color(0xFF2563EB)
    val tileTransfers = Color(0xFF4F46E5)
    val tileOffline = Color(0xFF0284C7)
    val tileServer = Color(0xFF15803D)
    val tileLock = Color(0xFF0F8A7E)
    val tileAppearance = Color(0xFFB85F06)
    /** Deleted files, storage, password, devices: everything without a colour of its own. */
    val tileOther = Color(0xFF64748B)
    /** Log out, delete account. */
    val tileDanger = Color(0xFFDC2626)
}
