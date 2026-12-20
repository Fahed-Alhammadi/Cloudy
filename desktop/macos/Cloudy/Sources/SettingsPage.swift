// Settings, for Cloudy on this computer (all accounts): General (startup, theme, notifications, Finder, updates),
// Sync (speed limits, ignore rules) and About (global rule §11: brand panel, Support, Project, Legal, footer).
import AppKit
import SwiftUI

struct SettingsPage: View {
    @Bindable var model: AppModel

    var body: some View {
        Page(maxWidth: model.tab == .about ? 640 : 980) {
            PageHeader(title: "Settings", subtitle: "For Cloudy on this computer, all accounts.") {
                Picker("Settings", selection: Binding(get: { model.tab }, set: { model.tab = $0; model.legal = nil })) {
                    Text("General").tag(SettingsTab.general)
                    Text("Sync").tag(SettingsTab.sync)
                    Text("About").tag(SettingsTab.about)
                }
                .pickerStyle(.segmented).labelsHidden().fixedSize()
            }
            if let s = model.state {
                switch model.tab {
                case .general: GeneralTab(model: model, s: s)
                case .sync: SyncTab(model: model, s: s)
                case .about:
                    if let key = model.legal { LegalPage(model: model, key: key) } else { AboutTab(model: model, s: s) }
                }
            }
        }
    }
}

/// A titled group of settings rows.
struct Group2<Content: View>: View {
    let title: String
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.headline)
            Card(padding: 0) { content }
        }
    }
}

struct SwitchRow: View {
    let title: String
    var sub: String?
    let on: Bool
    var disabled = false
    let set: @MainActor @Sendable (Bool) -> Void
    var body: some View {
        Toggle(isOn: Binding(get: { on }, set: set)) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).fontWeight(.medium).fixedSize(horizontal: false, vertical: true)
                if let sub { Text(sub).font(.caption).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .toggleStyle(.switch)
        .disabled(disabled)
        .padding(.horizontal, 16).padding(.vertical, 12)
    }
}

struct GeneralTab: View {
    let model: AppModel
    let s: AppState

    var body: some View {
        HStack(alignment: .top, spacing: 20) {
            VStack(alignment: .leading, spacing: 20) {
                Group2(title: "Startup") {
                    SwitchRow(title: "Start Cloudy when I log in", sub: "Cloudy waits 15 seconds after you log in, then starts syncing.",
                              on: s.openAtLogin) { model.send("setOpenAtLogin", $0) }
                }
                Group2(title: "Appearance") {
                    // Label above the picker: side by side, the narrow column squeezed the note to one word a line.
                    VStack(alignment: .leading, spacing: 10) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Theme").fontWeight(.medium)
                            Text("System follows your Mac.").font(.caption).foregroundStyle(Theme.muted)
                        }
                        Picker("Theme", selection: Binding(get: { s.theme }, set: { model.send("setTheme", $0) })) {
                            Label("Light", systemImage: "sun.max").tag("light")
                            Label("Dark", systemImage: "moon").tag("dark")
                            Label("System", systemImage: "desktopcomputer").tag("system")
                        }
                        .pickerStyle(.segmented).labelsHidden()
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 16).padding(.vertical, 12)
                }
                Group2(title: "Notifications") {
                    SwitchRow(title: "When syncing stops", sub: "Signed out, sync folder not found, server not reachable for a while.",
                              on: s.notify.stopped) { model.send("setNotify", "stopped", $0) }
                    Divider()
                    SwitchRow(title: "When a file is edited in two places", sub: "Both copies are always kept; this only tells you.",
                              on: s.notify.conflict) { model.send("setNotify", "conflict", $0) }
                    Divider()
                    SwitchRow(title: "When an update is ready", on: s.notify.update) { model.send("setNotify", "update", $0) }
                }
            }
            VStack(alignment: .leading, spacing: 20) {
                if let b = s.badges, b.where == "finder", b.state != "missing" {
                    Group2(title: "Finder") {
                        SwitchRow(title: "Show sync status in Finder",
                                  sub: "A green tick on synced items, blue arrows while they sync, and a red mark on items that could not be synced.",
                                  on: b.state == "on") { model.send("setBadges", $0) }
                    }
                }
                Group2(title: "Updates") {
                    UpdateRow(model: model, s: s)
                    Divider()
                    SwitchRow(title: "Look for a new version once a day and download it",
                              sub: "Cloudy asks before it restarts. Updates come from GitHub and are checked before they install.",
                              on: s.autoUpdate) { model.send("setAutoUpdate", $0) }
                }
            }
        }
    }
}

