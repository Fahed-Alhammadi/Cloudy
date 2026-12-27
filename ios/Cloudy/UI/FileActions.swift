import SwiftUI

/// Per-screen state for acting on files: open (Quick Look), send to other apps, rename, move/copy,
/// favorite, share and delete, one file or several (multi-select, the same as on Android and the web).
/// Attach with `.fileActions(actions)` and `.selectionMode(actions, items:)`; rows use `menu(for:)`.
@Observable
final class FileActions {
    struct Transfer: Identifiable {
        let id = UUID()
        let nodes: [FileNode]
        let copy: Bool
    }

    var renaming: FileNode?
    var renameText = ""
    var transferring: Transfer?
    var sharing: FileNode?
    /// Files on their way to the trash: screens leave them out of their lists at once (see `trash`).
    var gone = Set<Int64>()
    /// Those of `gone` the server has dealt with. A screen notes them when it asks for its list and calls `forget`
    /// when that list arrives: only a list asked for after the server's answer is sure to be without them. (Clearing
    /// `gone` after a reload that failed put the file back on screen, from the old list.)
    private(set) var confirmed = Set<Int64>()

    @MainActor
    func forget(_ ids: Set<Int64>) {
        guard !ids.isEmpty else { return }
        gone.subtract(ids)
        outOfRecent.subtract(ids)
        confirmed.subtract(ids)
    }
    var leaving: FileNode?
    /// Counted up by an empty folder's "Add Files": the "+" opens its sheet.
    var wantsAdd = 0
    /// Whether the user may rename, move or delete a file here (edit on its folder); the screen sets it. Without
    /// it the menus show those three dimmed, with the reason (they never just go missing: App Review 2.5.19).
    var canModify: (FileNode) -> Bool = { _ in true }
    /// The screen shows a saved copy (no connection): the reason nothing can be changed here.
    var offline = false
    /// Files shown as last seen while others on the screen came from the server (Available Offline).
    var lastSeen = Set<Int64>()
    /// The screen is the file's own folder. Elsewhere (Home, Search, Favorites…) others' files can't be changed even
    /// with edit access: their folder is the place for that.
    var inFolder = false
    /// Why rename, move and delete are dimmed for this file, said in the menus next to them.
    func cannotModify(_ node: FileNode) -> LocalizedStringKey {
        if offline || lastSeen.contains(node.id) { return "Not possible while offline" }
        // Shared directly: its folder is the owner's and out of reach.
        if node.shareId != nil { return "Only the owner can move, rename or delete this" }
        return inFolder ? "Needs edit access to this folder" : "Only from its folder, with edit access"
    }
    /// The Favorites list sets this: a file whose star is removed leaves the list in the same step.
    var unstarredLeave = false
    /// Multi-select: started from a file's menu ("Select"); taps then tick files.
    var selecting = false
    var selection = Set<Int64>()
    /// The selection as a List takes it. Outside multi-select it stays empty: a List also "selects" the row that was
    /// tapped to open a folder, and that row then stayed gray after coming back (Favorites, Shared with you).
    var ticked: Binding<Set<Int64>> {
        Binding(get: { self.selection }, set: { if self.selecting { self.selection = $0 } })
    }
    var downloading: FileNode?
    /// The file open in the viewer (`PreviewView`) and its downloaded copy.
    struct Preview: Identifiable {
        let id = UUID()
        let node: FileNode
        let url: URL
    }
    var previewing: Preview?
    /// What the viewer asked for on its way out (rename, move…): run once it has closed.
    var afterPreview: (() -> Void)?
    var shareItem: ShareItem?
    var error: String?
    /// Called after a change so the screen reloads (live updates usually do it too).
    var changed: () async -> Void = {}
    /// Haptics: counted up when files became favorites / went to the trash (or a share was left); `.fileActions` plays them.
    var starred = 0
    var removed = 0
    /// Recent lists: opening a file moves it to the top, so the list reloads when the viewer closes.
    var reloadAfterPreview = false
    /// The Recent list ("See All") sets this: the selection bar offers "Remove" (from Recent) there.
    var recentList = false
    /// Files taken out of Recent here: the Recent lists leave them out at once, before the server answers (a swipe
    /// that removes a row must change the list's data in the same step). Not `gone`: the file itself stays, and Home
    /// shows it under Favorites all the same.
    var outOfRecent = Set<Int64>()
    /// The server can take files out of Recent (2.13+); older servers only have Delete.
    var canRemoveRecent: Bool { Session.shared.user?.recentRemove == true }
    private var task: Task<Void, Never>?
    private var taskId: UUID?

