import SwiftUI

enum ListKind: String, Hashable { case favorites, shared }

enum Route: Hashable {
    case folder(Int64, String)
    /// `canEdit`: the user may save changes (false in read-only shares, where saving would get a 403).
    case text(FileNode, canEdit: Bool = true)
    case trash
    case account
    case devices
    case password
    case about
}

/// The Files tab, where the app opens: the top folder. `query` is set on iOS 17 only, which has no Search tab: the
/// top folder carries the pull-down search field there, and what it finds covers the folder while something is typed.
struct FilesTab: View {
    @Environment(Session.self) private var session
    @Binding var path: [Route]
    var query: Binding<String>? = nil
    @State private var filter = TypeFilter.all
    #if DEBUG
    @State private var sharing: FileNode?
    #endif

    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if let query {
                    let searching = !query.wrappedValue.trimmingCharacters(in: .whitespaces).isEmpty
                    // The folder stays underneath (with what it has loaded), so clearing the field shows it at once.
                    top(searching: searching)
                        // Results cover the folder: VoiceOver must not reach the rows underneath.
                        .accessibilityHidden(searching)
                        .overlay {
                            if searching { SearchResults(query: query.wrappedValue, filter: filter) }
                        }
                        .searchField(query, filter: $filter)
                } else {
                    top(searching: false)
                }
            }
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
            case .account: AccountView()
            case .devices: DevicesView()
            case .password: ChangePasswordView()
            case .about: AboutView()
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
    /// The top folder as the Files tab's first screen: its bar also carries the profile picture (Settings).
    var root = false
    /// iOS 17: search results cover the top folder, so its bar buttons and "+" step aside.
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
    @State private var actions = FileActions()

    var body: some View {
        content
            // List ↔ grid: the new layout fades in (growing a little, unless Reduce Motion is on). The two are not
            // cross-faded: with both scroll views on screen at once the navigation bar lost its large title.
            .opacity(settled ? 1 : 0)
            .scaleEffect(settled || reduceMotion ? 1 : 0.95)
            .background(Color(.systemGroupedBackground).ignoresSafeArea()) // stays put while the files fade in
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
                    ContentUnavailableView("This folder is empty", systemImage: "folder",
                                           description: Text("Tap + to upload files or create a folder."))
                }
            }
            .navigationTitle(title)
            .refreshable { await load() }
            .task {
                actions.changed = { await load() }
                actions.canModify = { _ in canEdit } // read-only shares: no rename, move or delete (like web and Android)
                await load()
            }
            .onLiveChange(folders: [id]) { Task { await load() } }
            .toolbar {
                if !actions.selecting && !searching {
                    viewButtons
                    if root { ProfileToolbarItem() }
                }
            }
            .selectionMode(actions, items: shown, canModify: { _ in canEdit })
            // iOS 17: results now cover this folder. A selection left underneath would keep its bar, acting on files
            // nobody can see.
            .onChange(of: searching) { _, on in if on && actions.selecting { actions.endSelection() } }
            #if DEBUG
            .task(id: id) { Screenshots.uploadTest(into: id, uploads) }
            .onReceive(NotificationCenter.default.publisher(for: .tour)) { note in
                switch note.object as? Screenshots.Step {
                case .grid: grid.toggle()
                case .sort(let by): if let by = SortOrder(rawValue: by) { sort = by } else { descending.toggle() }
                case .select(let n): if let first = shown.first { actions.select(first, more: shown.dropFirst().prefix(n - 1).map(\.id)) }
                case .done: actions.endSelection()
                default: break
                }
            }
            #endif

        .fileActions(actions)
        .addMenu(to: id, actions: actions, shows: showsAdd)
    }

    private var canEdit: Bool { listing?.canEdit ?? true }
    private var showsAdd: Bool { canEdit && !actions.selecting && !searching }

    /// The folder as a list or a grid.
    @ViewBuilder
    private var content: some View {
        let jobs = uploads.jobs(in: id)
        let pop: AnyTransition = reduceMotion ? .opacity : .opacity.combined(with: .scale(scale: 0.9))
        if grid {
            ScrollView {
                VStack(spacing: 12) {
                    if listing?.perm == "read" {
                        Label("Shared with you as read-only", systemImage: "lock")
                            .font(.footnote).foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    ForEach(jobs) { job in UploadRow(job: job).transition(.opacity) }
                }
                .padding(.horizontal)
                LazyVGrid(columns: [GridItem(.adaptive(minimum: tileWidth), spacing: 14, alignment: .top)], spacing: 18) {
                    ForEach(shown) { node in FileTile(node: node, actions: actions).transition(pop) }
                }
                .padding(.horizontal)
                .padding(.bottom, 12)
            }
            .background(Color(.systemGroupedBackground))
            .animation(.default, value: jobs.map(\.id))
        } else {
            List(selection: actions.ticked) {
                if !jobs.isEmpty {
                    Section("Uploading") {
                        ForEach(jobs) { job in UploadRow(job: job) }
                    }
                }
                Section {
                    ForEach(shown) { node in
                        FileRow(node: node, actions: actions)
                    }
                } header: {
                    if listing?.perm == "read" {
                        Label("Shared with you as read-only", systemImage: "lock").textCase(nil)
                    }
                }
            }
            .environment(\.editMode, .constant(actions.selecting ? .active : .inactive))
            .scrollContentBackground(.hidden) // the grouped gray behind stays when the folder is empty
            .animation(.default, value: jobs.map(\.id))
        }
    }

    @ToolbarContentBuilder
    private var viewButtons: some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            Button { grid.toggle() } label: {
                Label(grid ? "List view" : "Grid view", systemImage: grid ? "list.bullet" : "square.grid.2x2")
                    .contentTransition(.symbolEffect(.replace))
                    .animation(.snappy(duration: 0.3), value: grid)
            }
            sortMenu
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
            Label("Sort", systemImage: "arrow.up.arrow.down")
        }
        .menuActionDismissBehavior(.disabled)
    }

    private func load() async {
        let confirmed = actions.confirmed
        do {
            let fresh = try await API.shared.node(id)
            actions.forget(confirmed)
            // Rows that came or went (upload, delete, a change on another device) slide in and out; the first load just shows.
            withAnimation(listing == nil ? nil : .default) {
                listing = fresh
                reorder()
            }
            loadError = nil
        } catch is CancellationError {
        } catch let e as URLError where e.code == .cancelled {
        } catch {
            loadError = errorText(error)
        }
    }
}
