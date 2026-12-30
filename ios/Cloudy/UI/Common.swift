import LinkPresentation
import SwiftUI

// MARK: - Formatting

/// Sizes count in 1024s and print as on Android and the web (`formatSize` in Common.kt and ui.js): "287 B", "180 KB",
/// "1.1 MB". One decimal below 10, none from there. `ByteCountFormatter` counted in 1000s, so the same file and the
/// same quota read differently on the iPhone.
func formatSize(_ bytes: Int64) -> String {
    let units = ["B", "KB", "MB", "GB", "TB"]
    var n = Double(bytes)
    var i = 0
    while n >= 1024 && i < units.count - 1 { n /= 1024; i += 1 }
    if i == 0 { return "\(bytes) B" }
    // Halves round up, as on Android and the web ("%.0f" alone rounds 312.5 to 312: the others say 313).
    let shown = n < 10 ? (n * 10).rounded() / 10 : n.rounded()
    return String(format: n < 10 ? "%.1f %@" : "%.0f %@", locale: Locale(identifier: "en_US_POSIX"), shown, units[i])
}

/// "Jan 20", the day without its year, and "Jan 20, 2025" for other years (in the phone's own order of day and month).
private let dayMonth: DateFormatter = {
    let f = DateFormatter()
    f.setLocalizedDateFormatFromTemplate("MMMd")
    return f
}()
private let dayMonthYear: DateFormatter = {
    let f = DateFormatter()
    f.setLocalizedDateFormatFromTemplate("MMMdyyyy")
    return f
}()

/// Short date for lists, as on the boards: "Today, 11:20", "Yesterday, 18:42", "Jan 20" this year, "Jan 20, 2025"
/// for other years.
func formatDate(_ d: Date?) -> String {
    guard let d else { return "" }
    let now = Date(), calendar = Calendar.current
    let time = d.formatted(date: .omitted, time: .shortened)
    if calendar.isDate(d, inSameDayAs: now) { return String(localized: "Today, \(time)") }
    if let y = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(d, inSameDayAs: y) {
        return String(localized: "Yesterday, \(time)")
    }
    if calendar.component(.year, from: d) == calendar.component(.year, from: now) { return dayMonth.string(from: d) }
    return dayMonthYear.string(from: d)
}

/// A day as a heading (Photos): "Today", "Yesterday", "Jan 12", "Jan 12, 2025".
func formatDay(_ d: Date) -> String {
    let now = Date(), calendar = Calendar.current
    if calendar.isDate(d, inSameDayAs: now) { return String(localized: "Today") }
    if let y = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(d, inSameDayAs: y) { return String(localized: "Yesterday") }
    if calendar.component(.year, from: d) == calendar.component(.year, from: now) { return dayMonth.string(from: d) }
    return dayMonthYear.string(from: d)
}

/// "12 items", "1 item".
func formatItems(_ n: Int) -> String {
    n == 1 ? String(localized: "1 item") : String(localized: "\(n.formatted()) items")
}

// MARK: - File types

/// Text files open in the built-in editor (the server keeps the old content as a version). Large ones only in the
/// viewer, which says so.
func isText(_ n: FileNode) -> Bool { n.bytes <= 2_000_000 && isTextType(n) }

func isTextType(_ n: FileNode) -> Bool {
    if n.isDir { return false }
    let mime = n.mime ?? ""
    if mime.hasPrefix("text/") { return true }
    let exts: Set = ["txt", "md", "markdown", "json", "xml", "yml", "yaml", "csv", "log", "ini", "conf", "cfg", "toml",
                     "sh", "py", "js", "ts", "css", "html", "htm", "swift", "kt", "java", "c", "h", "cpp", "go", "rs", "sql", "env"]
    return exts.contains(n.ext)
}

/// Colours of the initials without a picture and of favorite stars, the same as the Android app's (`TypeColor` in
/// Common.kt).
enum TypeColor {
    static let image = adaptive(0x0E9AA7)
    static let video = adaptive(0xE0457B)
    static let audio = adaptive(0x8B5CF6)
    static let pdf = adaptive(0xD93A3A)
    static let sheet = adaptive(0x1F9D55)
    static let slides = adaptive(0xE8772E)
    static let doc = adaptive(0x3B66D9)

