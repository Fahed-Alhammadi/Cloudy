// Overview: how the account is doing, its numbers, its top folders and the latest changes.
import SwiftUI

/// One folder row: what is synced of it and how it is doing.
struct FolderInfo: Identifiable, Equatable {
    var path: String
    var name: String
    var off: Bool
    var partly: Bool
    var items: Double?
    var bytes: Double?
    var sizeText: String
    var icon: String
    var word: String
    var id: String { path }

    init(_ a: Account, path: String, name: String, x: FolderStats?, serverSize: Double?) {
        self.path = path
        self.name = name
        off = a.isOff(path)
        partly = !off && a.isPartly(path)
        if off { (icon, word) = ("online-only", "Server only") }
        else if let x, x.problems > 0 { (icon, word) = ("failed", Fmt.plural(x.problems, "{count} not synced", "{count} not synced")) }
        else if let x, x.busy > 0 { (icon, word) = ("syncing", "Syncing") }
        else if x == nil { (icon, word) = ("syncing", a.status?.phase == "syncing" ? "Syncing" : "Waiting") }
        else if a.paused { (icon, word) = ("paused", "Paused") }
        else if partly { (icon, word) = ("synced", "Partly synced") }
        else { (icon, word) = ("synced", "Up to date") }
        items = off ? nil : x?.items
        bytes = off ? serverSize : x?.bytes
        if let b = bytes {
            sizeText = partly && (serverSize ?? 0) > b ? "\(Fmt.size(b)) of \(Fmt.size(serverSize))" : Fmt.size(b)
        } else { sizeText = "—" }
    }

    /// The folders inside `dir` ("" = the top): the server's, those only here, and turned-off ones the server lost.
    static func children(_ a: Account, dir: String, server: [ServerFolder]?, local: [String: FolderStats]?) -> [FolderInfo] {
        var names: [String: Double?] = [:]
        for f in server ?? [] { names[f.name] = f.size }
        for (name, x) in local ?? [:] where x.dir && names[name] == nil { names[name] = .some(nil) }
        for e in a.excluded {
            let rest: String? = dir.isEmpty ? e : (Rel.inside(e, dir) ? String(e.dropFirst(dir.count + 1)) : nil)
            if let rest, !rest.contains("/"), names[rest] == nil { names[rest] = .some(nil) }
        }
        return names.keys.sorted { $0.localizedStandardCompare($1) == .orderedAscending }.map { name in
            FolderInfo(a, path: dir.isEmpty ? name : "\(dir)/\(name)", name: name, x: local?[name], serverSize: names[name] ?? nil)
        }
    }
}

struct PauseButton: View {
    let model: AppModel
    let account: Account
    var label = "Pause"
    var body: some View {
        Button { model.send(account.paused ? "resume" : "pause", account.id) } label: {
            Label(account.paused ? "Resume" : label, systemImage: account.paused ? "play.fill" : "pause.fill")
        }
    }
}

struct OverviewPage: View {
    let model: AppModel
    let account: Account

    private var syncing: Bool { account.status?.phase == "syncing" }

