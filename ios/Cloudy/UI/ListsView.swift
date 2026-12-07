import SwiftUI

/// The Shared tab: what other people share with you and what you share, behind one two-way switch ("With me" /
/// "By me"). The chosen side lives in `MainView`, so it is remembered while the app runs.
struct SharedTab: View {
    @Binding var side: SharedSide
    @State private var selecting = false

    var body: some View {
        NavigationStack {
            Group {
                switch side {
                case .withYou: NodeListView(kind: .shared, selecting: $selecting)
                case .byYou: LinksView(title: "Shared")
                }
            }
            .pinnedBar {
                Picker("Shared", selection: $side) {
                    Text("With me").tag(SharedSide.withYou)
                    Text("By me").tag(SharedSide.byYou)
                }
                .pickerStyle(.segmented)
                .controlSize(.large)
                .padding(.horizontal, 20).padding(.vertical, 8)
                .disabled(selecting) // the selection belongs to the list that is showing
            }
            .onChange(of: side) { selecting = false }
            .withRoutes()
        }
    }
}

enum SharedSide: Hashable { case withYou, byYou }

extension View {
    /// A control pinned under the navigation bar, above the list (the Shared tab's switch). iOS 26 blurs the rows that
    /// scroll behind it like those behind the bar itself; earlier versions get the bar's material.
    @ViewBuilder
    func pinnedBar<Bar: View>(@ViewBuilder _ bar: () -> Bar) -> some View {
        if #available(iOS 26, *) {
            safeAreaBar(edge: .top, spacing: 0) { bar() }
        } else {
            safeAreaInset(edge: .top, spacing: 0) { bar().background(.bar) }
        }
    }
}

/// The lists as they were last loaded, kept while the app runs: a list opens with what it showed before and refreshes
/// behind that, so going between "With you" and "By you" does not start with a spinner each time. Emptied on sign-out.
enum ListMemory {
    static var nodes: [ListKind: [FileNode]] = [:]
    static var shares: [Share]?

    static func clear() {
        nodes = [:]
        shares = nil
    }
}

/// Home's "See All" lists (Recent, Favorites), and the Shared tab's "With me".
struct NodeListView: View {
    let kind: ListKind
    /// The tab follows whether files are being selected (its own bar items step aside).
    private let selecting: Binding<Bool>
    @State private var nodes: [FileNode]?
    @State private var loadError: String?
    @State private var loading: Task<Void, Never>?
    @State private var waiting: Task<Void, Never>?
    @State private var actions = FileActions()

    init(kind: ListKind, selecting: Binding<Bool> = .constant(false)) {
        self.kind = kind
        self.selecting = selecting
        _nodes = State(initialValue: ListMemory.nodes[kind])
    }

    var body: some View {
        List(shown, selection: actions.ticked) { node in
            FileRow(node: node, actions: actions, subtitle: subtitle(node), person: person(node)).cloudyPlainRows()
        }
        .listStyle(.plain)
        .environment(\.editMode, .constant(actions.selecting ? .active : .inactive))
        .overlay {
            if let loadError, nodes == nil { ErrorState(message: loadError) { Task { await load() } } }
            else if nodes == nil { ProgressView() }
            else if shown.isEmpty { ContentUnavailableView(emptyText, systemImage: icon, description: Text(emptyHint)) }
        }
        .plainBackground()
        .navigationTitle(title)
        .toolbar {
            // Shared has no "Select" in the bar (board 06): a file's menu starts multi-select there, as everywhere.
            if !actions.selecting && !shown.isEmpty && kind != .shared {
                ToolbarItem(placement: .topBarTrailing) { Button("Select") { actions.startSelecting() } }
            }
        }
        .refreshable { await load() }
        .task {
            actions.changed = { await load() }
            actions.canModify = { $0.owner == Session.shared.user?.id } // others' files: their folder isn't ours to change
            actions.unstarredLeave = kind == .favorites // a star removed here takes its row along at once
            await load()
        }
        .onLiveChange(shares: kind == .shared, any: kind != .shared) { Task { await load() } }
        .fileActions(actions)
        .selectionMode(actions, items: shown, canModify: actions.canModify)
        .onChange(of: actions.selecting) { _, on in selecting.wrappedValue = on }
    }

    /// Files moved to the trash leave at once (`actions.gone`), before the server answers.
    private var shown: [FileNode] { (nodes ?? []).filter { !actions.gone.contains($0.id) } }