struct UpdateRow: View {
    let model: AppModel
    let s: AppState
    @ObservedObject private var updater = Updater.shared
    var body: some View {
        // Sparkle reports to the shell itself (the core's copy of this state is only read when it sends an update).
        let u = updater.state
        let version = "Version \(s.version)"
        let checked = u?.checkedAt.map { "checked \(Fmt.when($0).lowercased())" }
        let (icon, title, sub): (String?, String, String?) = switch u?.state {
        case nil: (nil, version, "This development build does not update itself.")
        case "checking": ("syncing", "Checking for updates…", version)
        case "none": ("synced", "Cloudy is up to date", [version, checked].compactMap { $0 }.joined(separator: " · "))
        case "downloading": ("syncing", "Downloading Cloudy \(u?.version ?? "")…", u?.percent.map { "\($0)% downloaded" })
        case "ready": ("synced", "Cloudy \(u?.version ?? "") is ready to install", "It installs when Cloudy restarts.")
        case "error": ("failed", "Could not check for updates", u?.message)
        default: (nil, version, nil)
        }
        HStack(spacing: 10) {
            if let icon { SyncIcon(name: icon, size: 18) }
            VStack(alignment: .leading, spacing: 2) {
                Text(title).fontWeight(.medium)
                if let sub, !sub.isEmpty { Text(sub).font(.caption).foregroundStyle(Theme.muted) }
            }
            Spacer()
            if u?.state == "ready" {
                Button("Restart and update") { model.send("installUpdate") }.buttonStyle(.borderedProminent)
            } else if u != nil {
                Button("Check for updates") { model.send("checkUpdates") }.disabled(["checking", "downloading"].contains(u?.state ?? ""))
            }
        }
        .controlSize(.small)
        .padding(.horizontal, 16).padding(.vertical, 12)
    }
}

struct SyncTab: View {
    let model: AppModel
    let s: AppState
    @State private var rule = ""
    @State private var ruleError: String?

    private static let builtIn: [(String, String?)] = [
        (".DS_Store", nil), ("._*", nil), ("Thumbs.db", nil), ("desktop.ini", nil), (".directory", nil),
        ("~$*", "Office lock files"), (".~lock.*#", nil), ("*.swp", nil), (".cloudy-tmp-*", nil),
    ]

    var body: some View {
        HStack(alignment: .top, spacing: 20) {
            VStack(alignment: .leading, spacing: 20) {
                Group2(title: "Bandwidth") {
                    SpeedRow(model: model, which: "up", title: "Limit upload speed", v: s.speed.up)
                    Divider()
                    SpeedRow(model: model, which: "down", title: "Limit download speed", v: s.speed.down)
                }
                Group2(title: "Network") {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Proxy").fontWeight(.medium)
                            Text("Cloudy uses this computer’s proxy settings.").font(.caption).foregroundStyle(Theme.muted)
                        }
                        Spacer()
                        if s.proxySettings {
                            Button { model.send("openNetworkSettings") } label: { Label("Network Settings", systemImage: "arrow.up.right") }
                                .controlSize(.small)
                        }
                    }
                    .padding(.horizontal, 16).padding(.vertical, 12)
                }
            }
            Group2(title: "Ignore rules") {
                VStack(alignment: .leading, spacing: 14) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Never synced").fontWeight(.medium)
                        Text("Built in, for every account.").font(.caption).foregroundStyle(Theme.muted)
                        FlowTags(items: Self.builtIn.map { b in b.1.map { n in "\(b.0) (\(n))" } ?? b.0 })
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Your rules").fontWeight(.medium)
                        Text("Names or patterns, for every account: * is any text, ? one character, a trailing / means a folder.")
                            .font(.caption).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
                        if s.ignore.isEmpty {
                            Text("No rules of your own yet.").font(.callout).foregroundStyle(Theme.muted)
                        } else {
                            ForEach(s.ignore, id: \.self) { r in
                                HStack {
                                    Text(r).font(.callout.monospaced())
                                    Spacer()
                                    Text(count(r)).font(.caption).foregroundStyle(Theme.muted)
                                    Button { model.send("removeIgnore", r) } label: { Image(systemName: "xmark") }
                                        .buttonStyle(.borderless).help("Remove").accessibilityLabel("Remove \(r)")
                                }
                                .padding(8)
                                .background(Theme.elevated.opacity(0.6), in: RoundedRectangle(cornerRadius: 8))
                            }
                        }
                        HStack {
                            TextField("Add a name or pattern, like *.log", text: $rule).textFieldStyle(.roundedBorder)
                                .onSubmit { Task { await add() } }
                                .onChange(of: rule) { ruleError = nil }
                            Button("Add") { Task { await add() } }.disabled(rule.trimmingCharacters(in: .whitespaces).isEmpty)
                        }
                        if let ruleError { Text(ruleError).font(.caption).foregroundStyle(Theme.danger) }
                    }
                    Text("Ignored items stay where they are: they are not uploaded or downloaded, and nothing already on the server or on this computer is deleted.")
                        .font(.caption).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
                }
                .padding(16)
            }
        }
        .task {
            while !Task.isCancelled {
                await model.loadIgnoreCounts()
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }

    private func count(_ r: String) -> String {
        guard let counts = model.ignoreCounts else { return "" }
        guard let n = counts[r], n.items > 0 || n.dirs > 0 else { return "Nothing here now" }
        return [n.dirs > 0 ? Fmt.plural(n.dirs, "{count} folder", "{count} folders") : nil,
                n.items > 0 ? Fmt.plural(n.items, "{count} item", "{count} items") : nil].compactMap { $0 }.joined(separator: " · ")
    }

    private func add() async {
        let text = rule.trimmingCharacters(in: .whitespaces)
        guard !text.isEmpty else { return }
        do {
            if let e = model.errorOf(try await model.call("addIgnore", text)) { ruleError = e } else { rule = ""; await model.loadIgnoreCounts() }
        } catch { ruleError = error.localizedDescription }
    }
}