    /// Downloads (or reuses the cached copy) and shows the file in the viewer, which uses Quick Look: images, video,
    /// audio, PDF and office documents all preview natively.
    @MainActor
    func open(_ node: FileNode) {
        fetch(node) {
            self.previewing = Preview(node: node, url: $0)
            API.shared.noteOpened(node.id)
        }
    }

    /// Hands the file to the share sheet (Save to Files, Mail, Messages, other apps…). Folders go as ZIP.
    @MainActor
    func export(_ node: FileNode) { fetch(node) { self.shareItem = ShareItem(items: [$0]) } }

    @MainActor
    private func fetch(_ node: FileNode, then: @escaping (URL) -> Void) {
        task?.cancel()
        downloading = node
        let me = UUID()
        taskId = me
        task = Task {
            do {
                let url = try await FileCache.fetch(node)
                if !Task.isCancelled { then(url) }
            } catch is CancellationError {
            } catch let e as URLError where e.code == .cancelled {
            } catch {
                self.error = actionErrorText(error)
            }
            // A download that was replaced by a newer one must not hide the newer one's progress.
            if taskId == me { downloading = nil }
        }
    }

    /// Sends several files to the share sheet at once (folders are skipped: they would each become a ZIP).
    @MainActor
    func exportMany(_ nodes: [FileNode]) {
        let files = nodes.filter { !$0.isDir }
        guard let first = files.first else { error = String(localized: "Folders can't be sent. Select files."); return }
        task?.cancel()
        downloading = files.count == 1 ? first : FileNode(id: 0, name: String(localized: "\(files.count) files"), isDir: false)
        let me = UUID()
        taskId = me
        task = Task {
            do {
                var urls: [URL] = []
                for n in files { urls.append(try await FileCache.fetch(n)) }
                if !Task.isCancelled { shareItem = ShareItem(items: urls) }
            } catch is CancellationError {
            } catch let e as URLError where e.code == .cancelled {
            } catch {
                self.error = actionErrorText(error)
            }
            if taskId == me { downloading = nil }
        }
    }

    /// `more`: further files to tick at once (Debug screenshots).
    @MainActor
    func select(_ node: FileNode, more: [Int64] = []) {
        withAnimation { selecting = true }
        // A List clears its selection when it switches to edit mode, so tick the file once that has happened.
        DispatchQueue.main.async { self.selection = Set([node.id] + more) }
    }

    /// The bar's "Select": multi-select with nothing ticked yet.
    @MainActor
    func startSelecting() {
        selection = []
        withAnimation { selecting = true }
    }

    @MainActor
    func endSelection() {
        withAnimation { selecting = false }
        selection = []
    }

    /// Runs `work` on each file, then ends the selection and reloads; reports how many failed.
    /// `counting`: the haptic counter to bump when at least one file went through. `leaving`: the files leave the
    /// screen's list with it (a star removed under Favorites), at once; a file it failed for comes back.
    @MainActor
    func runEach(_ nodes: [FileNode], counting: ReferenceWritableKeyPath<FileActions, Int>? = nil, leaving: Bool = false,
                 _ work: @escaping (FileNode) async throws -> Void) {
        endSelection()
        if leaving { withAnimation { gone.formUnion(nodes.map(\.id)) } }
        Task {
            var failed = 0
            var reason = ""
            for n in nodes {
                do {
                    try await work(n)
                    if leaving { confirmed.insert(n.id) }
                } catch {
                    failed += 1
                    reason = actionErrorText(error)
                    if leaving { withAnimation { _ = gone.remove(n.id) } }
                }
            }
            if failed > 0 { self.error = nodes.count == 1 ? reason : String(localized: "\(failed) failed: \(reason)") }
            if let counting, failed < nodes.count { self[keyPath: counting] += 1 }
            await changed()
        }
    }

    /// Moves files to the trash straight away, without a question (they can be restored from Deleted files; only
    /// deleting from there asks). The files leave the screen's list in the same step: a List row removed on screen
    /// (the swipe's Delete does that by itself) while the file was still in the screen's data made the next reload
    /// crash the app ("invalid number of items in section"). A file the server refused comes back.
    @MainActor
    func trash(_ nodes: [FileNode]) {
        guard !nodes.isEmpty else { return }
        let ids = Set(nodes.map(\.id))
        if selecting { endSelection() }
        withAnimation { gone.formUnion(ids) }
        Task {
            var failed = Set<Int64>()
            var reason = ""
            for n in nodes {
                do { try await API.shared.delete(n.id) } catch { failed.insert(n.id); reason = actionErrorText(error) }
            }
            if !failed.isEmpty {
                withAnimation { gone.subtract(failed) }
                if nodes.count == 1, let n = nodes.first {
                    self.error = String(localized: "\"\(isolated(n.name))\" could not be moved to the trash.") + " " + reason
                } else {
                    self.error = String(localized: "\(failed.count) failed: \(reason)")
                }
            }
            if failed.count < nodes.count { removed += 1 }
            // What was kept offline of them goes too: the file is in the trash now.
            Offline.shared.unpin(ids.subtracting(failed))
            // The screen's next list no longer has them; it forgets them then, so a file restored later shows again.
            confirmed.formUnion(ids.subtracting(failed))
            await changed()
        }
    }

