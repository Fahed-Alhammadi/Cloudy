// The design tokens this app uses (from the shared token set of the 2026-12 redesign).
// Colours adapt to light/dark through UIColor(dynamicProvider:). Typography: system font + Dynamic Type.
import SwiftUI

extension Color {
    fileprivate init(hex: UInt32) {
        self.init(.sRGB, red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255,
                  blue: Double(hex & 0xFF) / 255, opacity: 1)
    }
    fileprivate init(light: UInt32, dark: UInt32) {
        self.init(UIColor { $0.userInterfaceStyle == .dark ? UIColor(Color(hex: dark)) : UIColor(Color(hex: light)) })
    }
}

enum CloudyColor {
    static let elevated = Color(light: 0xF1F5F9, dark: 0x202B3D)
    static let text = Color(light: 0x0F172A, dark: 0xF8FAFC)
    static let textMuted = Color(light: 0x475569, dark: 0x94A3B8)
    static let textSubtle = Color(light: 0x64748B, dark: 0x7C8BA1)
    static let primary = Color(light: 0x2563EB, dark: 0x60A5FA)
    static let selected = Color(light: 0xDBEAFE, dark: 0x1C3053)
    static let successText = Color(light: 0x15803D, dark: 0x4ADE80)
    static let warningText = Color(light: 0xB45309, dark: 0xFBBF24)
    static let dangerText = Color(light: 0xB91C1C, dark: 0xF87171)
    static let successFill = Color(light: 0x16A34A, dark: 0x16A34A)
    static let warningFill = Color(light: 0xD97706, dark: 0xD97706)
    static let dangerFill = Color(light: 0xDC2626, dark: 0xDC2626)
    static let warningSoft = Color(light: 0xFEF3C7, dark: 0x3A2A0B)
    static let controlBorder = Color(light: 0x8592A6, dark: 0x6B7A93)
    static let primaryButton = Color(light: 0x2563EB, dark: 0x2563EB)
}

enum CloudyRadius {
    static let card: CGFloat = 12
}