struct SpeedRow: View {
    let model: AppModel
    let which: String
    let title: String
    let v: AppState.SpeedLimit?
    @State private var text = ""
    @FocusState private var focused: Bool

    var body: some View {
        let on = v?.on ?? false
        let mbps = v?.mbps ?? (which == "up" ? 2 : 10)
        // The switch on the title's line, the number under it while the limit is on: side by side, the narrow column
        // broke the title over three lines and "MB/s" over two.
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).fontWeight(.medium)
                    Text(on ? "Applies to all accounts." : "No limit").font(.caption).foregroundStyle(Theme.muted)
                }
                Spacer(minLength: 8)
                Toggle(title, isOn: Binding(get: { on }, set: { model.send("setSpeed", which, ["on": $0, "mbps": mbps]) }))
                    .toggleStyle(.switch).labelsHidden()
            }
            if on {
                HStack(spacing: 6) {
                    TextField("—", text: $text).textFieldStyle(.roundedBorder).frame(width: 72).multilineTextAlignment(.trailing)
                        .focused($focused)
                        .onSubmit { save(mbps) }
                        // Saved when the field is left too (clicking elsewhere used to keep an unsaved number on show).
                        .onChange(of: focused) { if !focused { save(mbps) } }
                        .accessibilityLabel("\(title) in megabytes per second")
                    Text("MB/s").font(.caption).foregroundStyle(Theme.muted).fixedSize()
                }
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .onAppear { text = on ? Self.number(mbps) : "" }
        .onChange(of: v) { text = (v?.on ?? false) ? Self.number(v?.mbps ?? mbps) : "" }
    }

    private func save(_ old: Double) {
        guard let n = Double(text.replacingOccurrences(of: ",", with: ".")), n >= 0.1, n <= 1000 else { text = Self.number(old); return }
        model.send("setSpeed", which, ["on": true, "mbps": n])
    }

    static func number(_ d: Double) -> String { d == d.rounded() ? String(Int(d)) : String(d) }
}

/// Small code tags that wrap.
struct FlowTags: View {
    let items: [String]
    var body: some View {
        FlowLayout(spacing: 6) {
            ForEach(items, id: \.self) { t in
                Text(t).font(.caption.monospaced()).padding(.horizontal, 6).padding(.vertical, 3)
                    .background(Theme.elevated, in: RoundedRectangle(cornerRadius: 6))
            }
        }
    }
}

struct FlowLayout: Layout {
    var spacing: CGFloat = 6
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? 400
        var x: CGFloat = 0, y: CGFloat = 0, line: CGFloat = 0, widest: CGFloat = 0
        for v in subviews {
            let s = v.sizeThatFits(.unspecified)
            if x > 0 && x + s.width > width { x = 0; y += line + spacing; line = 0 }
            x += s.width + spacing
            widest = max(widest, x)
            line = max(line, s.height)
        }
        return CGSize(width: min(width, widest), height: y + line)
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, line: CGFloat = 0
        for v in subviews {
            let s = v.sizeThatFits(.unspecified)
            if x > bounds.minX && x + s.width > bounds.maxX { x = bounds.minX; y += line + spacing; line = 0 }
            v.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(s))
            x += s.width + spacing
            line = max(line, s.height)
        }
    }
}