    /// "Remove from Recent": only the person's Recent changes, the files stay where they are ("Delete" is the one that
    /// moves them to the trash). A file comes back to Recent when it is opened, added or changed again.
    @MainActor
    func removeFromRecent(_ nodes: [FileNode]) {
        guard !nodes.isEmpty else { return }
        let ids = Set(nodes.map(\.id))
        if selecting { endSelection() }
        withAnimation { outOfRecent.formUnion(ids) }
        Task {
            var failed = Set<Int64>()
            var reason = ""
            for n in nodes {
                do { try await API.shared.removeRecent(n.id) } catch { failed.insert(n.id); reason = actionErrorText(error) }
            }
            if !failed.isEmpty {
                withAnimation { outOfRecent.subtract(failed) }
                if nodes.count == 1, let n = nodes.first {
                    self.error = String(localized: "\"\(isolated(n.name))\" could not be removed from Recent.") + " " + reason
                } else {
                    self.error = String(localized: "\(failed.count) failed: \(reason)")
                }
            }
            // Forgotten here only when a list asked for after the server's answer arrives (see `confirmed`): a reload
            // that failed kept the old list, and the rows came back.
            confirmed.formUnion(ids.subtracting(failed))
            await changed()
        }
    }

    @MainActor
    func cancelDownload() {
        task?.cancel()
        downloading = nil
    }

    @MainActor
    func run(_ work: @escaping () async throws -> Void) {
        Task {
            do {
                try await work()
                await changed()
            } catch {
                self.error = actionErrorText(error)
            }
        }
    }

    /// Adds or removes the file's star. In the Favorites list a file that loses its star leaves at once (`gone`), before
    /// the server answers; it comes back if the server refused.
    /// `refused`: called when it did not work (the viewer puts its own star back).
    @MainActor
    func setFavorite(_ node: FileNode, _ on: Bool, refused: @escaping () -> Void = {}) {
        let leaves = unstarredLeave && !on
        if leaves { withAnimation { _ = gone.insert(node.id) } }
        Task {
            do {
                try await API.shared.setFavorite(node.id, on)
                if on { starred += 1 }
            } catch {
                self.error = actionErrorText(error)
                refused()
                if leaves { withAnimation { _ = gone.remove(node.id) } }
                return
            }
            // The screen's next list no longer has it; it forgets it then, so a file starred again later shows.
            if leaves { confirmed.insert(node.id) }
            await changed()
        }
    }

    /// "Make available offline" / "Remove offline copy". The mark shows (or goes) at once; the download runs in the
    /// background, also after this screen is left, and only what stopped it comes back here.
    @MainActor
    func setOffline(_ node: FileNode, _ on: Bool) {
        guard on else {
            withAnimation { Offline.shared.unpin(node.id) }
            return
        }
        let download = Offline.shared.pin(node)
        Task {
            do { try await download.value } catch is CancellationError {} catch { self.error = actionErrorText(error) }
        }
    }

    /// Whether a text file's content may be saved: the server's own answer when the listing has one (shared with you,
    /// search results), otherwise the same edit permission as rename/move/delete.
    func canEditContent(_ node: FileNode) -> Bool { node.canEdit ?? canModify(node) }

    /// Only the owner can share a file (the server answers 403 to everyone else).
    func isOwner(_ node: FileNode) -> Bool { node.owner == nil || node.owner == Session.shared.user?.id }

