import SwiftUI

/// The sheet shown by "Share to Cloudy": the files, the destination folder (remembered), and Upload.
struct ShareView: View {
    let model: ShareModel
    /// The sheet's own folder with the copies.
    let work: URL
    let done: () -> Void

    @State private var folder = Folder.remembered()
    @State private var uploading = false
    @State private var progress = 0
    @State private var fraction = 0.0
    @State private var finished = false
    @State private var error: String?
    /// Files that are already on the server: "Upload" after an error goes on with the rest.
    @State private var uploaded = Set<UUID>()
    /// Folders already made on the server (key → id): "Upload" after an error doesn't make them again.
    @State private var made: [String: Int64] = [:]
    /// A top folder whose creation got no answer (key → the name sent): on the next try a folder of that name that is
    /// still empty is the one made then, not someone else's.
    @State private var unanswered: [String: String] = [:]
    /// Files the server refused on their own (a name it doesn't take, …): the rest still goes, these are listed at
    /// the end with the reason.
    @State private var refused: [UUID: String] = [:]
    @State private var makingFolders = false
    @State private var task: Task<Void, Never>?
    @State private var closed = false
    /// A `SharePlan` was written.
    @State private var noted = false
    @State private var handed = false

    private var items: [SharedItem] { model.items ?? [] }
    private var signedIn: Bool { model.account == .signedIn }
    private var roots: [SharedFolder] { model.folders.filter { $0.parent == nil } }
    private var nothing: Bool { items.isEmpty && model.folders.isEmpty }