// MARK: - About (global rule §11)

struct AboutTab: View {
    let model: AppModel
    let s: AppState
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            ZStack {
                Theme.brandInk
                CloudMotif()
                VStack(spacing: 10) {
                    Image("AppTile").resizable().frame(width: 56, height: 56).clipShape(RoundedRectangle(cornerRadius: 13))
                    Text("Cloudy").font(.system(size: 24, weight: .bold)).foregroundStyle(.white)
                    Button {
                        model.send("copyVersion")
                        copied = true
                        NSAccessibility.post(element: NSApp.mainWindow as Any, notification: .announcementRequested,
                                             userInfo: [.announcement: "Version copied", .priority: NSAccessibilityPriorityLevel.high.rawValue])
                        Task { try? await Task.sleep(for: .seconds(1.5)); copied = false }
                    } label: {
                        Text(copied ? "Copied" : "Version \(s.version)").font(.callout.weight(.semibold))
                            .padding(.horizontal, 12).padding(.vertical, 4)
                            .foregroundStyle(Theme.brandInk).background(Theme.versionPill, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .help("Copy the version")
                    .accessibilityLabel("Version \(s.version), copy")
                    Text("Developed by Fahed Alhammadi").font(.callout).foregroundStyle(Color(hex: 0xCBD5E1))
                }
                .padding(.vertical, 28)
            }
            .clipShape(RoundedRectangle(cornerRadius: 24))
            // In the dark look the panel's ink is close to the window's: a hairline keeps its edge.
            .overlay(RoundedRectangle(cornerRadius: 24).strokeBorder(Theme.border))
            .accessibilityElement(children: .contain)
            .accessibilityLabel("About Cloudy")

            section("Support") {
                link("help", "lifepreserver", "Help and documentation")
                Divider()
                link("feedback", "bubble.left", "Send feedback")
            }
            section("Project") {
                link("website", "globe", "Official website")
                Divider()
                link("source", "chevron.left.forwardslash.chevron.right", "Source code")
                Divider()
                link("whatsnew", "newspaper", "What’s new")
            }
            section("Legal") {
                link("privacy", "hand.raised", "Privacy policy")
                Divider()
                inside("license", "doc.text", "Software license", detail: "MIT")
                Divider()
                inside("third-party", "books.vertical", "Third-party licenses")
            }
            Text("© \(String(Calendar.current.component(.year, from: Date()))) Fahed Alhammadi")
                .font(.caption).foregroundStyle(Theme.muted).frame(maxWidth: .infinity)
        }
    }

    private func section(_ title: String, @ViewBuilder _ rows: () -> some View) -> some View {
        Group2(title: title) { rows() }
    }

    private func row(_ symbol: String, _ title: String, detail: String? = nil, trailing: String) -> some View {
        HStack(spacing: 12) {
            Image(systemName: symbol).foregroundStyle(Theme.primary).frame(width: 20)
            Text(title)
            Spacer()
            if let detail { Text(detail).foregroundStyle(Theme.muted) }
            Image(systemName: trailing).imageScale(.small).foregroundStyle(Theme.muted)
        }
        .padding(.horizontal, 16).padding(.vertical, 11)
        .contentShape(Rectangle())
    }

    private func link(_ key: String, _ symbol: String, _ title: String) -> some View {
        Button { model.send("openLink", key) } label: { row(symbol, title, trailing: "arrow.up.right") }
            .buttonStyle(.plain).accessibilityHint("Opens in your browser")
    }

    private func inside(_ key: String, _ symbol: String, _ title: String, detail: String? = nil) -> some View {
        Button { model.legal = key; Task { await model.loadLegal(key) } } label: { row(symbol, title, detail: detail, trailing: "chevron.right") }
            .buttonStyle(.plain)
    }
}

struct LegalPage: View {
    let model: AppModel
    let key: String
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Button { model.legal = nil } label: { Label("About", systemImage: "chevron.left") }.buttonStyle(.link)
            Text(key == "license" ? "Software license" : "Third-party licenses").font(.title2.weight(.semibold))
            if key == "license" { Text("Cloudy is open source under the MIT License.").foregroundStyle(Theme.muted) }
            Card {
                if let text = model.legalTexts[key] {
                    Text(text).font(.system(.caption, design: .monospaced)).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    Text("Loading…").foregroundStyle(Theme.muted)
                }
            }
        }
        .task { await model.loadLegal(key) }
    }
}