    /// The row's ⋯ menu and long-press menu: the same labels, order and groups as the viewer's actions sheet
    /// (`FileActionsSheet`), with Select and Open first. What the person can't do stays listed, dimmed, under the
    /// reason; `inEditor`: the text editor's menu, where there is nothing to select or open; `explain: false` leaves it out (VoiceOver's list of actions, which can't show why: "⋯" does).
    @MainActor @ViewBuilder
    func menu(for node: FileNode, recent: Bool = false, explain: Bool = true, inEditor: Bool = false) -> some View {
        let modify = canModify(node)
        let leave = node.shareId != nil && node.shareType == "user"
        if !inEditor {
            Section {
                Button { self.select(node) } label: { Label("Select", systemImage: "checkmark.circle") }
                if !node.isDir {
                    Button { self.open(node) } label: { Label("Open", systemImage: "eye") }
                }
            }
        }
        Section {
            if isOwner(node) { self.sharingItems(node) }
            Button { self.export(node) } label: { Label("Send a Copy", systemImage: "square.and.arrow.up") }
        }
        if explain && !isOwner(node) {
            Section("Only the owner can share this") { self.sharingItems(node).disabled(true) }
        }
        Section {
            if Offline.shared.isPinned(node.id) {
                Button { self.setOffline(node, false) } label: { Label("Remove Offline Copy", systemImage: "xmark.circle") }
            } else {
                Button { self.setOffline(node, true) } label: { Label("Make Available Offline", systemImage: "arrow.down.circle") }
            }
            Button { self.setFavorite(node, !node.isFavorite) } label: {
                node.isFavorite ? Label("Remove from Favorites", systemImage: "star.slash") : Label("Add to Favorites", systemImage: "star")
            }
            // Shown from Recent: out of Recent only, nothing happens to the file.
            if recent && canRemoveRecent { self.recentItem(node) }
        }
        if explain && recent && !canRemoveRecent {
            Section("Needs Cloudy server 2.13 or later") { self.recentItem(node).disabled(true) }
        }
        Section {
            if modify { self.changeItems(node) }
            Button { self.transferring = Transfer(nodes: [node], copy: true) } label: { Label("Copy", systemImage: "doc.on.doc") }
        }
        if leave || modify {
            Section {
                if leave {
                    Button(role: .destructive) { self.leaving = node } label: { Label("Leave Share", systemImage: "rectangle.portrait.and.arrow.right") }
                }
                if modify { self.deleteItem(node) }
            }
        }
        if explain && node.shareId != nil && node.shareType == "group" {
            Section("Shared with a group you're in") {
                Button(role: .destructive) {} label: { Label("Leave Share", systemImage: "rectangle.portrait.and.arrow.right") }
            }
            .disabled(true)
        }
        if explain && !modify {
            Section(cannotModify(node)) {
                self.changeItems(node)
                self.deleteItem(node)
            }
            .disabled(true)
        }
    }

    @MainActor @ViewBuilder
    private func sharingItems(_ node: FileNode) -> some View {
        Button { self.sharing = node } label: { Label("Share Link", systemImage: "link") }
        Button { self.sharing = node } label: { Label("Manage Access", systemImage: "person.badge.plus") }
    }

    @MainActor
    private func recentItem(_ node: FileNode) -> some View {
        Button { self.removeFromRecent([node]) } label: { Label("Remove from Recent", systemImage: "clock.badge.xmark") }
    }

    @MainActor @ViewBuilder
    private func changeItems(_ node: FileNode) -> some View {
        Button { self.renameText = node.name; self.renaming = node } label: { Label("Rename", systemImage: "pencil") }
        Button { self.transferring = Transfer(nodes: [node], copy: false) } label: { Label("Move", systemImage: "folder") }
    }

    @MainActor
    private func deleteItem(_ node: FileNode) -> some View {
        Button(role: .destructive) { self.trash([node]) } label: { Label("Delete", systemImage: "trash") }
    }
}

private struct FileActionsModifier: ViewModifier {
    @Bindable var actions: FileActions

