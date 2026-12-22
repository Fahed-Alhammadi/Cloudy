import SwiftUI

/// The More tab (board 07): the account card on top (it opens Account, which holds everything about the account:
/// details, password, devices, sign out, delete account), then rows with a white symbol on a coloured tile, grouped
/// without header labels like the Settings app; About Cloudy has the last section to itself.
struct MoreTab: View {
    @Binding var path: [Route]

    var body: some View {
        NavigationStack(path: $path) {
            MoreView().withRoutes()
        }
    }
}

private struct MoreView: View {
    @Environment(Session.self) private var session
    @AppStorage(AppLock.key, store: AppLock.defaults) private var appLock = false
    @AppStorage(Appearance.key) private var appearance = Appearance.system
    /// Space taken by the files kept offline, added up off the main thread; nil until known.
    @State private var offlineBytes: Int64?
    /// How many items are in Deleted Files; nil until known.
    @State private var deleted: Int?
    @State private var recount: Task<Void, Never>?
    /// "Face ID", "Touch ID"…: read once (it asks LocalAuthentication).
    @State private var lockName = ""
    private let offline = Offline.shared
    private let backup = Backup.shared

    var body: some View {
        List {
            if let user = session.user {
                Section {
                    NavigationLink(value: Route.account) {
                        HStack(spacing: 14) {
                            Avatar(name: user.name, size: 56, userId: user.id, version: user.avatar)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(user.name).font(.title3.weight(.semibold)).foregroundStyle(Theme.text)
                                Text(verbatim: "\(user.id) · \(URL(string: session.server)?.host ?? session.server)")
                                    .font(.subheadline).foregroundStyle(Theme.textMuted)
                            }
                        }
                        .padding(.vertical, 4)
                        .accessibilityElement(children: .combine)
                        .accessibilityHint(Text("Account"))
                    }
                }
                .cloudyRows()
            }
            Section {
                NavigationLink(value: Route.backup) {
                    LabeledContent {
                        Text(BackupSummary.current(short: true).text)
                    } label: {
                        SettingsLabel("Camera Backup", icon: "camera.fill", color: Theme.TileColor.blue)
                    }
                }
                NavigationLink(value: Route.transfers) {
                    LabeledContent {
                        Text(TransferSummary.current().text)
                    } label: {
                        SettingsLabel("Transfers", icon: "arrow.up.arrow.down", color: Theme.TileColor.green)
                    }
                }
                NavigationLink(value: Route.offline) {
                    LabeledContent {
                        // Shown once copies take space; nothing while there are none.
                        if let offlineBytes, offlineBytes > 0 { Text(formatSize(offlineBytes)) }
                    } label: {
                        SettingsLabel("Available Offline", icon: "arrow.down.circle.fill", color: Theme.TileColor.teal)
                    }
                }
                NavigationLink(value: Route.trash) {
                    LabeledContent {
                        if let deleted, deleted > 0 { Text(deleted, format: .number) }
                    } label: {
                        SettingsLabel("Deleted Files", icon: "trash.fill", color: Theme.TileColor.gray)
                    }
                }
            }
            .cloudyRows()
            if let user = session.user {
                Section {
                    StorageRow(user: user)
                }
                .cloudyRows()
            }
            Section {
                // Also without a passcode on this device: its page then says what is missing.
                NavigationLink(value: Route.appLock) {
                    LabeledContent {
                        Text(appLock ? lockName : String(localized: "Off"))
                    } label: {
                        SettingsLabel("App Lock", icon: "lock.fill", color: Theme.TileColor.slate)
                    }
                }
                NavigationLink(value: Route.appearance) {
                    LabeledContent {
                        Text(appearance.title)
                    } label: {
                        SettingsLabel("Appearance", icon: "circle.lefthalf.filled", color: Theme.TileColor.purple)
                    }
                }
                NavigationLink(value: Route.server) {
                    LabeledContent {
                        Text(ServerSummary.current().text)
                    } label: {
                        SettingsLabel("Server Connection", icon: "server.rack", color: Theme.TileColor.sky)
                    }
                }
            }
            .cloudyRows()
            // Help, feedback, rating, the website, the privacy policy and the version all live in About.
            Section {
                NavigationLink(value: Route.about) {
                    SettingsLabel("About Cloudy", image: "CloudSymbol", color: Theme.TileColor.blue)
                }
            }
            .cloudyRows()
        }
        .groupedBackground()
        .navigationTitle("More")
        .refreshable {
            await ServerStatus.shared.check()
            await countDeleted()
        }
        // A picture or name changed on the web shows when More opens.
        .task { await session.refresh() }
        .task {
            if lockName.isEmpty { lockName = AppLock.methodName }
            await countDeleted()
        }
        // Again whenever something was downloaded or removed.
        .task(id: offline.changes) { offlineBytes = await offline.usedBytes() }
        // Once for a burst of changes, and only while More is on screen.
        .onLiveChangeWhileVisible {
            recount?.cancel()
            recount = Task {
                try? await Task.sleep(for: .milliseconds(600))
                if !Task.isCancelled { await countDeleted() }
            }
        }
    }

    private func countDeleted() async {
        if let items = try? await API.shared.trash() { deleted = items.count }
    }
}