    var body: some View {
        NavigationStack {
            List {
                Group {
                if model.account == .unreadable {
                    Section { Label("Cloudy can't read your sign-in right now. Unlock this iPhone, then share again.", systemImage: "exclamationmark.triangle") }
                } else if !signedIn {
                    Section { Label("Sign in to Cloudy first, then share again.", systemImage: "person.crop.circle.badge.exclamationmark") }
                } else if model.lockFailed {
                    Section { Label("Cloudy is locked. Nothing was uploaded.", systemImage: "lock.fill") }
                } else if model.locked {
                    // App lock: nothing of the account (not even the remembered folder's name) before Face ID.
                    Section { Label("Cloudy is locked", systemImage: "lock.fill") }
                } else if model.items == nil {
                    Section {
                        HStack(spacing: 12) {
                            ProgressView()
                            Text("Preparing files…").foregroundStyle(CloudyColor.textMuted)
                        }
                    }
                } else if nothing {
                    Section { Label("Nothing to upload", systemImage: "tray") }
                } else {
                    Section(titled: "Folder") {
                        NavigationLink {
                            FolderList(id: 0, name: String(localized: "Files")) { picked in
                                // Folders made for the old choice stay there; the next Upload makes them again in the new
                                // one, with all their files.
                                if picked.id != folder.id {
                                    made = [:]
                                    uploaded.subtract(items.filter { $0.root != nil }.map(\.id))
                                }
                                folder = picked
                                folder.remember()
                            }
                        } label: {
                            Label(shownName(folder.name), systemImage: "folder").foregroundStyle(.primary)
                        }
                    }
                    Section(titled: "Files") {
                        ForEach(roots) { root in
                            let files = items.filter { $0.root == root.key }
                            let done = made[root.key] != nil && files.allSatisfy { uploaded.contains($0.id) }
                            HStack {
                                Image(systemName: done ? "checkmark.circle.fill" : "folder.fill")
                                    .foregroundStyle(done ? AnyShapeStyle(CloudyColor.successText) : AnyShapeStyle(.tint)).frame(width: 24)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(shownName(root.name)).lineLimit(1).truncationMode(.middle)
                                    Text(files.count == 1 ? String(localized: "1 file") : String(localized: "\(files.count) files"))
                                        .font(.footnote).foregroundStyle(CloudyColor.textMuted)
                                }
                                Spacer()
                                Text(files.reduce(0) { $0 + $1.size }.formatted(.byteCount(style: .file)))
                                    .foregroundStyle(CloudyColor.textMuted).font(.footnote)
                            }
                            .accessibilityElement(children: .combine)
                        }
                        ForEach(items.filter { $0.root == nil }) { item in
                            HStack {
                                Image(systemName: uploaded.contains(item.id) ? "checkmark.circle.fill" : icon(for: item.name))
                                    .foregroundStyle(uploaded.contains(item.id) ? AnyShapeStyle(CloudyColor.successText) : AnyShapeStyle(.tint)).frame(width: 24)
                                Text(shownName(item.name)).lineLimit(1).truncationMode(.middle)
                                Spacer()
                                Text(item.size.formatted(.byteCount(style: .file))).foregroundStyle(CloudyColor.textMuted).font(.footnote)
                            }
                        }
                    }
                }
                if let error {
                    Section { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(CloudyColor.dangerText) }
                }
                }
                .cloudyRows()
            }
            .groupedBackground()
            .navigationTitle("Upload to Cloudy")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                // Also stops a running upload (a big video can take minutes). The extension may end before the app's
                // DELETE of the partial upload goes out; the server removes unfinished uploads after a day anyway.
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { task?.cancel(); close() } }
                ToolbarItem(placement: .confirmationAction) {
                    if finished {
                        Button("Done", action: close)
                    } else {
                        Button(action: upload) { Text("Upload").bold() }.disabled(!signedIn || model.locked || nothing || uploading || handed)
                    }
                }
            }
            .overlay {
                if handed {
                    Label("Cloudy goes on with the upload", systemImage: "arrow.up.circle.fill").font(.headline)
                        .padding(20).background(CloudyColor.sheetCell, in: RoundedRectangle(cornerRadius: CloudyRadius.panel, style: .continuous))
                    .shadow(color: .black.opacity(0.18), radius: 20, y: 8)
                } else if uploading {
                    VStack(spacing: 12) {
                        if makingFolders {
                            ProgressView()
                            Text("Creating folders…").font(.footnote).foregroundStyle(CloudyColor.textMuted)
                        } else {
                            ProgressView(value: fraction).frame(width: 200)
                            Text("Uploading \(min(progress + 1, max(items.count, 1))) of \(items.count)…").font(.footnote).foregroundStyle(CloudyColor.textMuted)
                        }
                    }
                    .padding(24)
                    .background(CloudyColor.sheetCell, in: RoundedRectangle(cornerRadius: CloudyRadius.panel, style: .continuous))
                    .shadow(color: .black.opacity(0.18), radius: 20, y: 8)
                } else if finished {
                    Label("Uploaded", systemImage: "checkmark.circle.fill").font(.title3).foregroundStyle(CloudyColor.successText)
                        .padding(20).background(CloudyColor.sheetCell, in: RoundedRectangle(cornerRadius: CloudyRadius.panel, style: .continuous))
                    .shadow(color: .black.opacity(0.18), radius: 20, y: 8)
                }
            }
        }
    }

    /// The app has the files now and sends them.
    private func handOver() {
        uploading = false
        makingFolders = false
        handed = true
        Task {
            try? await Task.sleep(for: .seconds(1.8))
            close()
        }
    }

    /// Ends the extension once: Cancel or Done during the short "Uploaded" pause must not complete the request twice.
    private func close() {
        guard !closed else { return }
        closed = true
        done()
    }

    private func icon(for name: String) -> String {
        switch (name as NSString).pathExtension.lowercased() {
        case "jpg", "jpeg", "png", "heic", "gif", "webp": return "photo"
        case "mov", "mp4", "m4v": return "film"
        case "pdf": return "doc.richtext"
        case "zip": return "doc.zipper"
        default: return "doc"
        }
    }

    private func upload() {
        guard signedIn, !model.locked else { return }
        uploading = true
        error = nil
        let count = Double(max(items.count, 1))
        task = Task {
            // Says every few seconds that the sheet is alive (iOS stops this too when it stops the sheet).
            let beat = Task {
                while !Task.isCancelled {
                    // Back after iOS had stopped the sheet, and the app has the files: a request still open here ends, or
                    // its files would be stored twice.
                    if takenOver { task?.cancel(); return }
                    SharePlan.alive(work)
                    try? await Task.sleep(for: .seconds(SharePlan.beat))
                }
            }
            defer { beat.cancel() }
            do {
                refused = [:]
                let todo = items.enumerated().filter { !uploaded.contains($0.element.id) }
                // /api/me: the root folder, and whether the server takes many small files in one request (server 2.3+).
                var me: User?
                if folder.id == 0 || model.user == nil {
                    me = try await API.shared.get("/api/me")
                } else if todo.count > 1 || !model.folders.isEmpty {
                    me = try? await API.shared.get("/api/me")
                }
                model.user = model.user ?? me?.id
                let target = folder.id == 0 ? me?.rootId ?? 0 : folder.id
                let limits = API.shared.batchLimits(me?.uploadBatch)
                note(target)
                noted = true
                // The shared folders first, each with everything inside it, parents before their contents.
                makingFolders = true
                for f in model.folders where made[f.key] == nil {
                    guard let parent = f.parent.map({ made[$0] }) ?? target else { continue }
                    made[f.key] = try await API.shared.makeShared(f.name, in: parent, inside: f.parent != nil, asked: unanswered[f.key]) {
                        unanswered[f.key] = $0
                        if !takenOver { note(target) }
                    }
                    if takenOver { return handOver() }
                    note(target)
                }
                makingFolders = false
                var k = 0
                while k < todo.count {
                    // The next file, and when it is small, the small files right after it (up to the server's limits).
                    var group = [todo[k]]
                    if let limits, todo[k].element.size <= limits.bytes {
                        var bytes = todo[k].element.size
                        while k + group.count < todo.count, group.count < limits.files,
                              bytes + todo[k + group.count].element.size <= limits.bytes {
                            bytes += todo[k + group.count].element.size
                            group.append(todo[k + group.count])
                        }
                    }
                    k += group.count
                    if takenOver { return handOver() }
                    if group.count > 1, try await sendBatch(group, to: target, count: count) {
                        if takenOver { return handOver() }
                        note(target)
                        continue
                    }
                    for (i, item) in group {
                        try await sendOne(i, item, to: target, count: count)
                        if takenOver { return handOver() }
                        note(target)
                    }
                }
                if !refused.isEmpty {
                    let lines = items.compactMap { item in refused[item.id].map { "\(shownName(item.name)): \($0)" } }
                    self.error = (refused.count == 1 ? String(localized: "1 file was not uploaded:")
                                  : String(localized: "\(refused.count) files were not uploaded:"))
                        + "\n" + lines.prefix(10).joined(separator: "\n")
                    uploading = false
                    return
                }
                finished = true
                // Close by itself once the result was seen; "Done" also works.
                try? await Task.sleep(for: .seconds(1.2))
                close()
            } catch where takenOver && !closed {
                return handOver()
            } catch is CancellationError {
            } catch let e as URLError where e.code == .cancelled {
            } catch let e as APIError where e.status == 401 && e.said {
                self.error = String(localized: "Sign in to Cloudy first, then share again.") // token revoked or expired
            } catch let e as APIError where e.status == 404 && e.said && folder.id != 0 {
                // The remembered folder was deleted (or belongs to another account): pick again.
                folder = Folder(id: 0, name: String(localized: "Files"))
                folder.remember()
                // The folders made inside it went with it: the next Upload makes them again, with all their files.
                made = [:]
                uploaded.subtract(items.filter { $0.root != nil }.map(\.id))
                self.error = String(localized: "The folder no longer exists. Choose another one.")
            } catch {
                self.error = errorText(error)
            }
            uploading = false
            makingFolders = false
        }
    }

    /// Notes what is still to be sent, for the app to go on with when this sheet ends early.
    private func note(_ target: Int64) {
        SharePlan(server: API.shared.server, user: model.user, target: target,
                  folders: model.folders.map { .init(key: $0.key, name: $0.name, parent: $0.parent, id: made[$0.key], asked: unanswered[$0.key]) },
                  files: items.filter { !uploaded.contains($0.id) && refused[$0.id] == nil }.map {
                      .init(path: String($0.url.standardizedFileURL.path.dropFirst(work.standardizedFileURL.path.count + 1)), name: $0.name, size: $0.size, folder: $0.folder)
                  }).write(work)
    }

    /// The app took the rest over while iOS had stopped this sheet.
    private var takenOver: Bool { noted && !SharePlan.exists(work) }

    /// Where a file goes: its folder made above, else the chosen folder.
    private func parent(of item: SharedItem, _ target: Int64) -> Int64 {
        item.folder.flatMap { made[$0] } ?? target
    }

    private func sendOne(_ i: Int, _ item: SharedItem, to target: Int64, count: Double) async throws {
        progress = i
        fraction = Double(i) / count
        do {
            _ = try await API.shared.upload(parent(of: item, target), name: item.name, file: item.url, keepBoth: true) { sent, total in
                let part = total > 0 ? Double(sent) / Double(total) : 1
                DispatchQueue.main.async { fraction = (Double(i) + part) / count }
            }
        } catch let e as APIError where e.refusesOneFile {
            refused[item.id] = e.message
            return
        }
        uploaded.insert(item.id)
    }

    /// Sends several small files in one request. False: the request as a whole failed (network, server error, a server
    /// without batches): nothing of it was stored, and the caller sends the files one by one. A file the server refused
    /// on its own is noted in `refused`; any other failure of a file is thrown.
    private func sendBatch(_ group: [(offset: Int, element: SharedItem)], to target: Int64, count: Double) async throws -> Bool {
        let first = group[0].offset
        progress = first
        fraction = Double(first) / count
        let results: [API.BatchResult]
        do {
            results = try await API.shared.uploadBatch(group.map { API.BatchFile(parentId: parent(of: $0.element, target), name: $0.element.name, file: $0.element.url) }) { sent, total in
                let part = total > 0 ? Double(sent) / Double(total) : 1
                DispatchQueue.main.async {
                    progress = first + min(Int(part * Double(group.count)), group.count - 1)
                    fraction = (Double(first) + part * Double(group.count)) / count
                }
            }
        } catch is CancellationError {
            throw CancellationError()
        } catch let e as URLError where e.code == .cancelled {
            throw e
        } catch let e as APIError where e.refusesAll {
            throw e
        } catch {
            return false
        }
        var stop: Error?
        var skip = Set<UUID>()
        for (item, result) in zip(group, results) {
            switch result {
            case .stored: uploaded.insert(item.element.id)
            case .failed(let e):
                if e.refusesOneFile {
                    refused[item.element.id] = e.message
                    skip.insert(item.element.id)
                } else {
                    stop = stop ?? e
                }
            case .resend: break // the answer was lost and it isn't on the server: sent on its own below
            }
        }
        if let stop { throw stop }
        for (i, item) in group where !uploaded.contains(item.id) && !skip.contains(item.id) {
            try await sendOne(i, item, to: target, count: count)
        }
        return true
    }
}