    func body(content: Content) -> some View {
        content
            .fullScreenCover(item: $actions.previewing, onDismiss: {
                let then = actions.afterPreview
                actions.afterPreview = nil
                then?()
                if actions.reloadAfterPreview { Task { await actions.changed() } }
            }) { PreviewView(preview: $0, actions: actions) }
            .sheet(item: $actions.shareItem) { ActivityView(items: $0.items).presentationDetents([.medium, .large]) }
            .sheet(item: $actions.sharing) { ShareSheetView(node: $0) }
            .sheet(item: $actions.transferring) { t in
                FolderPicker(title: t.copy ? "Copy to" : "Move to", action: t.copy ? "Copy here" : "Move here",
                             excluding: Set(t.nodes.map(\.id))) { target in
                    actions.runEach(t.nodes) { n in
                        if t.copy { try await API.shared.copy(n.id, to: target) } else { try await API.shared.move(n.id, to: target) }
                    }
                }
            }
            .alert("Rename", isPresented: Binding(get: { actions.renaming != nil }, set: { if !$0 { actions.renaming = nil } })) {
                TextField("Name", text: $actions.renameText).autocorrectionDisabled()
                Button("Cancel", role: .cancel) {}
                Button("Rename") {
                    guard let n = actions.renaming else { return }
                    let name = actions.renameText.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !name.isEmpty && name != n.name { actions.run { try await API.shared.rename(n.id, name) } }
                }
            }
            .confirmationDialog(Text("Remove \"\(isolated(actions.leaving?.name ?? ""))\" from your shared items?"),
                                isPresented: Binding(get: { actions.leaving != nil }, set: { if !$0 { actions.leaving = nil } }),
                                titleVisibility: .visible) {
                Button("Leave Share", role: .destructive) {
                    if let id = actions.leaving?.shareId { actions.run { try await API.shared.deleteShare(id); actions.removed += 1 } }
                }
            }
            .overlay {
                ZStack {
                    if let n = actions.downloading {
                        VStack(spacing: 14) {
                            ProgressView()
                            Text("Downloading \(isolated(n.name))…").font(.callout).multilineTextAlignment(.center)
                            Button("Cancel", role: .cancel) { actions.cancelDownload() }
                                .frame(minHeight: 44)
                        }
                        .padding([.horizontal, .top], 24).padding(.bottom, 12)
                        .frame(maxWidth: 280)
                        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
                        .shadow(color: .black.opacity(0.12), radius: 20, y: 8)
                        .transition(.motion(.scale(scale: 0.9).combined(with: .opacity)))
                    }
                }
                .animation(.snappy(duration: 0.25), value: actions.downloading?.id)
            }
            // While the viewer covers this screen the message is the viewer's to show (`PreviewView`).
            .errorAlert(Binding(get: { actions.previewing == nil ? actions.error : nil }, set: { actions.error = $0 }))
            .sensoryFeedback(.success, trigger: actions.removed)
            .sensoryFeedback(.impact(weight: .light), trigger: actions.starred)
    }
}

extension View {
    func fileActions(_ actions: FileActions) -> some View { modifier(FileActionsModifier(actions: actions)) }

    /// Multi-select chrome: "N selected" title, Select All / Done, and the action bar at the bottom.
    func selectionMode(_ actions: FileActions, items: [FileNode], canModify: @escaping (FileNode) -> Bool) -> some View {
        modifier(SelectionModifier(actions: actions, items: items, canModify: canModify))
    }
}

private struct SelectionModifier: ViewModifier {
    @Bindable var actions: FileActions
    let items: [FileNode]
    let canModify: (FileNode) -> Bool

    private var chosen: [FileNode] { items.filter { actions.selection.contains($0.id) } }

    func body(content: Content) -> some View {
        let modifiable = chosen.filter(canModify)
        content
            .toolbar {
                if actions.selecting {
                    ToolbarItem(placement: .principal) {
                        Text("\(actions.selection.count) Selected").font(.headline)
                            .contentTransition(.numericText())
                            .animation(.snappy(duration: 0.2), value: actions.selection.count)
                    }
                    ToolbarItem(placement: .topBarLeading) {
                        if actions.selection.count == items.count && !items.isEmpty {
                            Button("Deselect All") { actions.selection = [] }
                        } else {
                            Button("Select All") { actions.selection = Set(items.map(\.id)) }
                        }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") { actions.endSelection() }
                    }
                }
            }
            // The actions for the ticked files (board 04), where the tab bar was.
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if actions.selecting {
                    SelectionBar(actions: actions, chosen: chosen, modifiable: modifiable)
                        .transition(.motion(.move(edge: .bottom).combined(with: .opacity)))
                }
            }
            .toolbar(actions.selecting ? .hidden : .automatic, for: .tabBar)
            .navigationBarBackButtonHidden(actions.selecting)
            // Files that went away (deleted elsewhere) leave the selection.
            .onChange(of: items.map(\.id)) { _, ids in
                actions.selection.formIntersection(ids)
            }
            .onDisappear { if actions.selecting { actions.endSelection() } }
            // A tick per file while selecting; ending the selection (which clears it) stays silent.
            .sensoryFeedback(trigger: actions.selection) { _, _ in actions.selecting ? .selection : nil }
    }
}

