// Sync folders: this computer's folder against the server, the folder tree with a box per folder (tri-state when a
// folder inside is turned off), and "Stop syncing this account…".
import AppKit
import SwiftUI

struct FoldersPage: View {
    let model: AppModel
    let account: Account
    @State private var stopping = false

    var body: some View {
        let a = account
        let n = model.numbers[a.id]?.value
        let sum = n?.summary
        Page {
            PageHeader(title: "Sync folders") {
                PauseButton(model: model, account: a)
                Button {
                    model.send("syncNow", a.id)
                    Task {
                        await model.loadFolders(a)
                        for p in model.openFolders[a.id] ?? [] { await model.loadSub(a, p) }
                    }
                } label: { Label("Rescan", systemImage: "arrow.clockwise") }
                    .disabled(a.paused)
                    .help("Look through every folder again now")
            }
            Card(padding: 0) {
                HStack(spacing: 12) {
                    EndBox(symbol: "laptopcomputer", caption: "On this computer", title: model.tilde(a.folder), mono: true,
                           detail: [sum.map { Fmt.size($0.bytes) }, n?.free.map { "\(Fmt.size($0)) free" }].compactMap { $0 }.joined(separator: " · ")) {
                        Button("Change…") { Task { await changeFolder(a) } }.controlSize(.small)
                    }
                    Image(systemName: "arrow.left.arrow.right").foregroundStyle(Theme.muted).accessibilityLabel("Synced both ways")
                    EndBox(symbol: "cloud", caption: "On \(a.host)", title: "My files", mono: false,
                           detail: a.storage.map { "\(Fmt.size($0.used)) in your account" } ?? "") {
                        Button { model.send("openWeb", a.id) } label: { Label("Open", systemImage: "arrow.up.right") }.controlSize(.small)
                    }
                }
                .padding(16)
                Divider()
                HStack(spacing: 8) {
                    SyncIcon(name: a.tone.icon, size: 14)
                    Text(["Two-way sync", a.statusText,
                          (a.status?.phase != "syncing" ? a.status?.lastSync : nil).map { "last synced \(Fmt.when($0).lowercased())" }]
                        .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
                        .foregroundStyle(Theme.muted).lineLimit(1)
                    Spacer()
                    Button("Stop syncing this account…") { stopping = true }
                        .buttonStyle(.plain).foregroundStyle(Theme.danger)
                }
                .font(.callout)
                .padding(.horizontal, 16).padding(.vertical, 10)
            }
            Card(padding: 0) {
                HStack(alignment: .firstTextBaseline) {
                    Text("Choose folders").font(.headline)
                    Text("Folders you turn off stay on the server and leave this computer (to the Trash).")
                        .font(.caption).foregroundStyle(Theme.muted)
                }
                .padding(16)
                FolderTree(model: model, account: a, sum: sum)
                Divider()
                Label("Files at the top of My files are always synced. Turned-off folders that still have changes not on the server yet are kept.",
                      systemImage: "info.circle")
                    .font(.caption).foregroundStyle(Theme.muted).padding(16)
            }
        }
        .sheet(isPresented: $stopping) { StopSyncingSheet(model: model, account: a, sum: sum) }
        .task(id: a.id) {
            await model.loadFolders(a)
            while !Task.isCancelled {
                await model.loadNumbers(model.account ?? a)
                try? await Task.sleep(for: .seconds(model.account?.status?.phase == "syncing" ? 2 : 10))
            }
        }
    }

    /// "Change…": a new place for the folder. The account then syncs into Cloudy/<user> there, from the start.
    private func changeFolder(_ a: Account) async {
        guard let chosen = try? await model.call("chooseFolder", a.id) as? String, chosen != a.folder else { return }
        let alert = NSAlert()
        alert.messageText = "Sync into \(model.tilde(chosen))?"
        alert.informativeText = "Cloudy syncs your files into the new folder from the start. \(model.tilde(a.folder)) stays as it is and is no longer updated."
        alert.addButton(withTitle: "Use This Folder")
        alert.addButton(withTitle: "Cancel")
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        do {
            if let e = model.errorOf(try await model.call("setup", a.id, chosen, a.excluded)) { showError(e) }
        } catch { showError(error.localizedDescription) }
    }
}

@MainActor
func showError(_ message: String, title: String = "Cloudy") {
    let alert = NSAlert()
    alert.messageText = title
    alert.informativeText = message
    alert.alertStyle = .warning
    alert.runModal()
}

struct EndBox<Action: View>: View {
    let symbol: String
    let caption: String
    let title: String
    let mono: Bool
    let detail: String
    @ViewBuilder var action: Action
    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: symbol).font(.title2).foregroundStyle(Theme.primary).frame(width: 40, height: 40)
                .background(Theme.selected, in: RoundedRectangle(cornerRadius: 10))
            VStack(alignment: .leading, spacing: 2) {
                Text(caption).font(.caption).foregroundStyle(Theme.muted)
                Text(title).fontWeight(.semibold).font(mono ? .body.monospaced() : .body).lineLimit(1).truncationMode(.middle)
                if !detail.isEmpty { Text(detail).font(.caption).foregroundStyle(Theme.muted).lineLimit(1) }
            }
            Spacer(minLength: 8)
            action
        }
        .padding(12)
        .frame(maxWidth: .infinity)
        .background(Theme.elevated.opacity(0.6), in: RoundedRectangle(cornerRadius: 10))
    }
}