// MARK: - App Lock

/// More → App Lock: the switch (Face ID, Touch ID or the passcode), what it does, and the way to Settings when Face ID
/// is turned off for Cloudy.
struct AppLockView: View {
    @Environment(\.openURL) private var openURL
    @AppStorage(AppLock.key, store: AppLock.defaults) private var appLock = false
    /// The switch shows "on" while Face ID is being asked for; it only stays on when that worked.
    @State private var turningOn = false
    /// Turning the lock on failed and Face ID is switched off for Cloudy in the Settings app.
    @State private var biometryDenied = false
    /// A passcode (or Face ID / Touch ID) is set up on this device; read again when the app comes back to the front.
    @State private var available = canUseAppLock
    @Environment(\.scenePhase) private var phase

    var body: some View {
        List {
            Section {
                Toggle("App Lock", isOn: Binding(get: { appLock || turningOn }, set: setAppLock))
                    .disabled(turningOn || (!available && !appLock)) // a lock that is on can always be turned off
                if !available {
                    Text("App Lock needs a passcode. Set one up in the Settings app first.")
                        .font(.footnote).foregroundStyle(Theme.textMuted)
                }
                if biometryDenied {
                    Text("Face ID is turned off for Cloudy, so App Lock can't use it.")
                        .font(.footnote).foregroundStyle(Theme.textMuted)
                    Button("Open Settings") {
                        if let u = URL(string: UIApplication.openSettingsURLString) { openURL(u) }
                    }
                }
            } footer: {
                Text("App Lock asks for Face ID, Touch ID or your passcode when you return to Cloudy or share files to it. While it is on, the Files app still lists Cloudy but shows no files. Turn App Lock off to use Cloudy there.")
            }
            .cloudyRows()
        }
        .groupedBackground()
        .navigationTitle("App Lock")
        .navigationBarTitleDisplayMode(.inline)
        .onChange(of: phase) { _, now in if now == .active { available = canUseAppLock } }
    }

    /// Turning the lock on asks for Face ID, Touch ID or the passcode right away (from the switch itself), so the
    /// system's "allow Face ID?" question never comes up later out of nowhere.
    private func setAppLock(_ on: Bool) {
        biometryDenied = false
        guard on else { appLock = false; return }
        guard !turningOn else { return }
        turningOn = true
        Task {
            let outcome = await AppLock.authenticate(reason: String(localized: "Turn on App Lock"))
            if case .ok = outcome {
                appLock = true
            } else {
                biometryDenied = AppLock.biometryDenied
            }
            turningOn = false
        }
    }
}

// MARK: - Appearance