    private var title: LocalizedStringKey {
        switch kind {
        case .favorites: "Favorites"
        case .recent: "Recent"
        case .shared: "Shared"
        }
    }

    private var emptyText: LocalizedStringKey {
        switch kind {
        case .favorites: "No favorites yet"
        case .recent: "No recent files"
        case .shared: "Nothing shared with you yet"
        }
    }

    private var emptyHint: LocalizedStringKey {
        switch kind {
        case .favorites: "Star a file or folder to find it here."
        case .recent: "Files you add or change show up here."
        case .shared: "Files and folders other people share with you show up here."
        }
    }

    private var icon: String {
        switch kind {
        case .favorites: "star"
        case .recent: "clock"
        case .shared: "person.2"
        }
    }

    private func person(_ n: FileNode) -> RowPerson? {
        guard kind == .shared, let owner = n.owner else { return nil }
        return RowPerson(name: n.ownerName ?? owner, id: owner, avatar: n.ownerAvatar)
    }

    /// "Shared by Alex Chen · Today" on Shared (the day only, so the name fits); the size and date elsewhere.
    private func subtitle(_ n: FileNode) -> String? {
        guard kind == .shared, let owner = n.ownerName ?? n.owner else { return nil }
        let date = n.modified.map { formatDay($0) } ?? ""
        let by = String(localized: "Shared by \(owner)")
        return date.isEmpty ? by : "\(by) · \(date)"
    }

    /// One load at a time, in the order they were asked for: an answer asked for before a change (a delete, a star
    /// removed) must not arrive after the newer one's and put the row back on screen. At most one more waits behind
    /// the one that is running, and everyone who asks meanwhile shares it (it has not asked the server yet, so its
    /// answer covers them): a burst of live updates is one more request, not a queue of them.
    private func load() async {
        if let waiting { return await waiting.value }
        let previous = loading
        let task = Task { @MainActor in
            await previous?.value
            waiting = nil
            await fetch()
        }
        waiting = task
        loading = task
        await task.value
    }

    private func fetch() async {
        let me = Session.shared.user?.id
        let confirmed = actions.confirmed
        do {
            let fresh: [FileNode]
            switch kind {
            case .favorites: fresh = try await API.shared.favorites()
            case .recent: fresh = try await API.shared.recent()
            case .shared: fresh = try await API.shared.sharedWithMe()
            }
            actions.forget(confirmed)
            // Rows that came or went (starred, deleted, shared) slide in and out; the first load just shows.
            withAnimation(nodes == nil ? nil : .default) { nodes = fresh }
            // An answer that arrives after sign-out is not kept for the next account.
            if me == Session.shared.user?.id { ListMemory.nodes[kind] = nodes }
            loadError = nil
        } catch is CancellationError {
        } catch let e as URLError where e.code == .cancelled {
        } catch {
            loadError = errorText(error)
        }
    }
}

/// Links and shares the user created (the Shared tab's "By you").
struct LinksView: View {
    let title: LocalizedStringKey
    @State private var shares: [Share]? = ListMemory.shares
    @State private var loadError: String?
    @State private var error: String?
    @State private var sharing: FileNode?

    var body: some View {
        List {
            ForEach(shares ?? []) { s in
                Button {
                    if let n = s.node { sharing = n }
                } label: {
                    HStack(spacing: 14) {
                        if let n = s.node { TypeTile(node: n) } else { ShareKindTile(type: s.type) }
                        VStack(alignment: .leading, spacing: 3) {
                            Text(s.node?.name ?? "").foregroundStyle(Theme.text).lineLimit(2)
                            HStack(spacing: 5) {
                                Image(systemName: s.type == "link" ? "link" : s.type == "group" ? "person.3.fill" : "person.fill")
                                    .font(.caption).foregroundStyle(Color.accentColor)
                                Text(s.type == "link" ? String(localized: "Public link") : String(localized: "With \(s.shareWithName ?? s.shareWith ?? "")"))
                            }
                            .font(.subheadline).foregroundStyle(Theme.textMuted)
                        }
                    }
                    .padding(.vertical, 4)
                }
                .foregroundStyle(.primary)
            }
            .onDelete(perform: remove)
            .cloudyPlainRows()
        }
        .listStyle(.plain)
        .overlay {
            if let loadError, shares == nil { ErrorState(message: loadError) { Task { await load() } } }
            else if shares == nil { ProgressView() }
            else if shares!.isEmpty {
                ContentUnavailableView("You haven't shared anything yet", systemImage: "link",
                                       description: Text("Share a file or folder from its ⋯ menu to see it here."))
            }
        }
        .plainBackground()
        .animation(.default, value: shares?.map(\.id))
        .navigationTitle(title)
        .refreshable { await load() }
        .task { await load() }
        .sheet(item: $sharing, onDismiss: { Task { await load() } }) { ShareSheetView(node: $0) }
        .errorAlert($error)
    }