struct FolderTree: View {
    let model: AppModel
    let account: Account
    let sum: Summary?

    var body: some View {
        let a = account
        let sf = model.serverFolders[a.id]
        let top = FolderInfo.children(a, dir: "", server: sf?.value, local: sum?.top)
        VStack(spacing: 0) {
            if top.isEmpty {
                Group {
                    if let e = sf?.error {
                        HStack { Text("Could not load the folders: \(e)"); Button("Try again") { Task { await model.loadFolders(a) } }.buttonStyle(.link) }
                    } else {
                        Text(sf != nil ? "There are no folders in My files yet. Everything is synced." : "Loading folders…")
                    }
                }
                .foregroundStyle(Theme.muted).frame(maxWidth: .infinity, alignment: .leading).padding(16)
            } else {
                HStack {
                    Text("Name").frame(maxWidth: .infinity, alignment: .leading)
                    Text("Items").frame(width: 90, alignment: .trailing)
                    Text("Size").frame(width: 130, alignment: .trailing)
                    Text("Status").frame(width: 150, alignment: .leading).padding(.leading, 16)
                }
                .font(.caption.weight(.medium)).foregroundStyle(Theme.muted)
                .padding(.horizontal, 16).padding(.vertical, 6)
                .background(Theme.elevated.opacity(0.5))
                ForEach(rows(top), id: \.key) { r in r.view }
            }
        }
    }

    private struct Row { let key: String; let view: AnyView }

    private func rows(_ top: [FolderInfo]) -> [Row] {
        var out: [Row] = []
        let a = account
        func add(_ f: FolderInfo, _ depth: Int) {
            let open = model.openFolders[a.id]?.contains(f.path) ?? false
            out.append(Row(key: f.path, view: AnyView(FolderRow(model: model, account: a, f: f, depth: depth, open: open))))
            guard open else { return }
            let got = model.subFolders[AppModel.subKey(a, f.path)]
            let pad = CGFloat(depth + 1) * 24 + 52
            if got == nil {
                out.append(Row(key: f.path + "\u{0}note", view: AnyView(note("Loading folders…", pad))))
            } else if let e = got?.error {
                out.append(Row(key: f.path + "\u{0}note", view: AnyView(HStack {
                    Text("Could not load the folders: \(e)")
                    Button("Try again") { Task { await model.loadSub(a, f.path) } }.buttonStyle(.link)
                }.font(.callout).foregroundStyle(Theme.muted).padding(.leading, pad).padding(.vertical, 6).frame(maxWidth: .infinity, alignment: .leading))))
            } else {
                let kids = FolderInfo.children(a, dir: f.path, server: got?.value, local: sum?.sub[f.path])
                if kids.isEmpty { out.append(Row(key: f.path + "\u{0}note", view: AnyView(note("No folders inside. Its files follow the box above.", pad)))) }
                for k in kids { add(k, depth + 1) }
            }
        }
        for f in top { add(f, 0) }
        return out
    }

