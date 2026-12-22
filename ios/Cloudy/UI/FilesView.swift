import SwiftUI

enum ListKind: String, Hashable { case favorites, recent, shared }

enum Route: Hashable {
    case folder(Int64, String)
    /// `canEdit`: the user may save changes (false in read-only shares, where saving would get a 403).
    case text(FileNode, canEdit: Bool = true)
    case trash
    /// Settings → Available offline: the files and folders kept on this iPhone.
    case offline
    /// Settings → Photo backup.
    case backup
    case account
    case devices
    case password
    case about
    /// About → What's new (the installed version's release notes) and Software license.
    case whatsNew
    case license
    /// Home → "See All" under Recent / Favorites.
    case recent
    case favorites
    /// More → Server Connection (and Home's Server tile).
    case server
    /// More → Appearance.
    case appearance
    /// More → App Lock.
    case appLock
    /// More → Transfers (and Home's Transfers tile).
    case transfers
}

/// The Files tab: the top folder, with the search field under its title; what the field finds covers the folder while
/// something is typed.
struct FilesTab: View {
    @Environment(Session.self) private var session
    @Binding var path: [Route]
    @Binding var query: String
    @State private var filter = TypeFilter.all
    #if DEBUG
    @State private var sharing: FileNode?
    #endif

    var body: some View {
        NavigationStack(path: $path) {
            let searching = !query.trimmingCharacters(in: .whitespaces).isEmpty
            // The folder stays underneath (with what it has loaded), so clearing the field shows it at once.
            top(searching: searching)
                // Results cover the folder: VoiceOver must not reach the rows underneath.
                .accessibilityHidden(searching)
                .overlay {
                    if searching { SearchResults(query: query, filter: filter) }
                }
                .searchField($query, filter: $filter, prompt: "Search files and folders")
                .withRoutes()
        }
        #if DEBUG
        .task { sharing = Screenshots.shareOnOpen }
        .sheet(item: $sharing) { ShareSheetView(node: $0) }
        .fullScreenCover(isPresented: .constant(Screenshots.icons)) { Screenshots.IconSamples() }
        .onReceive(NotificationCenter.default.publisher(for: .tour)) { note in
            if case .share(let n) = note.object as? Screenshots.Step { sharing = n }
        }
        #endif
    }

    @ViewBuilder
    private func top(searching: Bool) -> some View {
        if session.rootId == 0 {
            // The account's details are still on their way (`/api/me`): there is no folder to ask for yet.
            ProgressView().navigationTitle("Files")
        } else {
            FolderView(id: session.rootId, title: String(localized: "Files"), root: true, searching: searching)
                .id(session.rootId)
        }
    }
}

extension View {
    func withRoutes() -> some View {
        navigationDestination(for: Route.self) { route in
            switch route {
            case .folder(let id, let name): FolderView(id: id, title: name)
            case .text(let node, let canEdit): TextFileView(node: node, canEdit: canEdit)
            case .trash: TrashView()
            case .offline: OfflineView()
            case .backup: BackupView()
            case .account: AccountView()
            case .devices: DevicesView()
            case .password: ChangePasswordView()
            case .about: AboutView()
            case .whatsNew: WhatsNewView()
            case .license: LicenseView()
            case .recent: NodeListView(kind: .recent)
            case .favorites: NodeListView(kind: .favorites)
            case .server: ServerConnectionView()
            case .appearance: AppearanceView()
            case .appLock: AppLockView()
            case .transfers: TransfersView()
            }
        }
    }
}

enum SortOrder: String, CaseIterable { case name, date, size }

/// A folder's order: folders first, then by name, date or size.
struct FolderOrder: Equatable {
    var by: SortOrder
    var descending: Bool

    func sorted(_ items: [FileNode]) -> [FileNode] {
        func order<K>(_ key: (FileNode) -> K, _ ascending: (K, K) -> Bool) -> [FileNode] {
            // Each file's key is worked out once (a date is parsed from its ISO text), not once per comparison.
            items.map { ($0, key($0)) }.sorted { a, b in
                if a.0.isDir != b.0.isDir { return a.0.isDir }
                return descending ? ascending(b.1, a.1) : ascending(a.1, b.1)
            }.map(\.0)
        }
        switch by {
        case .name: return order(\.name) { $0.localizedStandardCompare($1) == .orderedAscending }
        case .date: return order({ $0.modified ?? .distantPast }, <)
        case .size: return order(\.bytes, <)
        }
    }
}