    /// Favorite stars: the tokens' warning fill (system yellow is too pale on a white row).
    static let favorite = CloudyColor.warningFill

    /// `rgb` in light mode, lifted 40 % toward white in dark mode so glyphs keep their contrast (as on Android).
    private static func adaptive(_ rgb: Int) -> Color {
        let r = CGFloat((rgb >> 16) & 0xFF) / 255, g = CGFloat((rgb >> 8) & 0xFF) / 255, b = CGFloat(rgb & 0xFF) / 255
        return Color(UIColor { traits in
            let k: CGFloat = traits.userInterfaceStyle == .dark ? 0.4 : 0
            return UIColor(red: r + (1 - r) * k, green: g + (1 - g) * k, blue: b + (1 - b) * k, alpha: 1)
        })
    }
}

/// The kind of file, for its icon (`Resources/Assets.xcassets/FileTypes`, from Cloudy-redesign/icons/files).
enum FileKind: String {
    case folder, folderShared = "folder-shared", folderBackup = "folder-backup"
    case image, video, audio, pdf, archive, spreadsheet, presentation, document, code, text, other

    var asset: String { "file-" + rawValue }
}

private let codeExtensions: Set = ["js", "ts", "jsx", "tsx", "py", "swift", "kt", "java", "c", "h", "cpp", "go", "rs", "sh",
                                   "css", "html", "htm", "json", "xml", "yml", "yaml", "toml", "sql", "rb", "php"]

func fileKind(_ n: FileNode) -> FileKind {
    if n.isDir {
        if let backup = Backup.shared.settings.folderId, backup == n.id, Backup.shared.settings.enabled { return .folderBackup }
        // Shared by the user, or someone else's folder shared with them.
        if n.shared == true || (n.owner != nil && Session.shared.user.map { $0.id != n.owner && !$0.id.isEmpty } == true) {
            return .folderShared
        }
        return .folder
    }
    let mime = n.mime ?? ""
    switch true {
    case mime.hasPrefix("image/"): return .image
    case mime.hasPrefix("video/"): return .video
    case mime.hasPrefix("audio/"): return .audio
    case mime == "application/pdf" || n.ext == "pdf": return .pdf
    case ["zip", "gz", "tgz", "7z", "rar", "tar", "bz2", "xz"].contains(n.ext): return .archive
    case ["xls", "xlsx", "ods", "csv", "numbers", "tsv"].contains(n.ext): return .spreadsheet
    case ["ppt", "pptx", "odp", "key"].contains(n.ext): return .presentation
    case ["doc", "docx", "odt", "rtf", "pages"].contains(n.ext): return .document
    case codeExtensions.contains(n.ext): return .code
    case isText(n): return .text
    default: return .other
    }
}

/// The file's type icon (list rows): the blue folder, the red PDF page… Pictures show the server's thumbnail instead
/// when `thumbnail` is on and the server makes them (`User.thumbnails`). Grows with Dynamic Type (up to 1.4×) so it keeps up with the text.
struct TypeTile: View {
    let node: FileNode
    var size: CGFloat = 40
    var thumbnail = true
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1
    @State private var image: UIImage?
    private var serverThumbs: Bool { Session.shared.user?.thumbnails == true }

    var body: some View {
        let side = size * min(scale, 1.4)
        let kind = fileKind(node)
        ZStack {
            if let image {
                Image(uiImage: image).resizable().scaledToFill()
                    .frame(width: side, height: side)
                    .clipShape(RoundedRectangle(cornerRadius: side * 0.2, style: .continuous))
                    .transition(.opacity)
            } else {
                Image(kind.asset).resizable().scaledToFit().frame(width: side, height: side)
            }
        }
        .frame(width: side, height: side)
        // VoiceOver: a folder is announced as one; for files the name (with its extension) says enough.
        .accessibilityElement()
        .accessibilityLabel(Text("Folder"))
        .accessibilityHidden(!node.isDir)
        .task(id: thumbnail && kind == .image ? "\(node.id)|\(node.etag ?? "")|\(serverThumbs)" : "") {
            // Only the server's small thumbnail here; the whole picture is downloaded for the grid only.
            guard thumbnail, kind == .image, serverThumbs, Thumbnails.supports(node, server: true) else { image = nil; return }
            let loaded = await Thumbnails.shared.image(for: node, server: true, fullPicture: false)
            withAnimation(.easeOut(duration: 0.2)) { image = loaded }
        }
    }
}

