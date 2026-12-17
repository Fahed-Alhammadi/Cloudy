// The brand's colours (desktop/src/ui/tokens.css, light and dark) and the small pieces every page uses: cards,
// state and file-type icons, profile pictures, chips. The logo and brand colours are used exactly as they are.
import AppKit
import SwiftUI

extension Color {
    /// A colour with a light and a dark value (follows the window's appearance, so Cloudy's own theme switch too).
    init(light: UInt32, dark: UInt32) {
        self.init(nsColor: NSColor(name: nil) { appearance in
            let hex = appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? dark : light
            return NSColor(srgbRed: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255,
                           blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
        })
    }
    init(hex: UInt32) { self.init(light: hex, dark: hex) }
}

enum Theme {
    static let background = Color(light: 0xF8FAFC, dark: 0x0B1120)
    static let surface = Color(light: 0xFFFFFF, dark: 0x151D2E)
    static let elevated = Color(light: 0xF1F5F9, dark: 0x202B3D)
    static let text = Color(light: 0x0F172A, dark: 0xF8FAFC)
    static let muted = Color(light: 0x475569, dark: 0x94A3B8)
    static let subtle = Color(light: 0x64748B, dark: 0x7C8BA1)
    static let border = Color(light: 0xE2E8F0, dark: 0x293449)
    static let primary = Color(light: 0x2563EB, dark: 0x60A5FA)
    static let primaryButton = Color(hex: 0x2563EB)
    static let selected = Color(light: 0xDBEAFE, dark: 0x1C3053)
    static let success = Color(light: 0x15803D, dark: 0x4ADE80)
    static let warning = Color(light: 0xB45309, dark: 0xFBBF24)
    static let danger = Color(light: 0xB91C1C, dark: 0xF87171)
    static let info = Color(light: 0x0369A1, dark: 0x38BDF8)
    static let successSoft = Color(light: 0xDCFCE7, dark: 0x11321F)
    static let warningSoft = Color(light: 0xFEF3C7, dark: 0x3A2A0B)
    static let dangerSoft = Color(light: 0xFEE2E2, dark: 0x3B1518)
    static let infoSoft = Color(light: 0xE0F2FE, dark: 0x0C2A3D)
    /// The About panel: the brand's ink, the same in both themes.
    static let brandInk = Color(hex: 0x0B1120)
    static let versionPill = Color(hex: 0x93C5FD)
}

// MARK: - cards and sections

struct Card<Content: View>: View {
    var padding: CGFloat = 16
    /// Takes the whole height it is given (cards side by side).
    var fill = false
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 0) { content }
            .padding(padding)
            .frame(maxWidth: .infinity, maxHeight: fill ? .infinity : nil, alignment: .topLeading)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.border))
    }
}

/// A card's title line with an optional link on the right.
struct CardHeader: View {
    let title: String
    var link: String?
    var action: (() -> Void)?
    var body: some View {
        HStack {
            Text(title).font(.headline)
            Spacer()
            if let link, let action {
                Button(action: action) { HStack(spacing: 2) { Text(link); Image(systemName: "chevron.right").imageScale(.small) } }
                    .buttonStyle(.link)
            }
        }
        .padding(.bottom, 8)
    }
}

/// The page's title with its buttons.
struct PageHeader<Actions: View>: View {
    let title: String
    var subtitle: String?
    @ViewBuilder var actions: Actions
    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.system(size: 24, weight: .bold))
                if let subtitle { Text(subtitle).foregroundStyle(Theme.muted) }
            }
            Spacer(minLength: 12)
            HStack(spacing: 8) { actions }
        }
    }
}

extension PageHeader where Actions == EmptyView {
    init(title: String, subtitle: String? = nil) {
        self.init(title: title, subtitle: subtitle) { EmptyView() }
    }
}

/// A scrolling page with the usual margins.
struct Page<Content: View>: View {
    var maxWidth: CGFloat = 980
    @ViewBuilder var content: Content
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) { content }
                .frame(maxWidth: maxWidth, alignment: .leading)
                .padding(24)
                .frame(maxWidth: .infinity, alignment: .center)
        }
        .background(Theme.background)
    }
}

// MARK: - icons

/// A sync state icon: synced, syncing, paused, failed, conflict, online-only.
struct SyncIcon: View {
    let name: String
    var size: CGFloat = 16
    var body: some View {
        Image("st-\(name)").resizable().frame(width: size, height: size).accessibilityHidden(true)
    }
}

/// The coloured file-type icon for a name (`dir`: a folder). The same groups as the web app and the phone apps.
struct FileIcon: View {
    let name: String
    var dir = false
    var size: CGFloat = 28
    var body: some View {
        Image("ft-\(FileIcon.kind(name, dir: dir))").resizable().aspectRatio(contentMode: .fit)
            .frame(width: size, height: size).accessibilityHidden(true)
    }

