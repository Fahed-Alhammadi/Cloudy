import SwiftUI

/// Settings, opened from the profile picture on Files, Favorites and Shared: a sheet with its own navigation and a Done
/// button. The account card on top opens the Account page, which holds everything about the account (details,
/// password, devices, sign out, delete account); the rows below are grouped without header labels, like the Settings
/// app, and About Cloudy has the last section to itself.
struct SettingsView: View {
    @Binding var path: [Route]
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @AppStorage(AppLock.key, store: AppLock.defaults) private var appLock = false
    /// The switch shows "on" while Face ID is being asked for; it only stays on when that worked.
    @State private var turningOnLock = false
    /// Turning the lock on failed and Face ID is switched off for Cloudy in the Settings app.
    @State private var biometryDenied = false
    /// Space taken by the files kept offline, added up off the main thread; nil until known.
    @State private var offlineBytes: Int64?
    private let offline = Offline.shared
    private let backup = Backup.shared

    var body: some View {
        NavigationStack(path: $path) {
            List {
                if let user = session.user {
                    Section {
                        NavigationLink(value: Route.account) {
                            HStack(spacing: 14) {
                                Avatar(name: user.name, size: 52, userId: user.id, version: user.avatar)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(user.name).font(.title3.weight(.semibold))
                                    Text(verbatim: "\(user.id) · \(URL(string: session.server)?.host ?? session.server)")
                                        .font(.footnote).foregroundStyle(.secondary)
                                }
                            }
                            .padding(.vertical, 2)
                            .accessibilityElement(children: .combine)
                            .accessibilityHint(Text("Account"))
                        }
                        // The line under the card starts at its edge (it would start at the picture's initials).
                        .alignmentGuide(.listRowSeparatorLeading) { _ in 0 }
                        StorageRow(user: user)
                    }
                }
                Section {
                    NavigationLink(value: Route.offline) {
                        LabeledContent {
                            // Shown once copies take space; nothing while there are none.
                            if let offlineBytes, offlineBytes > 0 { Text(formatSize(offlineBytes)) }
                        } label: {
                            SettingsLabel("Available offline", icon: "arrow.down.circle.fill", color: .settingsPurple)
                        }
                    }
                    NavigationLink(value: Route.backup) {
                        LabeledContent {
                            Text(backup.settings.enabled ? "On" : "Off")
                        } label: {
                            SettingsLabel("Photo backup", icon: "camera.fill", color: .settingsPink)
                        }
                    }
                    NavigationLink(value: Route.trash) { SettingsLabel("Trash", icon: "trash.fill", color: .settingsGray) }
                }
                if canUseAppLock {
                    Section {
                        Toggle(isOn: Binding(get: { appLock || turningOnLock }, set: setAppLock)) {
                            SettingsLabel("App lock", icon: "faceid", color: .settingsGreen)
                        }
                        .disabled(turningOnLock)
                        if biometryDenied {
                            Text("Face ID is turned off for Cloudy, so App lock can't use it.")
                                .font(.footnote).foregroundStyle(.secondary)
                            Button("Open Settings") {
                                if let u = URL(string: UIApplication.openSettingsURLString) { openURL(u) }
                            }
                        }
                    } footer: {
                        Text("App lock asks for Face ID, Touch ID or your passcode when you return to Cloudy or share files to it. While it is on, Cloudy is not shown in the Files app.")
                    }
                }
                // Help, feedback, rating, the website, the privacy policy and the version all live in About.
                Section {
                    NavigationLink(value: Route.about) { SettingsLabel("About Cloudy", icon: "info", color: .settingsGray) }
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
            .withRoutes()
            .refreshable { await session.refresh() }
            // A picture or name changed on the web shows when Settings opens, as on Android.
            .task { await session.refresh() }
            // Again whenever something was downloaded or removed.
            .task(id: offline.changes) { offlineBytes = await offline.usedBytes() }
        }
    }

    /// Turning the lock on asks for Face ID, Touch ID or the passcode right away. The switch used to be stored without
    /// asking, so the system's "allow Face ID?" question came up later, out of nowhere, on the next return to the app.
    private func setAppLock(_ on: Bool) {
        biometryDenied = false
        guard on else { appLock = false; return }
        guard !turningOnLock else { return }
        turningOnLock = true
        Task {
            let outcome = await AppLock.authenticate(reason: String(localized: "Turn on App lock"))
            if case .ok = outcome {
                appLock = true
            } else {
                biometryDenied = AppLock.biometryDenied
            }
            turningOnLock = false
        }
    }
}

// MARK: - The way in

private struct ShowSettingsKey: EnvironmentKey {
    static let defaultValue: () -> Void = {}
}

extension EnvironmentValues {
    /// Opens the Settings sheet (`MainView` presents it).
    var showSettings: () -> Void {
        get { self[ShowSettingsKey.self] }
        set { self[ShowSettingsKey.self] = newValue }
    }
}

/// The signed-in user's picture in the navigation bar of Files, Favorites and Shared: opens Settings.
struct ProfileToolbarItem: ToolbarContent {
    var body: some ToolbarContent {
        if #available(iOS 26, *) {
            // Its own item, not sharing the glass capsule of the buttons beside it; the picture is the button.
            ToolbarSpacer(.fixed, placement: .topBarTrailing)
            ToolbarItem(placement: .topBarTrailing) { ProfileButton() }.sharedBackgroundVisibility(.hidden)
        } else {
            ToolbarItem(placement: .topBarTrailing) { ProfileButton() }
        }
    }
}