/// The bar at the bottom while selecting: Send, Move, Copy, Favorite and Delete, each an icon over its name. Move and
/// Delete only take the files the user may change here; a button with nothing to act on is dimmed.
private struct SelectionBar: View {
    let actions: FileActions
    let chosen: [FileNode]
    let modifiable: [FileNode]
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(spacing: 8) {
            // What the bar's buttons will leave out, said before they are used.
            if !notes.isEmpty {
                VStack(spacing: 2) { ForEach(notes, id: \.self) { Text($0) } }
                    .font(.footnote).foregroundStyle(Theme.textMuted).multilineTextAlignment(.center)
                    .padding(.horizontal, 14).padding(.vertical, 6)
                    .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Theme.cell).shadow(color: .black.opacity(0.10), radius: 8, y: 2))
                    .padding(.horizontal, 16)
                    .dynamicTypeSize(...DynamicTypeSize.xxxLarge) // like the bar under it
            }
            bar
        }
    }

    private var notes: [String] {
        guard !chosen.isEmpty else { return [] }
        var lines: [String] = []
        let kept = chosen.count - modifiable.count
        if kept == chosen.count { lines.append(String(localized: "You can't move or delete these here.")) }
        else if kept > 0 { lines.append(String(localized: "\(kept) of \(chosen.count) can't be moved or deleted here.")) }
        if chosen.contains(where: \.isDir) { lines.append(String(localized: "Send leaves folders out.")) }
        return lines
    }

    private var bar: some View {
        HStack(spacing: 0) {
            item("Send", "square.and.arrow.up", enabled: chosen.contains { !$0.isDir }) { actions.exportMany(chosen) }
            item("Move", "folder", enabled: !modifiable.isEmpty) {
                actions.transferring = FileActions.Transfer(nodes: modifiable, copy: false)
            }
            if actions.recentList && actions.canRemoveRecent {
                // Recent: "Remove" (from Recent, the files stay) takes Copy's place; Copy is still in each file's menu.
                item("Remove", "clock.badge.xmark", enabled: !chosen.isEmpty) { actions.removeFromRecent(chosen) }
            } else {
                item("Copy", "doc.on.doc", enabled: !chosen.isEmpty) {
                    actions.transferring = FileActions.Transfer(nodes: chosen, copy: true)
                }
            }
            // Everything chosen has its star already: the same place takes the stars away.
            if !chosen.isEmpty, chosen.allSatisfy(\.isFavorite) {
                item("Unfavorite", "star.slash", enabled: true) {
                    actions.runEach(chosen, leaving: actions.unstarredLeave) { try await API.shared.setFavorite($0.id, false) }
                }
            } else {
                item("Favorite", "star", enabled: !chosen.isEmpty) {
                    actions.runEach(chosen.filter { !$0.isFavorite }, counting: \.starred) { try await API.shared.setFavorite($0.id, true) }
                }
            }
            item("Delete", "trash", tint: CloudyColor.dangerText, enabled: !modifiable.isEmpty) { actions.trash(modifiable) }
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 6)
        .background {
            RoundedRectangle(cornerRadius: 28, style: .continuous)
                .fill(Theme.cell)
                .shadow(color: .black.opacity(0.10), radius: 16, y: 4)
        }
        .overlay { RoundedRectangle(cornerRadius: 28, style: .continuous).strokeBorder(Theme.separator.opacity(0.6), lineWidth: 0.5) }
        .padding(.horizontal, 16)
        .padding(.bottom, 4)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge) // five buttons side by side; VoiceOver reads their names anyway
    }

    private func item(_ title: LocalizedStringKey, _ symbol: String, tint: Color = Theme.text, enabled: Bool,
                      action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 4) {
                Image(systemName: symbol).font(.title3).frame(height: 26)
                Text(title).font(.caption.weight(.medium)).lineLimit(1).minimumScaleFactor(0.8)
            }
            .foregroundStyle(tint)
            .frame(maxWidth: .infinity, minHeight: 52)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
        .opacity(enabled ? 1 : 0.35)
        // The bar stops growing at xxxLarge (five buttons side by side); at the accessibility sizes a long press shows
        // the button large instead (HIG: Large Content Viewer).
        .accessibilityShowsLargeContentViewer { Label(title, systemImage: symbol) }
    }
}

extension FileNode {
    /// Where tapping the row goes: folders and text files push a screen; other files open in Quick Look.
    /// `canEdit`: text files open read-only without it.
    func route(canEdit: Bool) -> Route? {
        if isDir { return .folder(id, name) }
        if isText(self) { return .text(self, canEdit: canEdit) }
        return nil
    }
}

/// The "⋯" button that opens a file's actions (like Android's ⋮).
struct ActionsButton: View {
    let node: FileNode
    let actions: FileActions
    var circle = false
    /// Shown in a Recent list: the menu offers "Remove from Recent".
    var recent = false