/// Who a row's subtitle is about ("From Sarah" on Shared with you): shown as a small picture before it.
struct RowPerson {
    var name: String
    var id: String
    var avatar: String?
}

struct NodeRow: View {
    let node: FileNode
    var subtitle: String?
    var person: RowPerson? = nil
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        HStack(spacing: 14) {
            TypeTile(node: node)
            VStack(alignment: .leading, spacing: 3) {
                // The star follows the name, as on the boards.
                (Text(shownName(node.name)).foregroundStyle(Theme.text)
                 + (node.isFavorite ? Text(verbatim: " ") + Text(Image(systemName: "star.fill")).font(.footnote).foregroundStyle(TypeColor.favorite) : Text(verbatim: "")))
                    .accessibilityLabel(Text(verbatim: shownName(node.name))) // the star is said once, as the row's value
                    .lineLimit(typeSize.isAccessibilitySize ? 3 : 2)
                HStack(spacing: 5) {
                    if let person { Avatar(name: person.name, size: 16, userId: person.id, version: person.avatar) }
                    Text(subtitle ?? defaultSubtitle).font(.subheadline).foregroundStyle(Theme.textMuted)
                        .lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
                }
            }
            Spacer(minLength: 0)
            if node.sharedByMe { SharedMark().font(.caption) }
            if pinned { OfflineMark().font(.caption).transition(.motion(.scale(scale: 0.2).combined(with: .opacity))) }
        }
        .padding(.vertical, 1)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityValue(node.isFavorite ? Text("Favorite") : Text(verbatim: ""))
        .animation(.motion(.spring(duration: 0.35, bounce: 0.45)), value: node.isFavorite)
        .animation(.motion(.spring(duration: 0.35, bounce: 0.45)), value: pinned)
    }

    /// Kept on this iPhone ("Make available offline"). Only the pinned item itself is marked, not what is inside a
    /// pinned folder.
    private var pinned: Bool { Offline.shared.isPinned(node.id) }

    /// "2.4 MB · Today, 11:20"; folders "24 items · Jan 20" when the server says how many (Home), else the date.
    private var defaultSubtitle: String {
        let date = formatDate(node.modified)
        let first = node.isDir ? node.items.map(formatItems) : formatSize(node.bytes)
        return [first, date].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

/// The mark on a file or folder that is kept on this iPhone (list rows and grid tiles).
struct OfflineMark: View {
    var body: some View {
        Image(systemName: "arrow.down.circle.fill").foregroundStyle(Color.accentColor)
            .accessibilityLabel(Text("Available offline"))
    }
}

extension FileNode {
    /// A file of the user's own that they share with people or by link: it gets the shared mark. Folders have their
    /// own shared-folder icon, and others' files (Shared with me) are shared by definition.
    var sharedByMe: Bool {
        shared == true && !isDir && (owner == nil || owner == Session.shared.user?.id)
    }
}

/// The mark on a file the user shares with others (list rows and grid tiles). Shared folders have their own icon.
struct SharedMark: View {
    var body: some View {
        Image(systemName: "person.2.fill").foregroundStyle(Theme.textMuted)
            .accessibilityLabel(Text("Shared"))
    }
}

// MARK: - Reduce Motion

extension AnyTransition {
    /// `transition` (a scale or a slide), or a plain fade when the person has turned on Reduce Motion (HIG).
    static func motion(_ transition: AnyTransition) -> AnyTransition {
        UIAccessibility.isReduceMotionEnabled ? .opacity : transition
    }
}

extension Animation {
    /// `animation` (a spring or a bounce), or a short ease without overshoot when Reduce Motion is on.
    static func motion(_ animation: Animation) -> Animation {
        UIAccessibility.isReduceMotionEnabled ? .easeInOut(duration: 0.2) : animation
    }
}

// MARK: - Announcements

/// Says `text` with VoiceOver (when it is running): for results that appear away from the focused element, such as
/// "Upload finished" or "Copied".
/// A name (file, folder, person) put inside a sentence, isolated so a right-to-left name can't reorder the words around it.
func isolated(_ name: String) -> String { "\u{2068}\(shownName(name))\u{2069}" }

func announce(_ text: String) {
    guard UIAccessibility.isVoiceOverRunning else { return }
    AccessibilityNotification.Announcement(text).post()
}

// MARK: - Shared looks

extension Color {
    /// Fill for solid shapes that carry white text or glyphs (the "+" button, prominent buttons): the brand blue in
    /// both modes (the accent turns light in dark mode, where white on it would drop below 3:1).
    static let solidAccent = CloudyColor.primaryButton
}

extension View {
    /// The app's main button: a blue pill, 50 pt tall.
    func primaryButton() -> some View {
        buttonStyle(PillButton())
    }
}

// MARK: - Avatars

/// The same list as in the web, desktop and Android apps, in light and dark. White initials: 4.9:1 and more.
private let avatarColors: [Color] = [0x0B6BCB, 0x0A7884, 0x187F44, 0xB4540F, 0xC93468, 0x7C4DEB, 0xCF2F2F, 0x3B66D9].map { (hex: UInt32) in
    Color(red: Double(hex >> 16 & 0xFF) / 255, green: Double(hex >> 8 & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
}

/// A stable color per name, the same one the Android app picks (Java's String.hashCode, floor-mod).
func avatarColor(_ name: String) -> Color {
    var h: Int32 = 0
    for unit in name.utf16 { h = h &* 31 &+ Int32(unit) }
    let n = Int32(avatarColors.count)
    return avatarColors[Int(((h % n) + n) % n)]
}

/// A person as a circle: their profile picture when `userId` and `version` (the picture's version from the server) are
/// known, else white initials on the name's color. The
/// initials stay underneath, so a picture that can't load shows them. Grows with Dynamic Type like `TypeTile`.
struct Avatar: View {
    let name: String
    var size: CGFloat = 40
    var userId: String? = nil
    var version: String? = nil
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1
    @State private var picture: UIImage?

    var body: some View {
        let letters = shownName(name).split(separator: " ").prefix(2).compactMap(\.first).map(String.init).joined().uppercased()
        let color = avatarColor(name)
        let side = size * min(scale, 1.4)
        Text(letters.isEmpty ? "?" : letters)
            .font(.system(size: side * 0.38, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: side, height: side)
            .background(Circle().fill(color))
            .overlay {
                if let picture {
                    Image(uiImage: picture).resizable().scaledToFill().frame(width: side, height: side).clipShape(Circle())
                        .transition(.opacity)
                }
            }
            .accessibilityHidden(true)
            .task(id: "\(userId ?? "")|\(version ?? "")") {
                guard let userId, let version else { picture = nil; return }
                if let img = Avatars.shared.cached(userId: userId, version: version) { picture = img; return }
                let img = await Avatars.shared.image(userId: userId, version: version)
                withAnimation(.easeOut(duration: 0.2)) { picture = img }
            }
    }
}

// MARK: - Errors and prompts

extension View {
    /// Shows `error` in an alert and clears it on dismiss.
    func errorAlert(_ error: Binding<String?>) -> some View {
        alert("Something went wrong", isPresented: Binding(get: { error.wrappedValue != nil }, set: { if !$0 { error.wrappedValue = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(error.wrappedValue ?? "")
        }
        .sensoryFeedback(trigger: error.wrappedValue) { _, new in new == nil ? nil : .error }
    }

    /// A one-field alert (new folder, rename…). `onSave` gets the trimmed text.
    func textPrompt(_ title: LocalizedStringKey, isPresented: Binding<Bool>, text: Binding<String>, action: LocalizedStringKey,
                    onSave: @escaping (String) -> Void) -> some View {
        alert(title, isPresented: isPresented) {
            TextField("Name", text: text).autocorrectionDisabled()
            Button("Cancel", role: .cancel) {}
            Button(action) {
                let t = text.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines)
                if !t.isEmpty { onSave(t) }
            }
            .disabled(text.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) // an empty name did nothing, silently
        }
    }
}

// MARK: - Password fields

/// A password field with an eye button that shows or hides what was typed (same as the Android app).
/// `isFocused` mirrors the field's focus, so a screen's own `@FocusState` can move focus into it; focus stays in the
/// field when the eye is tapped. `.submitLabel` / `.onSubmit` on the view reach the field as usual.
struct PasswordField: View {
    private let title: LocalizedStringKey
    @Binding private var text: String
    private let isFocused: Binding<Bool>?
    private let contentType: UITextContentType?
    /// Shown in the empty field; the title stays the field's name for VoiceOver.
    private let prompt: Text?
    @State private var visible = PasswordField.startVisible
    @FocusState private var focused: Bool

    /// `contentType: nil` for passwords that aren't the account's (share links), so AutoFill doesn't offer it.
    init(_ title: LocalizedStringKey, text: Binding<String>, prompt: Text? = nil, isFocused: Binding<Bool>? = nil,
         contentType: UITextContentType? = .password) {
        self.title = title
        self.prompt = prompt
        self.contentType = contentType
        self._text = text
        self.isFocused = isFocused
    }

    var body: some View {
        HStack(spacing: 4) {
            Group {
                if visible { TextField(title, text: $text, prompt: prompt) } else { SecureField(title, text: $text, prompt: prompt) }
            }
            .textContentType(contentType)
            .textInputAutocapitalization(.never).autocorrectionDisabled()
            .focused($focused)
            Button {
                let refocus = focused
                visible.toggle()
                // The field is a new view now; give it the keyboard back.
                if refocus { Task { @MainActor in focused = true } }
            } label: {
                Image(systemName: visible ? "eye.slash" : "eye")
                    .foregroundStyle(Theme.textMuted)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .padding(.vertical, -8) // 44 pt tap target without making the row taller
            .padding(.trailing, -10)
            .accessibilityLabel(visible ? Text("Hide password") : Text("Show password"))
        }
        .onChange(of: isFocused?.wrappedValue ?? false, initial: true) { _, v in if v != focused { focused = v } }
        .onChange(of: focused) { _, v in if let b = isFocused, b.wrappedValue != v { b.wrappedValue = v } }
    }

    #if DEBUG
    private static let startVisible = ProcessInfo.processInfo.environment["CLOUDY_PASSWORD_VISIBLE"] != nil // screenshots
    #else
    private static let startVisible = false
    #endif
}

/// Runs an API call, putting any error into `error`.
@MainActor
func attempt(_ message: Binding<String?>, _ work: @escaping () async throws -> Void) {
    Task {
        do { try await work() } catch is CancellationError {} catch { message.wrappedValue = errorText(error) }
    }
}

extension View {
    /// A line above a list whose last refresh failed: what is on screen is from before (`nil`: nothing to say).
    func refreshProblem(_ message: String?) -> some View {
        safeAreaInset(edge: .top, spacing: 0) {
            if let message {
                Label("Not up to date: \(message)", systemImage: "exclamationmark.triangle")
                    .font(.subheadline).foregroundStyle(Theme.warningOnSoft)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 14).padding(.vertical, 10)
                    .background(CloudyColor.warningSoft, in: RoundedRectangle(cornerRadius: CloudyRadius.card, style: .continuous))
                    .padding(.horizontal, 16).padding(.vertical, 4)
                    .accessibilityElement(children: .combine)
            }
        }
    }
}

struct ErrorState: View {
    let message: String
    var retry: () -> Void

    var body: some View {
        ContentUnavailableView {
            Label("Can't load", systemImage: "wifi.exclamationmark")
        } description: {
            Text(message).foregroundStyle(Theme.textMuted)
        } actions: {
            Button("Try again", action: retry)
        }
    }
}

// MARK: - Live updates

extension View {
    /// Calls `action` when the server reports a change in one of `folders` (or in "shared with me" if `shares`),
    /// and after the live-update stream reconnected (changes may have been missed meanwhile). `any`: every change of
    /// files or shares. `recent`: also when the person opened a file on another device (Recent changed, nothing else).
    func onLiveChange(folders: Set<Int64> = [], shares: Bool = false, any: Bool = false, recent: Bool = false,
                      _ action: @escaping () -> Void) -> some View {
        onReceive(NotificationCenter.default.publisher(for: .cloudyChange)) { note in
            guard let ev = note.object as? ChangeEvent else { return }
            if ev.onlyRecent { if recent { action() }; return }
            if any || (shares && ev.shares == true) || !(folders.isDisjoint(with: ev.folders ?? [])) { action() }
        }
        .onReceive(NotificationCenter.default.publisher(for: .cloudyResync)) { _ in action() }
    }

    /// `onLiveChange(any: true)` for a tab's first screen: acts only while it is on screen. A change while it is hidden
    /// (another tab, or a screen pushed on top) makes it stale, and it acts once when it shows again.
    func onLiveChangeWhileVisible(recent: Bool = false, _ action: @escaping () -> Void) -> some View {
        modifier(VisibleLiveChange(recent: recent, action: action))
    }
}

private struct VisibleLiveChange: ViewModifier {
    let recent: Bool
    let action: () -> Void
    @State private var visible = false
    @State private var stale = false

    func body(content: Content) -> some View {
        content
            .onLiveChange(any: true, recent: recent) { if visible { action() } else { stale = true } }
            .onAppear {
                visible = true
                if stale { stale = false; action() }
            }
            .onDisappear { visible = false }
    }
}

// MARK: - Sharing files with other apps

/// A file or text that can be handed to the share sheet.
struct ShareItem: Identifiable {
    let id = UUID()
    let items: [Any]
}

struct ActivityView: UIViewControllerRepresentable {
    let items: [Any]
    /// The head of iOS's share sheet shows a file's name as it is: one that disguises itself comes with its shown name.
    static func item(_ item: Any) -> Any {
        guard let url = item as? URL, url.isFileURL, shownName(url.lastPathComponent) != url.lastPathComponent else { return item }
        return NamedFile(url)
    }

    private final class NamedFile: NSObject, UIActivityItemSource {
        let url: URL
        init(_ url: URL) { self.url = url }
        func activityViewControllerPlaceholderItem(_ controller: UIActivityViewController) -> Any { url }
        func activityViewController(_ controller: UIActivityViewController, itemForActivityType type: UIActivity.ActivityType?) -> Any? { url }
        func activityViewControllerLinkMetadata(_ controller: UIActivityViewController) -> LPLinkMetadata? {
            let about = LPLinkMetadata()
            about.title = shownName(url.lastPathComponent) // (no originalURL: the sheet writes that file's name under it)
            about.iconProvider = UIDocumentInteractionController(url: url).icons.last.map { NSItemProvider(object: $0) }
            return about
        }
    }

    func makeUIViewController(context: Context) -> UIActivityViewController { UIActivityViewController(activityItems: items.map(Self.item), applicationActivities: nil) }
    func updateUIViewController(_ vc: UIActivityViewController, context: Context) {}
}

extension View {
    /// A picker as segments, or as a menu at accessibility text sizes, where three segments would cut their
    /// labels off. (`.dynamicTypeSize(...)` does not reach the segmented control's own text.)
    func segmentedOrMenu() -> some View { modifier(SegmentedOrMenu()) }
}

private struct SegmentedOrMenu: ViewModifier {
    @Environment(\.dynamicTypeSize) private var size

    func body(content: Content) -> some View {
        if size.isAccessibilitySize {
            content.pickerStyle(.menu)
        } else {
            content.pickerStyle(.segmented)
        }
    }
}
