import SwiftUI
import Photos

/// Settings → Photo backup: the switch, what to upload and where, "Back up now" and how the backup is doing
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
    @State private var error: String?
    private let backup = Backup.shared

    var body: some View {
        let settings = backup.settings
        let on = settings.enabled
        List {
            Section {
                Toggle("Back up photos automatically", isOn: Binding(get: { on || requesting || asking }, set: setEnabled))
                    .disabled(requesting)
                if needsAccess {
                    Text("Cloudy needs access to all photos to back them up.")
                        .font(.footnote).foregroundStyle(.secondary)
                    Button("Open Settings") {
                        if let u = URL(string: UIApplication.openSettingsURLString) { openURL(u) }
                    }
                }
            } footer: {
                // Without access to the photos nothing is uploaded: the lines above say what is needed.
                if !needsAccess { Text(explanation) }
            }
            .cloudyRows()
            // Always shown; they can be changed while backup is on.
            Section {
                Toggle("Include videos", isOn: Binding(get: { settings.includeVideos }, set: backup.setIncludeVideos))
                Toggle("Only on Wi-Fi", isOn: Binding(get: { settings.wifiOnly }, set: backup.setWifiOnly))
                Button { picking = true } label: {
                    LabeledContent {
                        HStack(spacing: 6) {
                            Text(settings.folderName)
                            // It opens the folder picker, like a row that leads somewhere.
                            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
                                .accessibilityHidden(true)
                        }
                    } label: {
                        Text("Upload folder").foregroundStyle(on ? Color.primary : Color.secondary)
                    }
                }
            }
            .cloudyRows()
            .disabled(!on)
            Section {
                Button("Back up now") { backup.run(asked: true) }
                    .disabled(!on || backup.running)
                status(settings)
            }
            .cloudyRows()
        }
        .groupedBackground()
        .navigationTitle("Camera Backup")
        // Shown inside the Settings sheet, whose pages all have the small title.
        .navigationBarTitleDisplayMode(.inline)
        .alert("Existing photos", isPresented: $asking) {
            Button("Upload all") { turnOn(all: true) }
            Button("Only new ones") { turnOn(all: false) }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Also upload the photos and videos already on this iPhone?")
        }
        .sheet(isPresented: $picking) {
            FolderPicker(title: "Upload folder", action: "Upload here") { id in choose(id) }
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

    /// Cloudy may not read the whole library: denied, limited to some photos, or not allowed on this iPhone at all.
    private var needsAccess: Bool {
        switch backup.access {
        case .denied, .restricted, .limited: return true
        default: return false
        }
    }

    /// When photos are uploaded, by what this iPhone and the server can do.
    private var explanation: LocalizedStringKey {
        guard #available(iOS 27, *) else { return "Photos are uploaded while Cloudy is open." }
        guard Backup.takesFiles(session.user) else {
            return "Photos are uploaded while Cloudy is open. Uploading in the background needs a newer version of the server."
        }
        // iOS said no to background uploads (it also does in the Simulator).
        if backup.backgroundRefused { return "Photos are uploaded while Cloudy is open." }
        return "Photos and videos are uploaded in the background, also when Cloudy is closed. iOS chooses the moment."
    }

    @ViewBuilder
    private func status(_ settings: BackupSettings) -> some View {
        if backup.running {
            HStack(spacing: 10) {
                ProgressView()
                if let p = backup.progress {
                    Text("Uploading \(p.index) of \(p.total)…").monospacedDigit()
                } else {
                    Text("Looking for new photos…")
                }
            }
            .foregroundStyle(.secondary)
        } else if backup.waitingForWifi {
            Text("Waiting for Wi-Fi").foregroundStyle(.secondary)
        } else if let when = settings.lastRun, let result = settings.lastResult {
            VStack(alignment: .leading, spacing: 2) {
                Text("Last run: \(when.formatted(date: .abbreviated, time: .shortened))")
                Text(result).font(.footnote).foregroundStyle(.secondary)
            }
            .accessibilityElement(children: .combine)
        }
        if let counts = backup.counts {
            if counts.done > 0 { LabeledContent("Backed up") { Text(counts.done, format: .number) } }
            if counts.waiting > 0 { LabeledContent("Waiting") { Text(counts.waiting, format: .number) } }
            if counts.failed > 0 { LabeledContent("Could not be uploaded") { Text(counts.failed, format: .number) } }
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