/// More → Appearance: System, Light or Dark for this iPhone.
struct AppearanceView: View {
    @AppStorage(Appearance.key) private var appearance = Appearance.system

    var body: some View {
        List {
            Section {
                ForEach(Appearance.allCases) { look in
                    Button {
                        appearance = look
                        Appearance.apply(look)
                    } label: {
                        HStack {
                            Label { Text(look.title).foregroundStyle(Theme.text) } icon: { Image(systemName: icon(look)).foregroundStyle(Color.accentColor) }
                            Spacer()
                            if appearance == look {
                                Image(systemName: "checkmark").font(.body.weight(.semibold)).foregroundStyle(Color.accentColor)
                            }
                        }
                        .contentShape(Rectangle())
                    }
                    .accessibilityAddTraits(appearance == look ? .isSelected : [])
                }
            } footer: {
                Text("System follows the Light or Dark setting of this iPhone.")
            }
            .cloudyRows()
        }
        .groupedBackground()
        .navigationTitle("Appearance")
        .navigationBarTitleDisplayMode(.inline)
        .sensoryFeedback(.selection, trigger: appearance)
    }

    private func icon(_ look: Appearance) -> String {
        switch look {
        case .system: "circle.lefthalf.filled"
        case .light: "sun.max"
        case .dark: "moon"
        }
    }
}

// MARK: - Shared looks

/// Fixed tile tones for rows outside More (Account): deep and solid in light and dark mode.
extension Color {
    static let settingsOrange = Theme.TileColor.orange
    static let settingsIndigo = Theme.TileColor.indigo
}

/// A row label with a white symbol on a coloured rounded square, like the Settings app (and growing with the text like
/// there). `image` instead of `icon`: an asset (template) such as the Cloudy cloud.
struct SettingsLabel: View {
    let title: LocalizedStringKey
    let icon: String?
    let image: String?
    let color: Color
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

    init(_ title: LocalizedStringKey, icon: String, color: Color) {
        self.title = title
        self.icon = icon
        self.image = nil
        self.color = color
    }

    init(_ title: LocalizedStringKey, image: String, color: Color) {
        self.title = title
        self.icon = nil
        self.image = image
        self.color = color
    }

    var body: some View {
        Label {
            Text(title).foregroundStyle(Theme.text)
        } icon: {
            let side = 30 * min(scale, 1.5)
            Group {
                if let icon {
                    Image(systemName: icon).font(.system(size: side * 0.5, weight: .semibold))
                } else if let image {
                    Image(image).resizable().scaledToFit().frame(width: side * 0.62)
                }
            }
            .foregroundStyle(.white)
            .frame(width: side, height: side)
            .background(RoundedRectangle(cornerRadius: side * 0.26, style: .continuous).fill(color))
        }
    }
}

/// Storage: the tile, "128.4 GB of 1 TB" and the bar under it (red from 90 %).
struct StorageRow: View {
    let user: User

    var body: some View {
        let used = user.used ?? 0
        VStack(alignment: .leading, spacing: 8) {
            LabeledContent {
                if let quota = user.quotaBytes, quota > 0 {
                    Text("\(formatSize(used)) of \(formatSize(quota))")
                } else {
                    Text("\(formatSize(used)) used")
                }
            } label: {
                SettingsLabel("Storage", icon: "internaldrive.fill", color: Theme.TileColor.indigo)
            }
            if let quota = user.quotaBytes, quota > 0 {
                let part = min(Double(used) / Double(quota), 1)
                ProgressView(value: part)
                    .tint(part > 0.9 ? CloudyColor.dangerFill : CloudyColor.primaryButton)
                    .padding(.leading, 44)
                    .animation(.default, value: part)
                    .accessibilityHidden(true)
                // Said in words too, not only by the bar turning red.
                if part > 0.9 {
                    Text("Almost full").font(.footnote).foregroundStyle(CloudyColor.dangerText).padding(.leading, 44)
                }
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }
}