    var body: some View {
        let a = account
        let n = model.numbers[a.id]?.value
        let sum = n?.summary
        Page {
            PageHeader(title: "Overview") {
                Button { model.send("openFolder", a.id) } label: { Label("Open folder", systemImage: "folder") }
                if !syncing {
                    Button { model.send("syncNow", a.id) } label: { Label("Sync now", systemImage: "arrow.clockwise") }.disabled(a.paused)
                    PauseButton(model: model, account: a)
                }
            }
            StatusCard(model: model, account: a)
            HStack(spacing: 16) {
                let topDirs = sum.map { $0.top.values.filter(\.dir).count } ?? 0
                Stat(label: "Synced files", symbol: "doc.on.doc", value: sum.map { Fmt.count($0.files) } ?? "—",
                     sub: syncing && (a.status?.total ?? 0) > (a.status?.done ?? 0)
                        ? Fmt.plural((a.status?.total ?? 0) - (a.status?.done ?? 0), "{count} more on the way", "{count} more on the way")
                        : sum != nil ? Fmt.plural(topDirs, "In {count} folder", "In {count} folders") : "")
                Stat(label: "Local size", symbol: "internaldrive", value: sum.map { Fmt.size($0.bytes) } ?? "—",
                     sub: n?.free.map { "\(Fmt.size($0)) free on this disk" } ?? "")
                Stat(label: "Connected to", symbol: "server.rack", value: a.host,
                     sub: [a.secure ? "HTTPS" : "Local network", a.serverVersion.map { "Cloudy server \($0)" }].compactMap { $0 }.joined(separator: " · "),
                     small: true)
            }
            .fixedSize(horizontal: false, vertical: true)
            HStack(alignment: .top, spacing: 16) {
                Card {
                    CardHeader(title: "Sync folders", link: "Choose folders") { model.go(.folders) }
                    FolderSummary(model: model, account: a, sum: sum, max: 6)
                }
                Card {
                    CardHeader(title: "Recent activity", link: "See all") { model.go(.activity) }
                    if a.activity.isEmpty {
                        Text("Nothing yet. Changes on either side show up here.").foregroundStyle(Theme.muted).padding(.vertical, 8)
                    } else {
                        ForEach(Array(a.activity.prefix(5).enumerated()), id: \.offset) { _, x in
                            HStack(spacing: 10) {
                                FileIcon(name: Rel.name(x.path), dir: x.kind == "folder", size: 24)
                                TwoLines(title: Rel.name(x.path), detail: "\(ActivityPage.label(x.kind)) · \(Rel.place(x.path))")
                                Spacer()
                                Text(Fmt.shortWhen(x.time)).font(.caption).foregroundStyle(Theme.muted).monospacedDigit()
                            }
                            .padding(.vertical, 6)
                        }
                    }
                }
            }
            if !a.problems.isEmpty {
                Card {
                    HStack {
                        Text(Fmt.plural(a.problems.count, "{count} item is not synced", "{count} items are not synced")).font(.headline)
                        Spacer()
                        if a.problems.count > 50 { Text("Showing 50 of \(Fmt.count(a.problems.count))").font(.caption).foregroundStyle(Theme.muted) }
                    }
                    .padding(.bottom, 8)
                    ForEach(a.problems.prefix(50), id: \.self) { p in
                        HStack(spacing: 10) {
                            FileIcon(name: Rel.name(p.path), size: 24)
                            TwoLines(title: Rel.name(p.path), detail: "\(Rel.place(p.path)) · \(p.message)")
                        }
                        .padding(.vertical, 4)
                    }
                }
            }
        }
        .task(id: a.id) {
            await model.loadFolders(a)
            while !Task.isCancelled {
                await model.loadNumbers(model.account ?? a)
                try? await Task.sleep(for: .seconds(model.account?.status?.phase == "syncing" ? 2 : 10))
            }
        }
    }

    /// The big line on the status card and the one under it.
    static func headline(_ model: AppModel, _ a: Account) -> (String, String) {
        let s = a.status
        let last = s?.lastSync.map { "Last synced \(Fmt.when($0))" }
        switch s?.phase {
        case "auth": return ("Cloudy signed you out", "Sign in again to keep \(model.tilde(a.folder)) in sync.")
        case "offline": return ("Can’t reach the server", a.statusDetail.map { "Cloudy keeps trying. \($0)" } ?? "Cloudy keeps trying.")
        case "error": return (a.statusText, a.statusDetail ?? "")
        default: break
        }
        if s?.phase == "paused" || a.paused {
            return ("Syncing is paused", ["Changes wait until you resume.", last].compactMap { $0 }.joined(separator: " · "))
        }
        if let s, s.phase == "syncing" {
            return s.total > 0
                ? (Fmt.plural(s.total, "Syncing {count} item", "Syncing {count} items"), "\(Fmt.count(s.done)) of \(Fmt.count(s.total)) done")
                : ("Checking for changes…", "")
        }
        if s == nil { return ("Starting…", "") }
        let watching = "Watching \(model.tilde(a.folder)) for changes"
        if !a.problems.isEmpty {
            return (Fmt.plural(a.problems.count, "{count} item could not be synced", "{count} items could not be synced"),
                    [last, watching].compactMap { $0 }.joined(separator: " · "))
        }
        return ("Everything is up to date", [last, watching].compactMap { $0 }.joined(separator: " · "))
    }
}