private struct ProfileButton: View {
    @Environment(Session.self) private var session
    @Environment(\.showSettings) private var showSettings

    var body: some View {
        Button(action: showSettings) {
            // Bar buttons keep their size at larger text sizes; so does the picture.
            Avatar(name: session.user?.name ?? "", size: 32, userId: session.user?.id, version: session.user?.avatar)
                .dynamicTypeSize(.large)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text("Settings"))
    }
}

// MARK: - Shared looks

/// Settings app tones: fixed, deep and solid in light and dark mode (the dynamic system colors are paler since iOS 26).
/// Orange, green and teal are a shade deeper than Apple's so the white symbol keeps ~3:1 contrast.
extension Color {
    static let settingsOrange = Color(red: 0xF0 / 255, green: 0x82 / 255, blue: 0x00 / 255)
    static let settingsGreen = Color(red: 0x2F / 255, green: 0xA8 / 255, blue: 0x4F / 255)
    static let settingsGray = Color(red: 0x8E / 255, green: 0x8E / 255, blue: 0x93 / 255)
    static let settingsIndigo = Color(red: 0x58 / 255, green: 0x56 / 255, blue: 0xD6 / 255)
    static let settingsPurple = Color(red: 0xAF / 255, green: 0x52 / 255, blue: 0xDE / 255)
    static let settingsPink = Color(red: 0xFF / 255, green: 0x2D / 255, blue: 0x55 / 255)
}

/// A row label with a white symbol on a colored rounded square, like the Settings app (and growing with the text like there).
struct SettingsLabel: View {
    let title: LocalizedStringKey
    let icon: String
    let color: Color
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

    init(_ title: LocalizedStringKey, icon: String, color: Color) {
        self.title = title
        self.icon = icon
        self.color = color
    }

    var body: some View {
        Label {
            Text(title)
        } icon: {
            let side = 29 * min(scale, 1.5)
            Image(systemName: icon)
                .font(.system(size: side * 0.52, weight: .semibold))
                .foregroundStyle(.white)
                .frame(width: side, height: side)
                .background(RoundedRectangle(cornerRadius: side * 0.24, style: .continuous).fill(color))
        }
    }
}

struct StorageRow: View {
    let user: User

    var body: some View {
        let used = user.used ?? 0
        VStack(alignment: .leading, spacing: 6) {
            if let quota = user.quotaBytes, quota > 0 {
                let part = min(Double(used) / Double(quota), 1)
                ProgressView(value: part).tint(part > 0.9 ? .red : .accentColor).animation(.default, value: part)
                Text("\(formatSize(used)) of \(formatSize(quota)) used").font(.footnote).foregroundStyle(.secondary)
            } else {
                Text("\(formatSize(used)) used").font(.footnote).foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 2)
    }
}
