// Activity: what changed on either side, newest first, by day; a search field and a filter by kind.
import AppKit
import SwiftUI

/// Show (in Finder) or open an item of an account's folder. The core answers {error} when the file was deleted or
/// moved since it was listed (Activity, Conflicts, the menu bar's Recent): that is said instead of doing nothing.
@MainActor func showOrOpen(_ model: AppModel, _ call: String, _ id: String, _ rel: String) {
    Task { @MainActor in
        let answer: Any?
        do { answer = try await model.call(call, id, rel) } catch { showError(error.localizedDescription); return }
        if let e = model.errorOf(answer) { showError(e, title: "Not on this computer") }
    }
}

struct ActivityPage: View {
    let model: AppModel
    let account: Account
    @State private var query = ""
    @State private var kind = "all"

    static let kinds: [String: (String, String?)] = [
        "uploaded": ("Uploaded", "arrow.up"),
        "downloaded": ("Downloaded", "arrow.down"),
        "moved": ("Moved or renamed", "arrow.right"),
        "deleted-local": ("Deleted on the server", "trash"),
        "deleted-remote": ("Deleted on this computer", "trash"),
        "conflict": ("Edited in two places: kept both", nil),
        "folder": ("Folder created", "folder.badge.plus"),
    ]
    static func label(_ k: String) -> String { kinds[k]?.0 ?? k }

    static func detail(_ x: Activity) -> String {
        var parts = [Rel.place(x.path)]
        if (x.kind == "uploaded" || x.kind == "downloaded"), let s = x.size { parts.append(Fmt.size(s)) }
        if x.kind == "moved", let from = x.from {
            parts.append(Rel.parent(from) == Rel.parent(x.path) ? "was “\(Rel.name(from))”" : "moved from \(Rel.place(from))")
        }
        if x.kind == "conflict", let c = x.copy { parts.append("your copy kept as “\(Rel.name(c))”") }
        if x.kind == "deleted-local" { parts.append("moved to this computer’s Trash") }
        if x.kind == "deleted-remote" { parts.append("in the server’s Deleted files") }
        return parts.joined(separator: " · ")
    }

    var body: some View {
        let a = account
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        let shown = a.activity.filter {
            (kind == "all" || $0.kind == kind || (kind == "deleted" && $0.kind.hasPrefix("deleted")))
                && (q.isEmpty || $0.path.lowercased().contains(q))
        }.prefix(300)
        Page {
            PageHeader(title: "Activity") {
                TextField("Find a file", text: $query).textFieldStyle(.roundedBorder).frame(width: 200)
                Picker("Show", selection: $kind) {
                    Text("All changes").tag("all")
                    Text("Uploaded").tag("uploaded")
                    Text("Downloaded").tag("downloaded")
                    Text("Moved or renamed").tag("moved")
                    Text("Deleted").tag("deleted")
                    Text("Edited in two places").tag("conflict")
                    Text("Folders created").tag("folder")
                }
                .labelsHidden().fixedSize()
                Button("Clear Activity…") { clear(a) }.disabled(a.activity.isEmpty)
            }
            Card(padding: 0) {
                if shown.isEmpty {
                    Text(a.activity.isEmpty ? "Nothing yet. Changes on either side show up here." : "Nothing matches.")
                        .foregroundStyle(Theme.muted).frame(maxWidth: .infinity).padding(.vertical, 28)
                } else {
                    let groups = Dictionary(grouping: Array(shown.enumerated()), by: { Fmt.dayLabel($0.element.time) })
                    let order = shown.map { Fmt.dayLabel($0.time) }.reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
                    ForEach(order, id: \.self) { day in
                        Text(day).font(.callout.weight(.semibold)).foregroundStyle(Theme.muted)
                            .padding(.horizontal, 16).padding(.top, 14).padding(.bottom, 4)
                            .accessibilityAddTraits(.isHeader)
                        ForEach(groups[day] ?? [], id: \.offset) { _, x in row(a, x) }
                    }
                }
            }
        }
    }