struct FolderView: View {
    let id: Int64
    let title: String
    /// The top folder as the Files tab's first screen.
    var root = false
    /// Search results cover the top folder, so its bar buttons and "+" step aside.
    var searching = false

    @Environment(Uploads.self) private var uploads
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .caption) private var tileWidth: CGFloat = 104 // grid tiles widen with the text under them
    @AppStorage("sort") private var sort = SortOrder.name
    @AppStorage("sortDescending") private var descending = false
    @AppStorage("grid") private var grid = false
    @State private var listing: NodeListing?
    /// The folder's files in the chosen order, and the order they were sorted for. Sorted when the listing or the
    /// order changes, not on every redraw: an upload's progress redraws the screen many times a second, each of which
    /// used to sort the folder several times and read every date again for each comparison.
    @State private var ordered: [FileNode] = []
    @State private var orderedBy: FolderOrder?
    @State private var settled = true // false for a moment after list ↔ grid, see below
    @State private var loadError: String?
    /// The server can't be reached: `listing` is the saved one (a folder kept offline) or the one shown before the
    /// connection went, read-only.
    @State private var offline = false
    /// When the listing on screen was last seen on the server, for the offline banner.
    @State private var seenAt: Date?
    /// Counts the loads: only the newest one's answer is shown.
    @State private var asked = 0
    @State private var actions = FileActions()

    var body: some View {
        content
            // List ↔ grid: the new layout fades in (growing a little, unless Reduce Motion is on). The two are not
            // cross-faded: with both scroll views on screen at once the navigation bar lost its large title.
            .opacity(settled ? 1 : 0)
            .scaleEffect(settled || reduceMotion ? 1 : 0.95)
            .background(Theme.plain.ignoresSafeArea()) // stays put while the files fade in
            .largeTitleAtStart(following: grid)
            .onChange(of: grid) {
                settled = false
                DispatchQueue.main.async { withAnimation(.snappy(duration: 0.3)) { settled = true } }
            }
            // The sort order lives in UserDefaults, whose changes arrive outside `withAnimation`.
            .onChange(of: FolderOrder(by: sort, descending: descending)) { withAnimation { reorder() } }
            // Another folder's screen changed the order while this one was underneath.
            .onAppear { if listing != nil, orderedBy != FolderOrder(by: sort, descending: descending) { reorder() } }
            .overlay {
                if let loadError, listing == nil {
                    ErrorState(message: loadError) { Task { await load() } }
                } else if listing == nil {
                    ProgressView()
                } else if shown.isEmpty && uploads.jobs(in: id).isEmpty {
                    EmptyFolder(canAdd: canEdit) { actions.wantsAdd += 1 }
                }
            }
            .navigationTitle(title)
            .refreshProblem(listing == nil ? nil : loadError)
            .refreshable { await load() }
            .task {
                actions.changed = { await load() }
                await load()
            }
            .onLiveChange(folders: [id]) { Task { await load() } }
            .toolbar {
                if !actions.selecting && !searching {
                    ToolbarItem(placement: .topBarTrailing) { Button("Select") { actions.startSelecting() }.disabled(shown.isEmpty) }
                }
            }
            .selectionMode(actions, items: shown, canModify: { _ in canEdit })
            // Search results now cover this folder. A selection left underneath would keep its bar, acting on files
            // nobody can see.
            .onChange(of: searching) { _, on in if on && actions.selecting { actions.endSelection() } }
            #if DEBUG
            .task(id: id) { Screenshots.uploadTest(into: id, uploads) }
            .onReceive(NotificationCenter.default.publisher(for: .tour)) { note in
                switch note.object as? Screenshots.Step {
                case .grid: grid.toggle()
                case .sort(let by): if let by = SortOrder(rawValue: by) { sort = by } else { descending.toggle() }
                case .select(let n): if let first = shown.first { actions.select(first, more: shown.dropFirst().prefix(n - 1).map(\.id)) }
                case .selectNames(let names):
                    let picked = shown.filter { names.contains($0.name) }
                    if let first = picked.first { actions.select(first, more: picked.dropFirst().map(\.id)) }
                case .done: actions.endSelection()
                case .openNode(let n): if root { actions.open(n) }
                case .reload: Task { await load() }
                default: break
                }
            }
            #endif

        .fileActions(actions)
        .addMenu(to: id, place: title, actions: actions, shows: !actions.selecting && !searching, enabled: canEdit)
    }

    /// Nothing can be changed while the saved copy is showing: "+", rename, move and delete are dimmed.
    private var canEdit: Bool { !offline && (listing?.canEdit ?? true) }

    /// The folder as a list or a grid.
    @ViewBuilder
    private var content: some View {
        let jobs = uploads.jobs(in: id)
        let pop: AnyTransition = reduceMotion ? .opacity : .opacity.combined(with: .scale(scale: 0.9))
        if grid {
            ScrollView {
                VStack(spacing: 12) {
                    if offline || listing?.perm == "read" {
                        notes.frame(maxWidth: .infinity, alignment: .leading)
                    }
                    sortBar
                    ForEach(jobs) { job in UploadRow(job: job).transition(.opacity) }
                }
                .padding(.horizontal)
                LazyVGrid(columns: [GridItem(.adaptive(minimum: tileWidth), spacing: 14, alignment: .top)], spacing: 18) {
                    ForEach(shown) { node in FileTile(node: node, actions: actions).transition(pop) }
                }
                .padding(.horizontal)
                .padding(.bottom, 12)
            }
            .background(Theme.plain)
            .animation(.default, value: jobs.map(\.id))
        } else {
            List(selection: actions.ticked) {
                Section {
                    // The banner goes above the order (board 16a), the read-only line too.
                    if offline || listing?.perm == "read" {
                        notes
                            .listRowSeparator(.hidden)
                            .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
                            .selectionDisabled()
                    }
                    sortBar
                        .listRowSeparator(.hidden)
                        .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
                        .selectionDisabled()
                }
                .cloudyPlainRows()
                if !jobs.isEmpty {
                    Section("Uploading") {
                        ForEach(jobs) { job in UploadRow(job: job) }
                    }
                    .cloudyPlainRows()
                }
                Section {
                    ForEach(shown) { node in
                        FileRow(node: node, actions: actions)
                    }
                }
                .cloudyPlainRows()
            }
            .listStyle(.plain)
            .environment(\.editMode, .constant(actions.selecting ? .active : .inactive))
            .plainBackground() // stays when the folder is empty
            .animation(.default, value: jobs.map(\.id))
        }
    }

    /// The lines above the files: the offline banner (board 16a), and/or the folder is a read-only share.
    private var notes: some View {
        VStack(alignment: .leading, spacing: 8) {
            if offline { OfflineBanner(since: seenAt) }
            if listing?.perm == "read" {
                Label("Shared with you as read-only", systemImage: "lock").font(.footnote).foregroundStyle(Theme.textMuted)
            }
        }
    }

    /// Above the files: the order ("Name ⌄") on the left, list or grid on the right.
    private var sortBar: some View {
        HStack {
            sortMenu
            Spacer()
            Button { grid.toggle() } label: {
                Image(systemName: grid ? "list.bullet" : "square.grid.2x2")
                    .font(.title3)
                    .contentTransition(.symbolEffect(.replace))
                    .animation(.snappy(duration: 0.3), value: grid)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(grid ? Text("List view") : Text("Grid view"))
        }
    }

    /// Files moved to the trash leave at once (`actions.gone`), before the server answers.
    private var shown: [FileNode] {
        actions.gone.isEmpty ? ordered : ordered.filter { !actions.gone.contains($0.id) }
    }

    private func reorder() {
        let by = FolderOrder(by: sort, descending: descending)
        ordered = by.sorted(listing?.children ?? [])
        orderedBy = by
    }

    private var sortMenu: some View {
        Menu {
            Picker("Sort by", selection: $sort) {
                Text("Name").tag(SortOrder.name)
                Text("Date").tag(SortOrder.date)
                Text("Size").tag(SortOrder.size)
            }
            Toggle("Descending", isOn: $descending)
        } label: {
            HStack(spacing: 5) {
                Text(sortTitle).font(.body.weight(.medium))
                Image(systemName: descending ? "chevron.up" : "chevron.down").font(.footnote.weight(.bold))
            }
            .foregroundStyle(Color.accentColor)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .menuActionDismissBehavior(.disabled)
        .accessibilityLabel(Text("Sort by \(Text(sortTitle))"))
    }

    private var sortTitle: LocalizedStringKey {
        switch sort {
        case .name: "Name"
        case .date: "Date"
        case .size: "Size"
        }
    }

    /// Whether the rows' menus and swipes offer rename, move and delete: not in a read-only share (like web and
    /// Android) and not while the saved copy is showing. Set with the answer itself each time the folder loads: a
    /// closure that read this screen's state gave the rows what the state was when the screen opened (SwiftUI hands a
    /// captured view its first values while rows are being drawn), so read-only folders offered all three.
    private func allow(_ modify: Bool, offline: Bool = false) {
        actions.canModify = { _ in modify }
        actions.offline = offline
        actions.inFolder = true
    }

    private func load() async {
        let confirmed = actions.confirmed
        asked += 1
        let turn = asked
        do {
            let fresh = try await API.shared.node(id)
            guard turn == asked else { return } // a newer load is on its way: its answer counts
            actions.forget(confirmed)
            // Rows that came or went (upload, delete, a change on another device) slide in and out; the first load just shows.
            withAnimation(listing == nil ? nil : .default) {
                listing = fresh
                offline = false
                reorder()
            }
            seenAt = Date()
            allow(fresh.canEdit)
            loadError = nil
            Offline.shared.loaded(fresh) // a folder kept offline: its saved listing follows
        } catch is CancellationError {
        } catch let e as URLError where e.code == .cancelled {
        } catch {
            // (An older load failing after a newer one got through must not put the saved copy over its answer.)
            guard turn == asked else { return }
            // The server can't be reached: show the folder as it was saved for offline use, if it was, else keep the
            // listing already on screen. Either way read-only, under the offline banner.
            if serverUnreachable(error), let saved = await Offline.shared.savedListing(id) {
                let when = await Offline.shared.savedListingDate(id)
                guard turn == asked else { return }
                withAnimation(listing == nil ? nil : .default) {
                    listing = saved
                    offline = true
                    reorder()
                }
                seenAt = when
                allow(false, offline: true)
                loadError = nil
            } else if serverUnreachable(error), listing != nil {
                withAnimation { offline = true }
                allow(false, offline: true)
                loadError = nil
            } else if let e = error as? APIError, e.said, e.status == 404 {
                // Deleted, or no longer shared: what is on screen can't be used any more.
                listing = nil
                reorder()
                loadError = String(localized: "This item was deleted or is no longer shared with you.")
            } else {
                loadError = errorText(error)
            }
        }
    }
}

/// Board 16a: the connection is gone; what is shown is the listing from `since`.
struct OfflineBanner: View {
    let since: Date?

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: "wifi.slash").accessibilityHidden(true)
            Group {
                if let since {
                    Text("You're offline. Showing files from \(Text(since.formatted(date: Calendar.current.isDateInToday(since) ? .omitted : .abbreviated, time: .shortened)).bold()).")
                } else {
                    Text("You're offline. Showing the files saved on this iPhone.")
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .font(.subheadline)
        .foregroundStyle(Theme.warningOnSoft)
        .padding(.horizontal, 14).padding(.vertical, 10)
        .background(CloudyColor.warningSoft, in: RoundedRectangle(cornerRadius: CloudyRadius.card, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

/// Board 16b: an empty folder; "Add Files" opens the same sheet as the "+".
struct EmptyFolder: View {
    /// False offline or in a read-only share: the button is dimmed and the line above it says so.
    let canAdd: Bool
    let add: () -> Void
    @ScaledMetric(relativeTo: .title) private var disc: CGFloat = 72

    var body: some View {
        VStack(spacing: 10) {
            Image(systemName: "folder").font(.system(size: disc * 0.42)).foregroundStyle(Theme.textMuted)
                .frame(width: disc, height: disc)
                .background(Circle().fill(CloudyColor.elevated))
                .padding(.bottom, 6)
                .accessibilityHidden(true)
            Text("This folder is empty").font(.title3.weight(.bold)).foregroundStyle(Theme.text)
            Text(canAdd ? "Tap + to add files, or upload them from another device." : "You can't add files here right now.")
                .font(.body).foregroundStyle(Theme.textMuted).multilineTextAlignment(.center)
            Button(action: add) {
                Label("Add Files", systemImage: "plus").font(.body.weight(.semibold))
                    .padding(.horizontal, 8)
            }
            .buttonStyle(.bordered).buttonBorderShape(.capsule).controlSize(.large)
            .tint(Color.accentColor)
            .padding(.top, 8)
            .disabled(!canAdd)
        }
        .padding(.horizontal, 32)
        .frame(maxWidth: 420)
    }
}
