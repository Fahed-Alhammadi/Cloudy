import SwiftUI
import Photos

/// More → Camera Backup (boards 11 and 11b): the switch, what to upload and where, "Back up now" and how the backup is doing
/// (`Backup`). Access to the photo library is asked for by the switch itself, when it is turned on, and nowhere else.
struct BackupView: View {
    @Environment(Session.self) private var session
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var phase
    /// The system's question about the photo library is up: the switch shows "on" until it is answered.
    @State private var requesting = false
    /// "Existing photos": everything, or only what is added from now on.
    @State private var asking = false
    @State private var picking = false
    /// "Check Server Again" asks first: photos deleted or moved away on the server come back.
    @State private var rechecking = false
    @State private var error: String?
    private let backup = Backup.shared

    var body: some View {
        let settings = backup.settings
        let on = settings.enabled
        List {
            Section {
                Toggle("Back Up Photos", isOn: Binding(get: { on || requesting || asking }, set: setEnabled))
                    .tint(Color.solidAccent)
                    .disabled(requesting)
            } footer: {
                // Without access to the photos nothing is uploaded: the card below says what is needed.
                if !needsAccess { Text(explanation).foregroundStyle(Theme.textMuted) }
            }
            .cloudyRows()
            if needsAccess {
                // Board 11b: one line and the way to Settings; the rest of the app stays usable.
                Section {
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Image(systemName: "photo.badge.exclamationmark").foregroundStyle(CloudyColor.warningText)
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(limited ? "Cloudy can see only the photos you chose." : "Cloudy can't see your photos.")
                                .foregroundStyle(Theme.text)
                            Text(limited ? "Allow access to all photos in Settings to back them all up."
                                         : "Allow access to your photo library in Settings to back them up.")
                                .font(.subheadline).foregroundStyle(Theme.textMuted)
                        }
                    }
                    .accessibilityElement(children: .combine)
                    .padding(.vertical, 4)
                    Button("Open Settings") {
                        if let u = URL(string: UIApplication.openSettingsURLString) { openURL(u) }
                    }
                }
                .cloudyRows()
            }
            // Always there too: "Back Up Now" waits, dimmed, for the switch.
            Section(titled: "Status") {
                if on { status(settings) }
                Button("Back Up Now") { backup.run(asked: true) }
                    .disabled(!on || backup.running)
                Button("Check Server Again") { rechecking = true }
                    .disabled(!on || backup.running)
            }
            .cloudyRows()
            // Always shown; they can be changed while backup is on, and are dimmed while it is off.
            Section(titled: "Options") {
                Toggle("Only on Wi-Fi", isOn: Binding(get: { settings.wifiOnly }, set: backup.setWifiOnly))
                    .tint(Color.solidAccent)
                Toggle("Include Videos", isOn: Binding(get: { settings.includeVideos }, set: backup.setIncludeVideos))
                    .tint(Color.solidAccent)
                Button { picking = true } label: {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Upload Location").foregroundStyle(Theme.text)
                            Text(verbatim: shownName(settings.folderName)).font(.subheadline).foregroundStyle(Theme.textMuted)
                        }
                        Spacer()
                        Image(systemName: "chevron.forward").font(.footnote.weight(.semibold)).foregroundStyle(Theme.textSubtle)
                            .accessibilityHidden(true)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .opacity(on ? 1 : 0.5) // dimmed like the switches above it
            }
            .cloudyRows()
            .disabled(!on)
        }
        .groupedBackground()
        .navigationTitle("Camera Backup")
        .alert("Existing Photos", isPresented: $asking) {
            Button("Upload All") { turnOn(all: true) }
            Button("Only New Ones") { turnOn(all: false) }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Also upload the photos and videos already on this iPhone?")
        }
        .alert("Check Server Again?", isPresented: $rechecking) {
            Button("Check Again") { backup.checkAgain() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Cloudy looks which backed-up photos are missing in the upload folder on your server, and uploads those again. This includes photos you deleted or moved there.")
        }
        .sheet(isPresented: $picking) {
            FolderPicker(title: "Upload Location", action: "Upload Here") { id in choose(id) }
        }
        .errorAlert($error)
        .task { backup.checkAccess() }
        // Back from the Settings app, where access may have been given or taken away.
        .onChange(of: phase) { _, now in
            if now == .active { backup.checkAccess() }
        }
        #if DEBUG
        .onReceive(NotificationCenter.default.publisher(for: .tour)) { note in
            guard case .backup(let what)? = note.object as? Screenshots.Step else { return }
            if what == "switch" { setEnabled(!on) } else if what == "ask" { asking = true }
        }
        #endif
    }

    private var limited: Bool { backup.access == .limited }

    /// Cloudy may not read the whole library: denied, limited to some photos, or not allowed on this iPhone at all.
    private var needsAccess: Bool {
        switch backup.access {
        case .denied, .restricted, .limited: return true
        default: return false
        }
    }

    private let explanation: LocalizedStringKey = "Backup starts when you open Cloudy and continues after you leave it or lock the iPhone. iOS may pause a large backup until you open Cloudy again."

    /// The status card (board 11): what the backup is doing, when it last ran and what didn't go.
    @ViewBuilder
    private func status(_ settings: BackupSettings) -> some View {
        if backup.running {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 10) {
                    Image(systemName: "arrow.triangle.2.circlepath.circle.fill").foregroundStyle(Color.accentColor)
                        .font(.title3).accessibilityHidden(true)
                    if let p = backup.progress {
                        Text("Backing up…").foregroundStyle(Theme.text)
                        Spacer()
                        Text("\(p.index) of \(p.total)").monospacedDigit().foregroundStyle(Theme.textMuted)
                    } else {
                        Text("Looking for new photos…").foregroundStyle(Theme.text)
                    }
                }
                if let p = backup.progress, p.total > 0 {
                    ProgressView(value: Double(p.index), total: Double(p.total)).tint(Color.solidAccent)
                    Text("\(max(p.total - p.index, 0)) left").font(.subheadline).foregroundStyle(Theme.textMuted)
                        .monospacedDigit()
                }
            }
            .padding(.vertical, 4)
            .accessibilityElement(children: .combine)
        } else if backup.waitingForWifi {
            Label { Text("Waiting for Wi-Fi") } icon: { Image(systemName: "wifi").foregroundStyle(Theme.textMuted) }
        } else if let counts = backup.counts, counts.waiting == 0, counts.failed == 0, counts.done > 0 {
            Label { Text("Up to date") } icon: { Image(systemName: "checkmark.circle.fill").foregroundStyle(CloudyColor.successText) }
        }
        if let when = settings.lastRun {
            VStack(alignment: .leading, spacing: 2) {
                LabeledContent("Last Backup") { Text(formatDate(when)) }
                if let result = settings.lastResult {
                    Text(result).font(.subheadline).foregroundStyle(Theme.textMuted)
                }
            }
            .accessibilityElement(children: .combine)
        }
        if let counts = backup.counts {
            if counts.done > 0 { LabeledContent("Backed Up") { Text(counts.done, format: .number) } }
            if backup.inBackground > 0 { LabeledContent("Uploading in the Background") { Text(backup.inBackground, format: .number) } }
            if counts.waiting > 0 { LabeledContent("Waiting") { Text(counts.waiting, format: .number) } }
            if counts.failed > 0 {
                Label {
                    Text(counts.failed == 1 ? "1 item couldn't be backed up" : "\(counts.failed) items couldn't be backed up")
                } icon: {
                    Image(systemName: "xmark.circle.fill").foregroundStyle(CloudyColor.dangerText)
                }
            }
        }
    }

    /// The switch. Turning it on asks iOS for the photo library right away (nothing of Cloudy's own comes first), then
    /// what to do with the photos already there.
    private func setEnabled(_ on: Bool) {
        guard on else {
            asking = false
            return backup.turnOff()
        }
        guard !requesting, !backup.settings.enabled else { return }
        requesting = true
        Task {
            let granted = await backup.requestAccess()
            requesting = false
            if granted { asking = true }
        }
    }

    private func turnOn(all: Bool) {
        if !backup.turnOn(all: all) { error = String(localized: "Can't reach the server") }
    }

    /// The folder picker's answer: the folder's name comes from the server.
    private func choose(_ id: Int64) {
        if id == session.rootId { return backup.setFolder(id: id, name: String(localized: "Files")) }
        attempt($error) {
            let name = try await API.shared.node(id).node.name
            backup.setFolder(id: id, name: name)
        }
    }
}