    private func row(_ a: Account, _ x: Activity) -> some View {
        let (label, symbol) = Self.kinds[x.kind] ?? (x.kind, "info.circle")
        let gone = x.kind.hasPrefix("deleted")
        return HStack(spacing: 12) {
            FileIcon(name: Rel.name(x.path), dir: x.kind == "folder", size: 26)
            TwoLines(title: Rel.name(x.path), detail: Self.detail(x)).help(x.path)
            Spacer(minLength: 12)
            HStack(spacing: 5) {
                if let symbol { Image(systemName: symbol) } else { SyncIcon(name: "conflict", size: 14) }
                Text(label).lineLimit(1)
            }
            .font(.caption).foregroundStyle(Theme.muted).frame(width: 200, alignment: .leading)
            Text(Fmt.clock(x.time)).font(.caption).foregroundStyle(Theme.muted).monospacedDigit().help(Fmt.when(x.time))
            Menu {
                if !gone {
                    Button("Show in Finder") { item("showItem", a, x.kind == "conflict" ? (x.copy ?? x.path) : x.path) }
                    if x.kind != "folder" { Button("Open") { item("openItem", a, x.path) } }
                    if x.kind == "conflict", let c = x.copy { Button("Open your copy") { item("openItem", a, c) } }
                    Divider()
                }
                Button("Remove from List") { model.send("removeActivity", a.id, Int64(x.time), x.path, x.kind) }
            } label: { Image(systemName: "ellipsis") }
                .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                .accessibilityLabel("More for \(Rel.name(x.path))")
        }
        .padding(.horizontal, 16).padding(.vertical, 7)
    }

    private func item(_ call: String, _ a: Account, _ rel: String) { showOrOpen(model, call, a.id, rel) }

    /// Empties the account's Activity (and the Recent items of the menu bar menu). No file is touched.
    private func clear(_ a: Account) {
        let alert = NSAlert()
        alert.messageText = "Clear activity?"
        alert.informativeText = "Only this list is emptied. Your files stay where they are, on this computer and on the server."
        alert.addButton(withTitle: "Clear Activity")
        alert.addButton(withTitle: "Cancel")
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        model.send("clearActivity", a.id)
    }
}

struct ConflictsPage: View {
    let model: AppModel
    let account: Account
    @State private var selected: String?
    @State private var choice = "both"
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        let a = account
        let have = model.conflictLists[a.id]
        Page {
            PageHeader(title: "Conflicts", subtitle: "Files edited on this computer and on the server before they could sync. Cloudy kept both.")
            if let list = have?.list {
                if list.isEmpty {
                    Card {
                        VStack(spacing: 8) {
                            SyncIcon(name: "synced", size: 36)
                            Text("Nothing to review").font(.title3.weight(.semibold))
                            Text("When a file is edited here and on the server before it could sync, Cloudy keeps both and asks you here.")
                                .foregroundStyle(Theme.muted).multilineTextAlignment(.center)
                        }
                        .frame(maxWidth: .infinity).padding(.vertical, 32)
                    }
                } else {
                    let c = list.first { $0.path == selected } ?? list[0]
                    HStack(alignment: .top, spacing: 16) {
                        Card(padding: 6) {
                            ForEach(list) { x in
                                Button { selected = x.path; choice = "both"; error = nil } label: {
                                    HStack(spacing: 10) {
                                        FileIcon(name: Rel.name(x.path), size: 24)
                                        TwoLines(title: Rel.name(x.path), detail: "\(Rel.place(x.path)) · \(Fmt.when(x.time))")
                                        Spacer()
                                        SyncIcon(name: "conflict", size: 14)
                                    }
                                    .padding(8)
                                    .background(x.path == c.path ? Theme.selected : .clear, in: RoundedRectangle(cornerRadius: 8))
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .accessibilityAddTraits(x.path == c.path ? .isSelected : [])
                            }
                        }
                        .frame(width: 280)
                        detail(a, c)
                    }
                }
            } else {
                Card { Text("Loading…").foregroundStyle(Theme.muted) }
            }
        }
        .task(id: "\(a.id)-\(a.conflicts)") { await model.loadConflicts(a) }
    }

