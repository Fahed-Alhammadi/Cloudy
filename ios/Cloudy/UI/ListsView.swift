import SwiftUI

/// The Shared tab: what other people share with you, what you share with people, and your public links, behind one
/// switch ("With me" / "By me" / "Links"). The chosen side lives in `MainView`, so it is remembered while the app runs.
struct SharedTab: View {
    @Binding var side: SharedSide
    @State private var selecting = false

    var body: some View {
        NavigationStack {
            Group {
                switch side {
                case .withYou: NodeListView(kind: .shared, selecting: $selecting)
                case .byYou: OutgoingView(links: false)
                case .links: OutgoingView(links: true)
                }
            }
            .pinnedBar {
                Picker("Shared", selection: $side) {
                    Text("With me").tag(SharedSide.withYou)
                    Text("By me").tag(SharedSide.byYou)
                    Text("Links").tag(SharedSide.links)
                }
                .segmentedOrMenu()
                .controlSize(.large)
                .padding(.horizontal, 20).padding(.vertical, 8)
                .disabled(selecting) // the selection belongs to the list that is showing
            }
            .onChange(of: side) { selecting = false }
            .withRoutes()
        }
    }
}

enum SharedSide: Hashable { case withYou, byYou, links }

extension View {
    /// A control pinned under the navigation bar, above the list (the Shared tab's switch). iOS 26 blurs the rows that
    /// scroll behind it like those behind the bar itself; on earlier versions they go under the screen's own background.
    @ViewBuilder
    func pinnedBar<Bar: View>(@ViewBuilder _ bar: () -> Bar) -> some View {
        if #available(iOS 26, *) {
            safeAreaBar(edge: .top, spacing: 0) { bar() }
        } else {
            // Up to the top of the screen, so the navigation bar needs no background of its own (its material and this
            // control's stood out as a grey block with a line through it).
            safeAreaInset(edge: .top, spacing: 0) { bar().background { TopBackdrop() } }
                .toolbarBackground(.hidden, for: .navigationBar)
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
    @State private var askingClear = false

    init(kind: ListKind, selecting: Binding<Bool> = .constant(false)) {
        self.kind = kind
        self.selecting = selecting
        _nodes = State(initialValue: ListMemory.nodes[kind])
    }

    var body: some View {
        List(shown, selection: actions.ticked) { node in
            FileRow(node: node, actions: actions, subtitle: subtitle(node), person: person(node), recentList: kind == .recent)
        }
        .environment(\.editMode, .constant(actions.selecting ? .active : .inactive))
        .overlay {
            if let loadError, nodes == nil { ErrorState(message: loadError) { Task { await load() } } }
            else if nodes == nil { ProgressView() }
            else if shown.isEmpty { ContentUnavailableView(emptyText, systemImage: icon, description: Text(emptyHint).foregroundStyle(Theme.textMuted)) }
        }
        .groupedBackground()
        .refreshProblem(nodes == nil ? nil : loadError)
        .navigationTitle(title)
        .toolbar {
            // Shared has no "Select" in the bar (board 06): a file's menu starts multi-select there, as everywhere.
            if !actions.selecting && kind != .shared {
                ToolbarItem(placement: .topBarTrailing) { Button("Select") { actions.startSelecting() }.disabled(shown.isEmpty) }
            }
            // Recent: Clear Recent empties the list and leaves every file where it is (server 2.13+).
            if !actions.selecting && kind == .recent {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        if actions.canRemoveRecent {
                            clearRecent.disabled(shown.isEmpty)
                        } else {
                            Section("Needs Cloudy server 2.13 or later") { clearRecent.disabled(true) }
                        }
                    } label: { Label("More", systemImage: "ellipsis.circle") }
                }
            }
        }
        .confirmationDialog("Clear Recent?", isPresented: $askingClear, titleVisibility: .visible) {
            Button("Clear Recent", role: .destructive) {
                Task {
                    do { try await API.shared.clearRecent() } catch { actions.error = actionErrorText(error) }
                    await load()
                }
            }
        } message: {
            Text("Your files stay where they are. Files you open, add or change later show up here again.")
        }
        .refreshable { await load() }
        .task {
            actions.changed = { await load() }
            actions.canModify = { $0.owner == Session.shared.user?.id } // others' files: their folder isn't ours to change
            actions.unstarredLeave = kind == .favorites // a star removed here takes its row along at once
            actions.reloadAfterPreview = kind == .recent // the file just opened moves to the top
            actions.recentList = kind == .recent // the selection bar offers "Remove" (from Recent)
            await load()
        }
        .onLiveChange(shares: kind == .shared, any: kind != .shared, recent: kind == .recent) { Task { await load() } }
        .fileActions(actions)
        .selectionMode(actions, items: shown, canModify: actions.canModify)
        .onChange(of: actions.selecting) { _, on in selecting.wrappedValue = on }
    }

    private var clearRecent: some View {
        Button(role: .destructive) { askingClear = true } label: { Label("Clear Recent", systemImage: "clock.badge.xmark") }
    }

    /// Files moved to the trash leave at once (`actions.gone`), before the server answers.
    private var shown: [FileNode] { (nodes ?? []).filter { !actions.gone.contains($0.id) && !actions.outOfRecent.contains($0.id) } }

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
        case .recent: "Files you open, add or change show up here."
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

    /// "Alex Chen · Today" on Shared (with "Shared by" before a longer name the day was cut off); the size and date elsewhere.
    private func subtitle(_ n: FileNode) -> String? {
        guard kind == .shared, let owner = n.ownerName ?? n.owner else { return nil }
        let date = n.modified.map { formatDay($0) } ?? ""
        return date.isEmpty ? shownName(owner) : "\(shownName(owner)) · \(date)"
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

/// What the user shares (`GET /api/shares/outgoing`): "By me" = one row per item shared with people or groups,
/// "Links" = one row per public link (board 06; the web's Shared › Links). Rows open the item; ⋯ manages the sharing.
struct OutgoingView: View {
    /// True: the public links; false: the items shared with people and groups.
    let links: Bool
    @State private var shares: [Share]? = ListMemory.shares
    @State private var loadError: String?
    @State private var actions = FileActions()
    @State private var copied: Int64?
    /// "Stop Sharing" on a By me row: every person and group loses it (asked first).
    @State private var stopping: Item?

    /// An item and its shares with people and groups (newest first, as the server lists them).
    struct Item: Identifiable {
        var node: FileNode
        var shares: [Share]
        var id: Int64 { node.id }
    }

    private var items: [Item] {
        var order: [Int64] = [], byNode: [Int64: Item] = [:]
        for s in shares ?? [] where !s.isLink {
            guard let n = s.node else { continue }
            if byNode[n.id] == nil { order.append(n.id); byNode[n.id] = Item(node: n, shares: []) }
            byNode[n.id]!.shares.append(s)
        }
        return order.compactMap { byNode[$0] }
    }
    private var linkShares: [Share] { (shares ?? []).filter { $0.isLink && $0.node != nil } }
    private var isEmpty: Bool { links ? linkShares.isEmpty : items.isEmpty }

    var body: some View {
        List {
            if links {
                ForEach(linkShares) { s in linkRow(s) }
                    .onDelete { offsets in remove(offsets.map { linkShares[$0].id }) }
                    .cloudyRows()
            } else {
                ForEach(items) { item in itemRow(item) }
                    .cloudyRows()
            }
        }
        .overlay {
            if let loadError, shares == nil { ErrorState(message: loadError) { Task { await load() } } }
            else if shares == nil { ProgressView() }
            else if isEmpty {
                if links {
                    ContentUnavailableView("No links yet", systemImage: "link",
                                           description: Text("Make a link from a file's ⋯ menu → Share Link to see it here.").foregroundStyle(Theme.textMuted))
                } else {
                    ContentUnavailableView("You haven't shared anything yet", systemImage: "person.2",
                                           description: Text("Share a file or folder from its ⋯ menu to see it here.").foregroundStyle(Theme.textMuted))
                }
            }
        }
        .groupedBackground()
        .animation(.default, value: shares?.map(\.id))
        .refreshProblem(shares == nil ? nil : loadError)
        .safeAreaInset(edge: .top, spacing: 0) {
            if links, !isEmpty, Session.shared.user?.sharing?.publicLinks == false {
                Label("Public links are turned off on this server, so these links don't work right now.", systemImage: "exclamationmark.triangle")
                    .font(.subheadline).foregroundStyle(Theme.warningOnSoft)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 14).padding(.vertical, 10)
                    .background(CloudyColor.warningSoft, in: RoundedRectangle(cornerRadius: CloudyRadius.card, style: .continuous))
                    .padding(.horizontal, 16).padding(.vertical, 4)
            }
        }
        .navigationTitle("Shared")
        .refreshable { await load() }
        .task {
            actions.changed = { await load() }
            await load()
        }
        // Back from the sharing sheet: what changed there shows here.
        .onChange(of: actions.sharing) { _, open in if open == nil { Task { await load() } } }
        // A shared file deleted, moved or unshared on another device: its row (and its link, which no longer works)
        // goes away, instead of being copied or sent from here.
        .onLiveChange(any: true) { Task { await load() } }
        .fileActions(actions)
        .sensoryFeedback(.success, trigger: copied) { _, new in new != nil }
        .confirmationDialog(Text("Stop sharing \"\(shownName(stopping?.node.name ?? ""))\"?"),
                            isPresented: Binding(get: { stopping != nil }, set: { if !$0 { stopping = nil } }),
                            titleVisibility: .visible, presenting: stopping) { item in
            Button("Stop Sharing", role: .destructive) { remove(item.shares.map(\.id)) }
        } message: { item in
            Text(item.shares.count == 1 ? "\(shownName(item.shares[0].who)) can no longer open it." : "\(item.shares.count) people and groups can no longer open it.")
        }
    }

    // MARK: rows

    /// "Shared with Sam Taylor · Today", "Shared with Sam Taylor and 2 others · Jan 20".
    private func itemRow(_ item: Item) -> some View {
        let first = item.shares.first { $0.type == "user" } ?? item.shares[0] // a person's name and picture first
        let names = first.type == "group" ? (first.shareWith ?? "") : first.who
        let with = item.shares.count == 1 ? String(localized: "Shared with \(isolated(names))")
            : String(localized: "Shared with \(isolated(names)) and \(item.shares.count - 1) more")
        let day = (parseDate(first.createdAt) ?? item.node.modified).map { formatDay($0) }
        let person = first.type == "user" ? RowPerson(name: first.who, id: first.shareWith ?? "", avatar: first.shareWithAvatar) : nil
        return opening(item.node) {
                NodeRow(node: item.node, subtitle: [with, day].compactMap { $0 }.joined(separator: " · "), person: person)
        } trailing: {
                Menu {
                    Button { actions.sharing = item.node } label: { Label("Manage Access", systemImage: "person.badge.plus") }
                    itemActions(item.node)
                    Divider()
                    Button(role: .destructive) { stopping = item } label: { Label("Stop Sharing", systemImage: "person.badge.minus") }
                } label: { more }
                .accessibilityLabel(Text("Actions for \(isolated(item.node.name))"))
        }
        .swipeActions(edge: .trailing) {
            Button { actions.sharing = item.node } label: { Label("Manage", systemImage: "person.badge.plus") }.tint(.accentColor)
        }
    }

    /// The item, where it is, and the link's state: "In Travel · Until Dec 12 · 🔒", "Expired" in amber.
    private func linkRow(_ s: Share) -> some View {
        let node = s.node!
        let url = API.shared.publicURL(s)
        let expired = s.expiry.map { $0 < Date() } ?? false
        return opening(node) {
                HStack(spacing: 14) {
                    TypeTile(node: node)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(shownName(node.name)).foregroundStyle(Theme.text).lineLimit(2)
                        HStack(spacing: 5) {
                            Image(systemName: "link").font(.caption.weight(.semibold)).foregroundStyle(Color.accentColor)
                            if let place = where_(node) { Text(place).foregroundStyle(Theme.textMuted) }
                            if let d = s.expiry {
                                if where_(node) != nil { Text(verbatim: "·").foregroundStyle(Theme.textMuted) }
                                Text(expired ? String(localized: "Expired") : String(localized: "Until \(d.formatted(.dateTime.month(.abbreviated).day()))"))
                                    .foregroundStyle(expired ? CloudyColor.warningText : Theme.textMuted)
                            }
                            if s.hasPassword == true {
                                Image(systemName: "lock.fill").font(.caption).foregroundStyle(Theme.textMuted)
                                    .accessibilityLabel(Text("Password"))
                            }
                            if copied == s.id {
                                Text("Copied").foregroundStyle(Color.accentColor).transition(.opacity)
                            }
                        }
                        .font(.subheadline)
                        .lineLimit(1)
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
                .accessibilityElement(children: .combine)
        } trailing: {
                Button { copy(s) } label: {
                    Image(systemName: copied == s.id ? "checkmark" : "doc.on.doc")
                        .contentTransition(.symbolEffect(.replace))
                        .foregroundStyle(Color.accentColor)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(copied == s.id ? Text("Copied") : Text("Copy link"))
                Menu {
                    Button { copy(s) } label: { Label("Copy Link", systemImage: "doc.on.doc") }
                    if let url { ShareLink(item: url) { Label("Share Link", systemImage: "square.and.arrow.up") } }
                    Button { actions.sharing = node } label: { Label("Manage Link", systemImage: "slider.horizontal.3") }
                    itemActions(node)
                    Divider()
                    Button(role: .destructive) { remove([s.id]) } label: { Label("Delete Link", systemImage: "trash") }
                } label: { more }
                .accessibilityLabel(Text("Actions for the link to \(isolated(node.name))"))
        }
    }

    /// Open and Send for the item itself.
    @ViewBuilder
    private func itemActions(_ node: FileNode) -> some View {
        if !node.isDir {
            Button { actions.open(node) } label: { Label("Open", systemImage: "eye") }
        }
        Button { actions.export(node) } label: { Label("Send a Copy", systemImage: "square.and.arrow.up") }
    }

    private var more: some View {
        Image(systemName: "ellipsis").font(.body.weight(.semibold)).foregroundStyle(Theme.textMuted)
            .frame(width: 44, height: 44).contentShape(Rectangle())
    }

    /// The row opens the item: folders and text files push their screen, other files open in the viewer.
    @ViewBuilder
    /// `main` is what opens the item; `trailing` (copy, "⋯") sits beside it as separate buttons, never inside the
    /// opening button, so VoiceOver reaches each of them. The opening part is announced as a button.
    private func opening<Main: View, Trailing: View>(_ node: FileNode, @ViewBuilder _ main: () -> Main,
                                                     @ViewBuilder trailing: () -> Trailing) -> some View {
        if let route = node.route(canEdit: true) {
            ZStack {
                NavigationLink(value: route) { EmptyView() }.opacity(0)
                HStack(spacing: 2) {
                    main().accessibilityAddTraits(.isButton)
                    trailing()
                }
            }
        } else {
            HStack(spacing: 2) {
                Button { actions.open(node) } label: { main() }.buttonStyle(.plain)
                trailing()
            }
        }
    }

    /// "In Travel"; "In Files" for the top folder (""); nothing from servers before 2.6, which don't say (nil).
    private func where_(_ node: FileNode) -> String? {
        guard let location = node.location else { return nil }
        return String(localized: "In \(location.isEmpty ? String(localized: "Files") : shownName(location))")
    }

    private func copy(_ s: Share) {
        guard let url = API.shared.publicURL(s) else { return }
        UIPasteboard.general.url = url
        announce(String(localized: "Link copied"))
        withAnimation { copied = s.id }
        Task {
            try? await Task.sleep(for: .seconds(2))
            if copied == s.id { withAnimation { copied = nil } }
        }
    }

    private func load() async {
        let me = Session.shared.user?.id
        do {
            shares = try await API.shared.sharedByMe()
            if me == Session.shared.user?.id { ListMemory.shares = shares } // not kept for the next account
            loadError = nil
        } catch is CancellationError {
        } catch let e as URLError where e.code == .cancelled {
        } catch {
            loadError = errorText(error)
        }
    }

    private func remove(_ ids: [Int64]) {
        withAnimation { shares?.removeAll { ids.contains($0.id) } }
        Task {
            do { for id in ids { try await API.shared.deleteShare(id) } } catch { actions.error = errorText(error) }
            await load()
        }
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
            HStack(spacing: 2) {
                NodeRow(node: node, subtitle: [item.originalPath.map(shownName), formatDate(parseDate(item.deletedAt))].compactMap { $0 }.joined(separator: " · "))
                // Restore and Delete forever were only a swipe or a long press away: "⋯" shows them, as in every list.
                Menu { rowActions(item) } label: {
                    Image(systemName: "ellipsis").font(.body.weight(.semibold)).foregroundStyle(Theme.textMuted)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(Text("Actions for \(isolated(item.name))"))
            }
                .swipeActions(edge: .leading) {
                    Button { act { try await API.shared.restore(item.id) } } label: { Label("Restore", systemImage: "arrow.uturn.backward") }
                        .tint(.green)
                }
                .swipeActions(edge: .trailing) {
                    // No destructive role: it only asks first, and a destructive swipe takes the row off the screen
                    // at once while it is still in `items` (Cancel then leaves the List and its data out of step).
                    Button { purging = item } label: { Label("Delete forever", systemImage: "trash") }
                        .tint(.red)
                }
                .contextMenu { rowActions(item) }
                .cloudyRows()
        }
        .overlay {
            if let loadError, items == nil { ErrorState(message: loadError) { Task { await load() } } }
            else if items == nil { ProgressView() }
            else if items!.isEmpty {
                ContentUnavailableView("No deleted files", systemImage: "trash", description: note.map { Text($0).foregroundStyle(Theme.textMuted) })
            }
        }
        .groupedBackground()
        .animation(.default, value: items?.map(\.id))
        .refreshProblem(items == nil ? nil : loadError)
        .sensoryFeedback(.success, trigger: removed)
        .navigationTitle("Deleted Files")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            Button("Empty", role: .destructive) { confirmEmpty = true }.disabled(items?.isEmpty ?? true)
        }
        .confirmationDialog("Delete everything in the trash forever?", isPresented: $confirmEmpty, titleVisibility: .visible) {
            Button("Empty trash", role: .destructive) { act { try await API.shared.emptyTrash() } }
        }
        .confirmationDialog(Text("\"\(shownName(purging?.name ?? ""))\" will be deleted forever."),
                            isPresented: Binding(get: { purging != nil }, set: { if !$0 { purging = nil } }), titleVisibility: .visible) {
            Button("Delete forever", role: .destructive) { if let p = purging { act { try await API.shared.purge(p.id) } } }
        }
        .refreshable { await load() }
        .task { await load() }
        .errorAlert($error)
    }

    @ViewBuilder
    private func rowActions(_ item: TrashItem) -> some View {
        Button { act { try await API.shared.restore(item.id) } } label: { Label("Restore", systemImage: "arrow.uturn.backward") }
        Button(role: .destructive) { purging = item } label: { Label("Delete forever", systemImage: "trash") }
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
        do { items = try await API.shared.trash(); loadError = nil } catch is CancellationError {
        } catch let e as URLError where e.code == .cancelled {
        } catch { loadError = errorText(error) }
    }
}

/// More → Available Offline (board 13): the files and folders kept on this iPhone ("Make Available Offline" in their menu),
/// as a list like any other. Each comes from the server or, when it can't be reached, as it was last seen.
struct OfflineView: View {
    /// nil until the first load.
    @State private var nodes: [FileNode]?
    @State private var asked = 0
    @State private var actions = FileActions()
    /// The bytes the offline copies take on this iPhone.
    @State private var used: Int64?
    private let offline = Offline.shared

    /// "2.4 MB"; nil for a folder, whose row then shows its usual line.
    private func detail(_ node: FileNode) -> String? {
        if node.isDir { return nil }
        return formatSize(node.bytes)
    }

    var body: some View {
        List(selection: actions.ticked) {
            // Board 13: the room the copies take on this iPhone, then the items.
            Section {
                HStack(spacing: 12) {
                    SettingsLabel("On This iPhone", icon: "iphone", color: TileColor.sky)
                    Spacer()
                    if let used { Text(formatSize(used)).foregroundStyle(Theme.textMuted).monospacedDigit() }
                }
                .accessibilityElement(children: .combine)
                .selectionDisabled()
            } footer: {
                Text("Files open without a connection. Cloudy updates the copies by itself, not on mobile data.").foregroundStyle(Theme.textMuted)
            }
            .cloudyRows()
            if !shown.isEmpty {
                Section {
                    ForEach(shown) { node in
                        FileRow(node: node, actions: actions, subtitle: detail(node), offlineList: true)
                    }
                } header: {
                    Text("Files and Folders").foregroundStyle(Theme.textMuted)
                } footer: {
                    Text("Removing an offline copy frees space on this iPhone. The file stays in Cloudy.").foregroundStyle(Theme.textMuted)
                }
                .cloudyRows()
            }
        }
        .environment(\.editMode, .constant(actions.selecting ? .active : .inactive))
        .overlay {
            if nodes == nil {
                ProgressView()
            } else if shown.isEmpty {
                ContentUnavailableView("Nothing kept offline", systemImage: "arrow.down.circle",
                                       description: Text("Choose “Make Available Offline” in a file's or folder's menu to keep a copy on this iPhone.").foregroundStyle(Theme.textMuted))
            }
        }
        .groupedBackground()
        .navigationTitle("Available Offline")
        // What the copies take: added up again whenever something was kept or removed.
        .task(id: offline.changes) { used = await offline.usedBytes() }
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
        actions.lastSeen = kept
        withAnimation(nodes == nil ? nil : .default) {
            nodes = FolderOrder(by: .name, descending: false).sorted(fresh)
        }
        // Gone from the server: not listed. The pin and the copy go with a refresh, which first makes sure that it is
        // the server answering (`Offline.confirmGone`); taking the "not found" at its word here emptied the list when
        // something else answered at the server's address.
        if !gone.isEmpty { Task.detached(priority: .utility) { _ = try? await Offline.shared.sync() } }
    }
}