    var body: some View {
        Menu { actions.menu(for: node, recent: recent) } label: {
            Image(systemName: "ellipsis")
                .font(.body.weight(.semibold))
                .foregroundStyle(circle ? Theme.text : Theme.textMuted)
                .frame(width: circle ? 30 : 44, height: circle ? 30 : 44)
                .background { if circle { Circle().fill(.regularMaterial) } }
                .frame(width: 44, height: 44) // 44 pt touch target (HIG), also around the small grid circle
                .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .accessibilityLabel(Text("Actions for \(isolated(node.name))"))
    }
}

/// A list row: tap opens (folders and text files push a screen, other files open in Quick Look), "⋯" shows the
/// actions, as do long press and swipe. Folders have no chevron, like on Android.
struct FileRow: View {
    let node: FileNode
    let actions: FileActions
    var subtitle: String?
    var person: RowPerson? = nil
    /// More → Available Offline: the swipe removes the offline copy instead of deleting the file.
    var offlineList = false
    /// Recent (Home's and "See All"): the menu offers "Remove from Recent", and the swipe takes the row out of Recent
    /// instead of deleting the file (a swipe in Recent used to put the file itself in the trash).
    var recentList = false

    var body: some View {
        Group {
            if actions.selecting {
                // Multi-select: the List (in edit mode) handles the tap and draws the checkmark.
                NodeRow(node: node, subtitle: subtitle, person: person)
            } else if let route = node.route(canEdit: actions.canEditContent(node)) {
                // A hidden link makes the whole row tappable without the disclosure chevron. VoiceOver hears the row as
                // a button (it opens), with the file's actions as its custom actions; "⋯" stays its own button.
                ZStack {
                    NavigationLink(value: route) { EmptyView() }.opacity(0)
                    HStack(spacing: 2) {
                        NodeRow(node: node, subtitle: subtitle, person: person)
                            .accessibilityAddTraits(.isButton)
                            .accessibilityActions { actions.menu(for: node, recent: recentList, explain: false) }
                        ActionsButton(node: node, actions: actions, recent: recentList)
                    }
                }
            } else {
                // The row opens the file and "⋯" opens its menu: two buttons side by side, not a menu inside a button,
                // so VoiceOver reaches both.
                HStack(spacing: 2) {
                    Button { actions.open(node) } label: {
                        NodeRow(node: node, subtitle: subtitle, person: person)
                    }
                    .buttonStyle(.plain)
                    .accessibilityActions { actions.menu(for: node, recent: recentList, explain: false) }
                    ActionsButton(node: node, actions: actions, recent: recentList)
                }
            }
        }
        .contextMenu { if !actions.selecting { actions.menu(for: node, recent: recentList) } }
        .swipeActions(edge: .trailing) {
            if actions.selecting {
            } else if offlineList {
                Button(role: .destructive) { actions.setOffline(node, false) } label: {
                    Label("Remove Offline Copy", systemImage: "xmark.circle")
                }
            } else if recentList && actions.canRemoveRecent {
                Button(role: .destructive) { actions.removeFromRecent([node]) } label: {
                    Label("Remove", systemImage: "clock.badge.xmark")
                }
                .tint(.gray)
                if actions.isOwner(node) {
                    Button { actions.sharing = node } label: { Label("Share", systemImage: "person.crop.circle.badge.plus") }.tint(.accentColor)
                }
            } else {
                if actions.canModify(node) {
                    Button(role: .destructive) { actions.trash([node]) } label: { Label("Delete", systemImage: "trash") }
                }
                if actions.isOwner(node) {
                    Button { actions.sharing = node } label: { Label("Share", systemImage: "person.crop.circle.badge.plus") }.tint(.accentColor)
                }
            }
        }
    }
}

/// A grid tile (board 04): the picture's thumbnail or the file's type icon, the name under it and its size (a folder:
/// how many items when the server says, else its day). While selecting, a round check sits at the icon's corner and a
/// ticked tile gets a light blue ground; otherwise the same corner holds the "⋯" button.
struct FileTile: View {
    let node: FileNode
    let actions: FileActions
    @State private var image: UIImage?
    @ScaledMetric(relativeTo: .caption) private var box: CGFloat = 72 // the icon's room; grows with the text under it
    /// The server makes thumbnails of pictures and PDFs (1.19+): read from the account, so tiles follow when it loads.
    private var serverThumbs: Bool { Session.shared.user?.thumbnails == true }

