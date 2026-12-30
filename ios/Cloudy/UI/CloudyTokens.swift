// The design tokens this app uses (from the shared token set of the 2026-12 redesign, the glass look of 2026-12-29).
// Colours adapt to light/dark and to Increase Contrast through UIColor(dynamicProvider:). Typography: system font +
// Dynamic Type. Also in the share and Files extensions.
import SwiftUI

extension Color {
    /// `alpha`: light, dark. `strong`: the light and dark colour with Increase Contrast (opaque).
    init(light: UInt32, dark: UInt32, alpha: (light: Double, dark: Double) = (1, 1), strong: (light: UInt32, dark: UInt32)? = nil) {
        self.init(uiColor: UIColor { traits in
            let isDark = traits.userInterfaceStyle == .dark
            if let strong, traits.accessibilityContrast == .high { return .rgb(isDark ? strong.dark : strong.light) }
            return .rgb(isDark ? dark : light, alpha: isDark ? alpha.dark : alpha.light)
        })
    }
}

extension UIColor {
    static func rgb(_ hex: UInt32, alpha: CGFloat = 1) -> UIColor {
        UIColor(red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: alpha)
    }
}

enum CloudyColor {
    static let text = Color(light: 0x0F172A, dark: 0xF8FAFC, strong: (0x000000, 0xFFFFFF))
    static let textMuted = Color(light: 0x475569, dark: 0xA3B1C6, strong: (0x1E293B, 0xDCE5F2))
    static let textSubtle = Color(light: 0x5B6B82, dark: 0x8C9BB3, strong: (0x334155, 0xC3CFE0))
    static let primary = Color(light: 0x2563EB, dark: 0x60A5FA)
    static let selected = Color(light: 0xDBEAFE, dark: 0x233C6B)
    static let successText = Color(light: 0x15803D, dark: 0x4ADE80)
    static let warningText = Color(light: 0xB45309, dark: 0xFBBF24)
    static let dangerText = Color(light: 0xB91C1C, dark: 0xF87171)
    static let successFill = Color(light: 0x16A34A, dark: 0x16A34A)
    static let warningFill = Color(light: 0xD97706, dark: 0xD97706)
    static let dangerFill = Color(light: 0xDC2626, dark: 0xDC2626)
    static let warningSoft = Color(light: 0xFEF3C7, dark: 0x3A2A0B)
    static let controlBorder = Color(light: 0x65748C, dark: 0x7486A6)
    static let primaryButton = Color(light: 0x2563EB, dark: 0x2563EB)

    // Glass: a panel on the ground, the same when nothing may show through, its edges, and what opens over content.
    static let panel = Color(light: 0xFFFFFF, dark: 0x162038, alpha: (0.68, 0.64))
    /// A list's panel. Lighter in dark mode: iOS cuts its corners, so it can't have the edge that sets the others off.
    static let row = Color(light: 0xFFFFFF, dark: 0x22304F, alpha: (0.68, 0.58))
    static let panelSolid = Color(light: 0xFCFDFF, dark: 0x172138)
    static let edge = Color(light: 0x122C60, dark: 0xAAC3FF, alpha: (0.08, 0.10), strong: (0x64748B, 0x8C9BB3))
    static let rim = Color(light: 0xFFFFFF, dark: 0xFFFFFF, alpha: (1, 0.16))
    static let line = Color(light: 0x122C60, dark: 0xAAC3FF, alpha: (0.14, 0.15), strong: (0x64748B, 0x8C9BB3))
    static let selection = Color(light: 0x2563EB, dark: 0x3B7BF6, alpha: (0.13, 0.24))
    static let sheet = Color(light: 0xEEF3FB, dark: 0x121A2D)
    static let sheetCell = Color(light: 0xFFFFFF, dark: 0x1D2842)
}

enum CloudyRadius {
    static let card: CGFloat = 16
    static let panel: CGFloat = 22
}