    private static let groups: [(String, Set<String>)] = [
        ("image", ["jpg", "jpeg", "png", "gif", "webp", "heic", "heif", "bmp", "tif", "tiff", "svg", "avif", "raw", "dng", "cr2", "nef", "arw"]),
        ("video", ["mp4", "mov", "m4v", "avi", "mkv", "webm", "wmv", "3gp", "mts"]),
        ("audio", ["mp3", "m4a", "aac", "wav", "flac", "ogg", "opus", "aiff", "wma"]),
        ("archive", ["zip", "tar", "gz", "tgz", "7z", "rar", "bz2", "xz", "dmg", "iso"]),
        ("spreadsheet", ["xls", "xlsx", "ods", "csv", "numbers"]),
        ("presentation", ["ppt", "pptx", "odp", "key"]),
        ("document", ["doc", "docx", "odt", "rtf", "pages"]),
        ("code", ["js", "mjs", "ts", "tsx", "jsx", "py", "rb", "go", "rs", "java", "kt", "swift", "c", "h", "cpp", "cs", "php", "sh", "css", "html", "sql", "yml", "yaml", "json", "xml"]),
        ("text", ["txt", "md", "markdown", "log", "ini", "cfg", "conf", "toml"]),
    ]

    static func kind(_ name: String, dir: Bool) -> String {
        if dir { return "folder" }
        let ext = (name as NSString).pathExtension.lowercased()
        if ext == "pdf" { return "pdf" }
        return groups.first { $0.1.contains(ext) }?.0 ?? "other"
    }
}

/// An account's picture, else its initials on the colour every Cloudy app gives that name.
struct Avatar: View {
    let account: Account
    var size: CGFloat = 32
    private static let colors: [UInt32] = [0x0B6BCB, 0x0E9AA7, 0x1F9D55, 0xE8772E, 0xE0457B, 0x8B5CF6, 0xD93A3A, 0x3B66D9]

    var body: some View {
        Group {
            if let image = Avatar.image(account.avatar) {
                Image(nsImage: image).resizable().aspectRatio(contentMode: .fill)
            } else {
                ZStack {
                    Color(hex: Avatar.color(account.name))
                    Text(Avatar.initials(account.name)).font(.system(size: size * 0.4, weight: .semibold)).foregroundStyle(.white)
                }
            }
        }
        .frame(width: size, height: size)
        .clipShape(Circle())
        .accessibilityHidden(true)
    }

    /// Java's String.hashCode, as the web app and the phones do it.
    static func color(_ name: String) -> UInt32 {
        var hash: Int32 = 0
        for u in name.utf16 { hash = hash &* 31 &+ Int32(u) }
        let i = ((Int(hash) % 8) + 8) % 8
        return colors[i]
    }

    static func initials(_ name: String) -> String {
        let parts = name.split(whereSeparator: \.isWhitespace).prefix(2).compactMap(\.first)
        let s = String(parts).uppercased()
        return s.isEmpty ? "?" : s
    }

    nonisolated(unsafe) private static var cache: [String: NSImage] = [:]
    static func image(_ dataURL: String?) -> NSImage? {
        guard let dataURL, let comma = dataURL.firstIndex(of: ",") else { return nil }
        if let hit = cache[dataURL] { return hit }
        guard let data = Data(base64Encoded: String(dataURL[dataURL.index(after: comma)...])), let img = NSImage(data: data) else {
            return nil
        }
        if cache.count > 16 { cache.removeAll() }
        cache[dataURL] = img
        return img
    }
}

/// A small rounded label ("Up to date", "Newer").
struct Chip: View {
    enum Tone { case success, info, warning, danger, neutral }
    let text: String
    var tone: Tone = .neutral
    var symbol: String?
    var body: some View {
        HStack(spacing: 4) {
            if let symbol { Image(systemName: symbol).imageScale(.small) }
            Text(text).lineLimit(1)
        }
        .font(.caption.weight(.medium))
        .padding(.horizontal, 8).padding(.vertical, 3)
        .foregroundStyle(fg)
        .background(bg, in: Capsule())
    }
    private var fg: Color {
        switch tone { case .success: Theme.success; case .info: Theme.info; case .warning: Theme.warning; case .danger: Theme.danger; case .neutral: Theme.muted }
    }
    private var bg: Color {
        switch tone { case .success: Theme.successSoft; case .info: Theme.infoSoft; case .warning: Theme.warningSoft; case .danger: Theme.dangerSoft; case .neutral: Theme.elevated }
    }
}

/// Two lines: a name in bold, a detail under it.
struct TwoLines: View {
    let title: String
    let detail: String
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).fontWeight(.medium).lineLimit(1).truncationMode(.middle)
            if !detail.isEmpty { Text(detail).font(.caption).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.middle) }
        }
    }
}

/// A progress bar in the brand colour.
struct Bar: View {
    let value: Double
    var body: some View {
        GeometryReader { g in
            ZStack(alignment: .leading) {
                Capsule().fill(Theme.elevated)
                Capsule().fill(Theme.primaryButton).frame(width: max(0, min(1, value)) * g.size.width)
            }
        }
        .frame(height: 6)
        .accessibilityElement()
        .accessibilityValue("\(Int((value * 100).rounded())) percent")
    }
}