    var body: some View {
        let isSelected = actions.selection.contains(node.id)
        let tile = VStack(spacing: 8) {
            art(isSelected: isSelected)
            VStack(spacing: 2) {
                (Text(node.name)
                 + (node.isFavorite ? Text(verbatim: " ") + Text(Image(systemName: "star.fill")).foregroundStyle(TypeColor.favorite) : Text(verbatim: ""))
                 + (Offline.shared.isPinned(node.id) ? Text(verbatim: " ") + Text(Image(systemName: "arrow.down.circle.fill")).foregroundStyle(Color.accentColor) : Text(verbatim: "")))
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.text)
                    .lineLimit(2)
                    .multilineTextAlignment(.center)
                // The shared mark leads the detail line, where a long name can't push it out of sight.
                ((node.sharedByMe ? Text(Image(systemName: "person.2.fill")).font(.caption) + Text(verbatim: " ") : Text(verbatim: ""))
                 + Text(detail))
                    .font(.subheadline).foregroundStyle(Theme.textMuted).lineLimit(1)
            }
            .frame(maxWidth: .infinity)
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 10)
        .background {
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .fill(isSelected ? CloudyColor.selected : Color.clear)
        }
        .contentShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        Group {
            if actions.selecting {
                Button {
                    if isSelected { actions.selection.remove(node.id) } else { actions.selection.insert(node.id) }
                } label: { tile }
                .accessibilityAddTraits(isSelected ? .isSelected : [])
            } else if let route = node.route(canEdit: actions.canEditContent(node)) {
                NavigationLink(value: route) { tile }
            } else {
                Button { actions.open(node) } label: { tile }
            }
        }
        .buttonStyle(.plain)
        .contextMenu { if !actions.selecting { actions.menu(for: node) } }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text(verbatim: [node.name, detail].filter { !$0.isEmpty }.joined(separator: ", ")))
        .accessibilityValue(Text(verbatim: [node.isFavorite ? String(localized: "Favorite") : nil,
                                            node.sharedByMe ? String(localized: "Shared") : nil,
                                            Offline.shared.isPinned(node.id) ? String(localized: "Available offline") : nil]
            .compactMap { $0 }.joined(separator: ", ")))
        .accessibilityActions { if !actions.selecting { actions.menu(for: node, explain: false) } }
        .animation(.snappy(duration: 0.2), value: isSelected)
        .task(id: "\(node.etag ?? "")|\(serverThumbs)") {
            guard Thumbnails.supports(node, server: serverThumbs) else { return }
            let loaded = await Thumbnails.shared.image(for: node, server: serverThumbs)
            withAnimation(.easeOut(duration: 0.2)) { image = loaded } // fades in over the icon instead of popping
        }
    }

    /// The thumbnail (a rounded picture, as wide as the tile) or the type icon, with the corner control.
    @ViewBuilder
    private func art(isSelected: Bool) -> some View {
        if let image {
            Color.clear
                .frame(maxWidth: .infinity)
                .frame(height: box)
                .overlay { Image(uiImage: image).resizable().scaledToFill() }
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(alignment: .bottomTrailing) { corner(isSelected: isSelected).padding(4) }
                .transition(.opacity)
        } else {
            Image(fileKind(node).asset).resizable().scaledToFit()
                .frame(width: box * 0.85, height: box * 0.85)
                .frame(height: box)
                .overlay(alignment: .bottomTrailing) { corner(isSelected: isSelected).offset(x: 12, y: 2) }
        }
    }

    @ViewBuilder
    private func corner(isSelected: Bool) -> some View {
        if actions.selecting {
            ZStack {
                Circle().fill(isSelected ? CloudyColor.primaryButton : Theme.cell)
                Circle().strokeBorder(isSelected ? Color.white : CloudyColor.controlBorder, lineWidth: isSelected ? 2 : 1.5)
                if isSelected {
                    Image(systemName: "checkmark").font(.caption.weight(.bold)).foregroundStyle(.white)
                        .transition(.motion(.scale(scale: 0.4).combined(with: .opacity)))
                }
            }
            .frame(width: 26, height: 26)
            .shadow(color: .black.opacity(0.12), radius: 2, y: 1)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
            .transition(.motion(.scale(scale: 0.5).combined(with: .opacity)))
        } else {
            ActionsButton(node: node, actions: actions, circle: true)
                .frame(width: 30, height: 30) // the button's 44 pt touch area reaches past the corner
                .transition(.opacity)
        }
    }

    /// "2.4 MB"; a folder: "12 items" when the server says how many, else its day.
    private var detail: String {
        if node.isDir { return node.items.map(formatItems) ?? node.modified.map { formatDay($0) } ?? "" }
        return formatSize(node.bytes)
    }
}