    private func load() async {
        let me = Session.shared.user?.id
        do {
            shares = try await API.shared.sharedByMe()
            if me == Session.shared.user?.id { ListMemory.shares = shares } // not kept for the next account
            loadError = nil
        } catch is CancellationError {
        } catch {
            loadError = errorText(error)
        }
    }

    private func remove(_ offsets: IndexSet) {
        guard let list = shares else { return }
        let ids = offsets.map { list[$0].id }
        shares!.remove(atOffsets: offsets)
        Task {
            do { for id in ids { try await API.shared.deleteShare(id) } } catch { self.error = errorText(error) }
            await load()
        }
    }
}

/// How something is shared (link, person, group) as a tinted rounded square, the size of the file rows' `TypeTile`.
struct ShareKindTile: View {
    let type: String
    @Environment(\.colorScheme) private var scheme
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

    var body: some View {
        let side = 38 * min(scale, 1.4)
        RoundedRectangle(cornerRadius: side * 0.27, style: .continuous)
            .fill(Color.accentColor.opacity(scheme == .dark ? 0.22 : 0.12))
            .frame(width: side, height: side)
            .overlay {
                Image(systemName: type == "link" ? "link" : type == "group" ? "person.3.fill" : "person.fill")
                    .font(.system(size: side * (type == "group" ? 0.36 : 0.44), weight: .semibold)).foregroundStyle(Color.accentColor)
            }
            .accessibilityHidden(true)
    }
}

struct TrashView: View {
    @Environment(Session.self) private var session
    @State private var removed = 0 // haptic when something was restored or deleted for good
    @State private var items: [TrashItem]?
    @State private var loadError: String?
    @State private var error: String?
    @State private var confirmEmpty = false
    @State private var purging: TrashItem?

    var body: some View {
        List(items ?? []) { item in
            let node = FileNode(id: item.id, name: item.name, isDir: item.isDir, size: item.size, mime: item.mime)
            NodeRow(node: node, subtitle: [item.originalPath, formatDate(parseDate(item.deletedAt))].compactMap { $0 }.joined(separator: " · "))
                .swipeActions(edge: .leading) {
                    Button { act { try await API.shared.restore(item.id) } } label: { Label("Restore", systemImage: "arrow.uturn.backward") }
                        .tint(.green)
                }
                .swipeActions(edge: .trailing) {
                    Button(role: .destructive) { purging = item } label: { Label("Delete forever", systemImage: "trash") }
                }
                .contextMenu {
                    Button { act { try await API.shared.restore(item.id) } } label: { Label("Restore", systemImage: "arrow.uturn.backward") }
                    Button(role: .destructive) { purging = item } label: { Label("Delete forever", systemImage: "trash") }
                }
                .cloudyRows()
        }
        .overlay {
            if let loadError, items == nil { ErrorState(message: loadError) { Task { await load() } } }
            else if items == nil { ProgressView() }
            else if items!.isEmpty {
                ContentUnavailableView("No deleted files", systemImage: "trash", description: note.map { Text($0) })
            }
        }
        .groupedBackground()
        .animation(.default, value: items?.map(\.id))
        .sensoryFeedback(.success, trigger: removed)
        .navigationTitle("Deleted Files")
        // Shown inside the Settings sheet, whose pages all have the small title.
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            Button("Empty", role: .destructive) { confirmEmpty = true }.disabled(items?.isEmpty ?? true)
        }
        .confirmationDialog("Delete everything in the trash forever?", isPresented: $confirmEmpty, titleVisibility: .visible) {
            Button("Empty trash", role: .destructive) { act { try await API.shared.emptyTrash() } }
        }
        .confirmationDialog(Text("\"\(purging?.name ?? "")\" will be deleted forever."),
                            isPresented: Binding(get: { purging != nil }, set: { if !$0 { purging = nil } }), titleVisibility: .visible) {
            Button("Delete forever", role: .destructive) { if let p = purging { act { try await API.shared.purge(p.id) } } }
        }
        .refreshable { await load() }
        .task { await load() }
        .errorAlert($error)
    }

    /// How long the server keeps deleted files, in Android's words (`/api/me` says so; without it, no note).
    private var note: String? {
        guard let days = session.user?.trashDays, days > 0 else { return nil }
        return String(localized: "Deleted items are removed permanently after \(days) days.")
    }

    private func act(_ work: @escaping () async throws -> Void) {
        Task {
            do { try await work(); removed += 1 } catch { self.error = errorText(error) }
            await load()
        }
    }

    private func load() async {
        do { items = try await API.shared.trash(); loadError = nil } catch { loadError = errorText(error) }
    }
}