    private func detail(_ a: Account, _ c: ConflictInfo) -> some View {
        let newer: String? = c.server.flatMap { s in s.mtime == c.local.mtime ? nil : (c.local.mtime > s.mtime ? "local" : "server") }
        let options: [(String, String, String)] = [
            ("both", "Keep both", "Both files stay in \(Rel.place(c.path)), side by side. Nothing changes."),
            ("local", "Keep this computer’s", "Your version replaces \(Rel.name(c.path)) on the server. The server’s version stays in its version history."),
            ("server", "Keep the server’s", "Your version goes to the Trash on this computer, so you can still get it back."),
        ]
        let parent = Rel.parent(c.path)
        return Card(padding: 20) {
            HStack(spacing: 12) {
                FileIcon(name: Rel.name(c.path), size: 36)
                VStack(alignment: .leading, spacing: 2) {
                    Text(Rel.name(c.path)).font(.title3.weight(.semibold)).lineLimit(1).truncationMode(.middle)
                    Text("\(model.tilde((a.folder ?? "") + (parent.isEmpty ? "" : "/" + parent))) · edited in two places")
                        .font(.caption).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.middle)
                }
            }
            .padding(.bottom, 16)
            HStack(alignment: .top, spacing: 12) {
                side(title: "This computer", symbol: "laptopcomputer", name: Rel.name(c.copy), info: c.local, newer: newer == "local") {
                    Button("Open") { showOrOpen(model, "openItem", a.id, c.copy) }
                    Button("Show in Finder") { showOrOpen(model, "showItem", a.id, c.copy) }
                }
                side(title: a.host, symbol: "cloud", name: Rel.name(c.path), info: c.server, newer: newer == "server") {
                    if c.server != nil { Button("Open") { showOrOpen(model, "openItem", a.id, c.path) } }
                    Button { model.send("openOnWeb", a.id, c.path) } label: { Label("Version history", systemImage: "arrow.up.right") }
                        .help("Its versions are under ⋯ → Versions")
                }
            }
            Picker("Which to keep", selection: $choice) {
                ForEach(options, id: \.0) { o in
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text(o.1).fontWeight(.medium)
                            if o.0 == "both" { Chip(text: "Recommended", tone: .info) }
                        }
                        Text(o.2).font(.caption).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.vertical, 4)
                    .tag(o.0)
                }
            }
            .pickerStyle(.radioGroup)
            .padding(.top, 16)
            if let error { Text(error).foregroundStyle(Theme.danger).padding(.top, 8) }
            HStack {
                Spacer()
                Button("Decide later") { model.go(.overview) }
                Button(options.first { $0.0 == choice }?.1 ?? "Keep both") { Task { await resolve(a, c) } }
                    .buttonStyle(.borderedProminent).disabled(busy)
            }
            .padding(.top, 16)
        }
    }

    private func side(title: String, symbol: String, name: String, info: ConflictInfo.Side?, newer: Bool,
                      @ViewBuilder buttons: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Label(title, systemImage: symbol).fontWeight(.semibold).lineLimit(1)
                Spacer()
                if newer { Chip(text: "Newer") }
            }
            Text(name).font(.callout.monospaced()).lineLimit(2).truncationMode(.middle)
            if let info {
                Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 4) {
                    GridRow { Text("Modified").foregroundStyle(Theme.muted); Text(Fmt.when(info.mtime)) }
                    GridRow { Text("Size").foregroundStyle(Theme.muted); Text(Fmt.size(info.size)) }
                }
                .font(.callout)
            } else {
                Text("A folder on the server, or no longer on this computer.").font(.caption).foregroundStyle(Theme.muted)
            }
            HStack { buttons() }.controlSize(.small).padding(.top, 4)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .background(Theme.elevated.opacity(0.6), in: RoundedRectangle(cornerRadius: 10))
    }

    private func resolve(_ a: Account, _ c: ConflictInfo) async {
        busy = true
        defer { busy = false }
        do {
            if let e = model.errorOf(try await model.call("resolveConflict", a.id, c.path, choice)) { error = e; return }
            error = nil
            selected = nil
            choice = "both"
            model.conflictLists[a.id] = nil
            await model.loadConflicts(model.account ?? a)
        } catch { self.error = error.localizedDescription }
    }
}