struct StatusCard: View {
    let model: AppModel
    let account: Account
    var body: some View {
        let a = account
        let s = a.status
        let (title, sub) = OverviewPage.headline(model, a)
        let progress = s?.phase == "syncing" && (s?.total ?? 0) > 0
        Card(padding: 20) {
            HStack(alignment: .top, spacing: 14) {
                SyncIcon(name: a.tone.icon, size: 32)
                VStack(alignment: .leading, spacing: 6) {
                    Text(title).font(.title3.weight(.semibold))
                    if !sub.isEmpty { Text(sub).foregroundStyle(Theme.muted).lineLimit(2).truncationMode(.middle) }
                    if progress, let s {
                        Bar(value: Double(s.done) / Double(max(1, s.total))).padding(.top, 4)
                        if let c = s.current { Text(c).font(.caption).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.middle) }
                    }
                }
                Spacer(minLength: 12)
                VStack(alignment: .trailing, spacing: 8) {
                    if a.conflicts > 0 {
                        Button { model.go(.conflicts) } label: {
                            Chip(text: Fmt.plural(a.conflicts, "{count} edit to review", "{count} edits to review"), tone: .warning,
                                 symbol: "exclamationmark.triangle.fill")
                        }
                        .buttonStyle(.plain)
                    }
                    if s?.phase == "auth" {
                        Button("Sign in again") { model.send("signInAgain", a.id) }.buttonStyle(.borderedProminent)
                    }
                    if s?.phase == "syncing" { PauseButton(model: model, account: a, label: "Pause syncing") }
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Status")
    }
}

struct Stat: View {
    let label: String
    let symbol: String
    let value: String
    let sub: String
    var small = false
    var body: some View {
        Card(fill: true) {
            Label(label, systemImage: symbol).font(.callout).foregroundStyle(Theme.muted)
            Text(value).font(.system(size: small ? 17 : 26, weight: .semibold)).lineLimit(1).truncationMode(.middle)
                .padding(.top, 6).monospacedDigit()
            Text(sub.isEmpty ? " " : sub).font(.caption).foregroundStyle(Theme.muted).lineLimit(1).padding(.top, 2)
        }
    }
}

/// The top folders on Overview (a few of them).
struct FolderSummary: View {
    let model: AppModel
    let account: Account
    let sum: Summary?
    let max: Int
    var body: some View {
        let sf = model.serverFolders[account.id]
        let list = FolderInfo.children(account, dir: "", server: sf?.value, local: sum?.top)
        if list.isEmpty {
            Text(sf?.error.map { "Could not load the folders: \($0)" }
                 ?? (sf != nil || sum != nil ? "No folders yet. Files at the top of My files are synced." : "Loading…"))
                .foregroundStyle(Theme.muted).padding(.vertical, 8)
        } else {
            ForEach(list.prefix(max)) { f in
                HStack(spacing: 10) {
                    FileIcon(name: f.name, dir: true, size: 24)
                    TwoLines(title: f.name, detail: f.off ? "Kept only on the server"
                             : [f.items.map { Fmt.plural($0, "{count} item", "{count} items") }, f.bytes.map { Fmt.size($0) }].compactMap { $0 }.joined(separator: " · "))
                    Spacer()
                    HStack(spacing: 5) { SyncIcon(name: f.icon, size: 14); Text(f.off ? "Not synced" : f.word) }
                        .font(.caption).foregroundStyle(Theme.muted)
                }
                .padding(.vertical, 6)
            }
            if list.count > max {
                Button(Fmt.plural(list.count - max, "{count} more folder", "{count} more folders")) { model.go(.folders) }
                    .buttonStyle(.link).padding(.top, 4)
            }
        }
    }
}