    private func note(_ text: String, _ pad: CGFloat) -> some View {
        Text(text).font(.callout).foregroundStyle(Theme.muted).padding(.leading, pad).padding(.vertical, 6)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct FolderRow: View {
    let model: AppModel
    let account: Account
    let f: FolderInfo
    let depth: Int
    let open: Bool

    var body: some View {
        HStack(spacing: 0) {
            HStack(spacing: 6) {
                Button {
                    model.toggleOpen(account, f.path)
                    if !open { Task { await model.loadSub(account, f.path); await model.loadNumbers(account) } }
                } label: {
                    Image(systemName: open ? "chevron.down" : "chevron.right").frame(width: 16, height: 16).contentShape(Rectangle())
                }
                .buttonStyle(.plain).foregroundStyle(Theme.muted)
                .accessibilityLabel("Folders in \(f.name)")
                .accessibilityValue(open ? "Open" : "Closed")
                Toggle(isOn: Binding(get: { !f.off && !f.partly }, set: { on in Task { await toggle(on) } })) { EmptyView() }
                    .toggleStyle(TriStateCheckbox(mixed: f.partly))
                    .accessibilityLabel("Sync \(f.name)")
                FileIcon(name: f.name, dir: true, size: 22)
                Text(f.name).fontWeight(.medium).lineLimit(1).truncationMode(.middle)
            }
            .padding(.leading, CGFloat(depth) * 24)
            .frame(maxWidth: .infinity, alignment: .leading)
            Text(f.items.map { Fmt.plural($0, "{count} item", "{count} items") } ?? "—").frame(width: 90, alignment: .trailing)
            Text(f.sizeText).frame(width: 130, alignment: .trailing)
            HStack(spacing: 5) { SyncIcon(name: f.icon, size: 14); Text(f.word).lineLimit(1) }
                .frame(width: 150, alignment: .leading).padding(.leading, 16)
        }
        .font(.callout).monospacedDigit()
        .foregroundStyle(f.off ? Theme.muted : Theme.text)
        .padding(.horizontal, 16).padding(.vertical, 7)
        .overlay(alignment: .bottom) { Divider().opacity(0.6) }
    }

    private func toggle(_ on: Bool) async {
        if !on {
            let alert = NSAlert()
            alert.messageText = "Stop syncing “\(f.name)”?"
            alert.informativeText = "Its files leave this computer (to the Trash) and stay on the server."
            alert.addButton(withTitle: "Stop Syncing")
            alert.addButton(withTitle: "Cancel")
            guard alert.runModal() == .alertFirstButtonReturn else { return }
        }
        guard let list = nextExcluded(on) else {
            showError("Open the folders above it first, then try again.")
            return
        }
        do { _ = try await model.call("setExcluded", account.id, list) } catch { showError(error.localizedDescription) }
    }

    /// The folders not synced after ticking or unticking this one. Ticking a folder inside a turned-off one turns on
    /// the way down to it only: the other folders along the way stay off.
    private func nextExcluded(_ on: Bool) -> [String]? {
        let p = f.path
        var list = account.excluded.filter { $0 != p && !Rel.inside($0, p) }
        if !on { return list + [p] }
        guard let above = list.first(where: { Rel.inside(p, $0) }) else { return list }
        list.removeAll { $0 == above }
        var at = above
        for step in p.dropFirst(above.count + 1).split(separator: "/").map(String.init) {
            guard let here = model.subFolders[AppModel.subKey(account, at)]?.value else { return nil }
            for x in here where x.name != step { list.append("\(at)/\(x.name)") }
            at = "\(at)/\(step)"
        }
        return list
    }
}

/// A checkbox that can show a dash (some folders inside are turned off).
struct TriStateCheckbox: ToggleStyle {
    let mixed: Bool
    func makeBody(configuration: Configuration) -> some View {
        Button { configuration.isOn.toggle() } label: {
            Image(systemName: mixed ? "minus.square.fill" : configuration.isOn ? "checkmark.square.fill" : "square")
                .font(.system(size: 15))
                .foregroundStyle(mixed || configuration.isOn ? Theme.primaryButton : Theme.muted)
        }
        .buttonStyle(.plain)
        .accessibilityValue(mixed ? "Partly" : configuration.isOn ? "On" : "Off")
    }
}

struct StopSyncingSheet: View {
    let model: AppModel
    let account: Account
    let sum: Summary?
    @Environment(\.dismiss) private var dismiss
    @State private var remove = false
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        let folder = model.tilde(account.folder)
        VStack(alignment: .leading, spacing: 14) {
            Text("Stop syncing this account?").font(.title2.weight(.semibold))
            Text("Cloudy stops keeping **\(folder)** in sync with \(account.host). You stay signed in and can choose a folder again later.")
                .fixedSize(horizontal: false, vertical: true)
            HStack(alignment: .top, spacing: 12) {
                side("laptopcomputer", "On this computer", remove
                     ? "Files that are exactly as on the server go to the Trash. Files that are not on the server yet stay in \(folder)."
                     : sum.map { "The \(Fmt.count($0.files)) files (\(Fmt.size($0.bytes))) stay in \(folder). They are no longer updated." }
                        ?? "Your files stay in \(folder). They are no longer updated.")
                side("cloud", "On \(account.host)", "Nothing is deleted. Your files, versions, shares and links stay as they are.")
            }
            Toggle(isOn: $remove) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Also remove the files from this computer").fontWeight(.medium)
                    Text("They go to the Trash, so you can still get them back. Files that are not on the server yet are kept.")
                        .font(.caption).foregroundStyle(Theme.muted)
                }
            }
            if let error { Text(error).foregroundStyle(Theme.danger) }
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
                Button("Stop Syncing") { Task { await stop() } }.keyboardShortcut(.defaultAction).disabled(busy)
            }
        }
        .padding(24)
        .frame(width: 520)
    }

    private func side(_ symbol: String, _ title: String, _ text: String) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: symbol).foregroundStyle(Theme.primary).frame(width: 20)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).fontWeight(.semibold)
                Text(text).font(.caption).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .background(Theme.elevated.opacity(0.6), in: RoundedRectangle(cornerRadius: 10))
    }

    private func stop() async {
        busy = true
        defer { busy = false }
        do {
            let r = try await model.call("stopSyncing", account.id, remove) as? [String: Any]
            if let e = r?["error"] as? String { error = e; return }
            dismiss()
            if let kept = r?["kept"] as? Int, kept > 0 {
                showError(Fmt.plural(kept, "{count} file that is not on the server yet stayed in {folder}.",
                                     "{count} files that are not on the server yet stayed in {folder}.")
                    .replacingOccurrences(of: "{folder}", with: model.tilde(account.folder)))
            }
        } catch { self.error = error.localizedDescription }
    }
}