/// Destination folder; id 0 = the root ("Files").
struct Folder {
    var id: Int64
    var name: String

    static func remembered() -> Folder {
        let d = UserDefaults(suiteName: appGroup)
        let id = d?.object(forKey: "shareFolderId") as? Int64 ?? 0
        return Folder(id: id, name: id == 0 ? String(localized: "Files") : (d?.string(forKey: "shareFolderName") ?? String(localized: "Files")))
    }

    func remember() {
        let d = UserDefaults(suiteName: appGroup)
        d?.set(id, forKey: "shareFolderId")
        d?.set(name, forKey: "shareFolderName")
    }
}

/// Folders inside one folder, each opening the next level; "Choose this folder" picks the one shown.
private struct FolderList: View {
    let id: Int64
    let name: String
    let pick: (Folder) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var folders: [FileNode]?
    @State private var realId: Int64 = 0
    @State private var error: String?

    var body: some View {
        List {
            Group {
            Section {
                Button { pick(Folder(id: realId, name: name)); dismiss() } label: {
                    Label("Choose this folder", systemImage: "checkmark.circle")
                }
                .disabled(folders == nil)
            }
            if let folders {
                Section {
                    if folders.isEmpty { Text("No folders").foregroundStyle(CloudyColor.textMuted) }
                    ForEach(folders) { f in
                        NavigationLink { FolderList(id: f.id, name: f.name, pick: pick) } label: { Label(shownName(f.name), systemImage: "folder") }
                    }
                }
            } else if let error {
                Section { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(CloudyColor.dangerText) }
            } else {
                Section { ProgressView() }
            }
            }
            .cloudyRows()
        }
        .groupedBackground()
        .navigationTitle(shownName(name))
        .navigationBarTitleDisplayMode(.inline)
        .task {
            do {
                var target = id
                if target == 0 {
                    let me: User = try await API.shared.get("/api/me")
                    target = me.rootId ?? 0
                }
                realId = target
                let listing = try await API.shared.node(target)
                folders = (listing.children ?? []).filter(\.isDir).sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
            } catch {
                self.error = errorText(error)
            }
        }
    }
}