/// Settings → Available offline: the files and folders kept on this iPhone ("Make available offline" in their menu),
/// as a list like any other. Each comes from the server or, when it can't be reached, as it was last seen.
struct OfflineView: View {
    /// nil until the first load.
    @State private var nodes: [FileNode]?
    @State private var asked = 0
    @State private var actions = FileActions()
    private let offline = Offline.shared

    var body: some View {
        List(shown, selection: actions.ticked) { node in
            FileRow(node: node, actions: actions).cloudyRows()
        }
        .environment(\.editMode, .constant(actions.selecting ? .active : .inactive))
        .overlay {
            if nodes == nil {
                ProgressView()
            } else if shown.isEmpty {
                ContentUnavailableView("Nothing kept offline", systemImage: "arrow.down.circle",
                                       description: Text("Choose “Make available offline” in a file's or folder's menu to keep a copy on this iPhone."))
            }
        }
        .groupedBackground()
        .navigationTitle("Available Offline")
        // Shown inside the Settings sheet, whose pages all have the small title.
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task {
            actions.changed = { await load() }
            await load()
        }
        // Something was pinned on a screen above this one (a folder opened from here): it gets its row.
        .onChange(of: offline.pinned) { old, new in
            if !new.isSubset(of: old) { Task { await load() } }
        }
        .fileActions(actions)
        .selectionMode(actions, items: shown, canModify: actions.canModify)
    }

    /// Only what is pinned right now: "Remove offline copy" changes the pinned set and with it this list in the same
    /// step, before anything is asked of the disk or the server. (A row that stays in a List's data after it left the
    /// screen crashes the next reload.) Files moved to the trash leave at once too (`actions.gone`).
    private var shown: [FileNode] {
        (nodes ?? []).filter { offline.pinned.contains($0.id) && !actions.gone.contains($0.id) }
    }

    /// What the server (or the saved state) says about one pinned item.
    private enum Found {
        case live(FileNode)
        /// As last seen: the server didn't answer.
        case saved(FileNode)
        /// The server says it is gone (deleted, or no longer shared).
        case gone(Int64)
        case unknown
    }

    private func load() async {
        asked += 1
        let turn = asked
        let confirmed = actions.confirmed
        await offline.ready()
        let ids = offline.pinned
        // Asked one by one, at the same time.
        let found: [Found] = await withTaskGroup(of: Found.self) { group in
            for id in ids {
                group.addTask {
                    do {
                        return .live(try await API.shared.node(id).node)
                    } catch let e as APIError where e.status == 404 && e.said {
                        return .gone(id)
                    } catch {
                        return Offline.shared.savedNode(id).map { .saved($0) } ?? .unknown
                    }
                }
            }
            var all: [Found] = []
            for await one in group { all.append(one) }
            return all
        }
        guard turn == asked else { return } // a newer load is on its way: its answer counts
        var fresh: [FileNode] = [], kept = Set<Int64>(), gone = Set<Int64>()
        for one in found {
            switch one {
            case .live(let n): fresh.append(n)
            case .saved(let n): fresh.append(n); kept.insert(n.id)
            case .gone(let id): gone.insert(id)
            case .unknown: break
            }
        }
        actions.forget(confirmed)
        // Others' files: their folder isn't ours to change. Rows shown as last seen (the server didn't answer for
        // them): nothing about them can be changed now. Set with this answer, not read from the screen's state later
        // (a closure gets the state's first values while rows are drawn).
        let me = Session.shared.user?.id
        actions.canModify = { $0.owner == me && !kept.contains($0.id) }
        withAnimation(nodes == nil ? nil : .default) {
            nodes = FolderOrder(by: .name, descending: false).sorted(fresh)
        }
        // Gone from the server: not listed. The pin and the copy go with a refresh, which first makes sure that it is
        // the server answering (`Offline.confirmGone`); taking the "not found" at its word here emptied the list when
        // something else answered at the server's address.
        if !gone.isEmpty { Task.detached(priority: .utility) { _ = try? await Offline.shared.sync() } }
    }
}
