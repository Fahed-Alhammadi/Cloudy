// Generated from tokens.json by tools/build_tokens.py — do not edit by hand.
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
    static let background = Color(light: 0xF8FAFC, dark: 0x0B1120)
    static let surface = Color(light: 0xFFFFFF, dark: 0x151D2E)
    static let elevated = Color(light: 0xF1F5F9, dark: 0x202B3D)
    static let text = Color(light: 0x0F172A, dark: 0xF8FAFC)
    static let textMuted = Color(light: 0x475569, dark: 0x94A3B8)
    static let textSubtle = Color(light: 0x64748B, dark: 0x7C8BA1)
    static let border = Color(light: 0xE2E8F0, dark: 0x293449)
    static let borderStrong = Color(light: 0xCBD5E1, dark: 0x3A475E)
    static let primary = Color(light: 0x2563EB, dark: 0x60A5FA)
    static let primaryHover = Color(light: 0x1D4ED8, dark: 0x93C5FD)
    static let primaryPressed = Color(light: 0x1E40AF, dark: 0x3B82F6)
    static let onPrimary = Color(light: 0xFFFFFF, dark: 0xFFFFFF)
    static let selected = Color(light: 0xDBEAFE, dark: 0x1C3053)
    static let focusRing = Color(light: 0x2563EB, dark: 0x60A5FA)
    static let successText = Color(light: 0x15803D, dark: 0x4ADE80)
    static let warningText = Color(light: 0xB45309, dark: 0xFBBF24)
    static let dangerText = Color(light: 0xB91C1C, dark: 0xF87171)
    static let infoText = Color(light: 0x0369A1, dark: 0x38BDF8)
    static let successFill = Color(light: 0x16A34A, dark: 0x16A34A)
    static let warningFill = Color(light: 0xD97706, dark: 0xD97706)
    static let dangerFill = Color(light: 0xDC2626, dark: 0xDC2626)
    static let infoFill = Color(light: 0x0284C7, dark: 0x0284C7)
    static let successSoft = Color(light: 0xDCFCE7, dark: 0x11321F)
    static let warningSoft = Color(light: 0xFEF3C7, dark: 0x3A2A0B)
    static let dangerSoft = Color(light: 0xFEE2E2, dark: 0x3B1518)
    static let infoSoft = Color(light: 0xE0F2FE, dark: 0x0C2A3D)
    static let controlBorder = Color(light: 0x8592A6, dark: 0x6B7A93)
    static let onSelected = Color(light: 0x1D4ED8, dark: 0x60A5FA)
    static let primaryButton = Color(light: 0x2563EB, dark: 0x2563EB)
    static let primaryButtonHover = Color(light: 0x1D4ED8, dark: 0x1D4ED8)
    static let primaryButtonPressed = Color(light: 0x1E40AF, dark: 0x1E40AF)
    static let toast = Color(light: 0x0F172A, dark: 0x202B3D)
}

enum CloudyFileColor {
    static let folder = Color(hex: 0x3B82F6)
    static let folderBack = Color(hex: 0x2563EB)
    static let pdf = Color(hex: 0xDC2626)
    static let document = Color(hex: 0x2563EB)
    static let spreadsheet = Color(hex: 0x16A34A)
    static let presentation = Color(hex: 0xEA580C)
    static let archive = Color(hex: 0xB45309)
    static let image = Color(hex: 0x9333EA)
    static let video = Color(hex: 0xDB2777)
    static let audio = Color(hex: 0x0D9488)
    static let text = Color(hex: 0x475569)
    static let code = Color(hex: 0x4F46E5)
    static let other = Color(hex: 0x64748B)
}

enum CloudySpace {
    static let s1: CGFloat = 4
    static let s2: CGFloat = 8
    static let s3: CGFloat = 12
    static let s4: CGFloat = 16
    static let s5: CGFloat = 20
    static let s6: CGFloat = 24
    static let s8: CGFloat = 32
    static let s10: CGFloat = 40
    static let s12: CGFloat = 48
}

enum CloudyRadius {
    static let control: CGFloat = 8
    static let card: CGFloat = 12
    static let sheet: CGFloat = 16
}
