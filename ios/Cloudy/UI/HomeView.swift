import SwiftUI

/// The Home tab, where the app opens. `query` is set on iOS 17 only, which has no Search tab: Home carries the
/// pull-down search field there, and what it finds covers Home while something is typed.
struct HomeTab: View {
    @Binding var path: [Route]
    var query: Binding<String>? = nil
    @State private var filter = TypeFilter.all

    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if let query {
                    // Home stays underneath (with what it has loaded), so clearing the field shows it at once.
                    HomeView(searching: !query.wrappedValue.trimmingCharacters(in: .whitespaces).isEmpty) { path.append($0) }
                        // Results cover Home: VoiceOver must not reach the rows underneath.
                        .accessibilityHidden(!query.wrappedValue.trimmingCharacters(in: .whitespaces).isEmpty)
                        .overlay {
                            if !query.wrappedValue.trimmingCharacters(in: .whitespaces).isEmpty {
                                SearchResults(query: query.wrappedValue, filter: filter)
                            }
                        }
                        .searchField(query, filter: $filter)
                } else {
                    HomeView { path.append($0) }
                }
            }
            .withRoutes()
        }
    }
}

/// Home's sections for recent files, by the day a file was last changed in the iPhone's time zone.
enum RecentGroup: CaseIterable, Identifiable {
    case today, thisWeek, earlier

    var id: Self { self }

    var title: LocalizedStringKey {
        switch self {
        case .today: "Today"
        case .thisWeek: "This week"
        case .earlier: "Earlier"
        }
    }

    /// Today is today's date (and anything after it: a server clock that runs ahead), This week the six days before
    /// today, Earlier everything else. The three ranges touch and never overlap, so a file changed at midnight
    /// sharp is in exactly one of them: the day that starts then.
    static func of(_ date: Date?, now: Date, calendar: Calendar = .current) -> RecentGroup {
        guard let date else { return .earlier }
        let today = calendar.startOfDay(for: now)
        if date >= today { return .today }
        guard let sixBefore = calendar.date(byAdding: .day, value: -6, to: today) else { return .earlier }
        // The start of that day, asked for again: where clocks go forward at midnight, today starts at 01:00.
        return date >= calendar.startOfDay(for: sixBefore) ? .thisWeek : .earlier
    }
}

/// What people open Cloudy for on a phone: their favorites as a strip of tiles, then the files changed last, grouped
/// by day. "+" adds to the top folder, the same way as in Files.
struct HomeView: View {
    /// iOS 17: search results cover this screen, so its "+" steps aside.
    var searching = false
    /// Opens a screen on Home's own navigation path (the folder "+" has just made).
    let open: (Route) -> Void

    @Environment(Session.self) private var session
    @Environment(Uploads.self) private var uploads
    @Environment(\.scenePhase) private var phase
    @State private var favorites: [FileNode]?
    @State private var recent: [FileNode]?
    @State private var loadError: String?
    /// Each recent file's group, worked out when the list or the day changes (not on every redraw: a date is parsed
    /// from its ISO text, and an upload's progress redraws this screen many times a second).
    @State private var groupOf: [Int64: RecentGroup] = [:]
    @State private var reloadPending = false
    @State private var loading: Task<Void, Never>?
    @State private var actions = FileActions()

    var body: some View {
        let jobs = uploads.jobs(in: session.rootId)
        let stars = shown(favorites)
        let sections = groups
        List(selection: $actions.selection) {
            if !jobs.isEmpty {
                Section("Uploading") {
                    ForEach(jobs) { job in UploadRow(job: job) }
                }
                .selectionDisabled()
            }
            if !stars.isEmpty {
                Section {
                    FavoritesStrip(nodes: stars, actions: actions)
                        .listRowInsets(EdgeInsets())
                        .listRowBackground(Color.clear)
                        .selectionDisabled()
                } header: {
                    HStack {
                        Text("Favorites")
                        Spacer()
                        NavigationLink(value: Route.list(.favorites)) { Text("See all") }
                            .font(.subheadline)
                            // 44 pt to tap without making the header taller.
                            .padding(.vertical, 14).padding(.leading, 16).contentShape(Rectangle()).padding(.vertical, -14)
                            .disabled(actions.selecting)
                    }
                    .textCase(nil)
                }
            }
            ForEach(sections, id: \.group) { group, files in
                Section {
                    ForEach(files) { node in FileRow(node: node, actions: actions) }
                } header: {
                    Text(group.title).textCase(nil)
                }
            }
        }
        .environment(\.editMode, .constant(actions.selecting ? .active : .inactive))
        .overlay {
            if let loadError, recent == nil {
                ErrorState(message: loadError) { Task { await load() } }
            } else if recent == nil {
                ProgressView()
            } else if stars.isEmpty && sections.isEmpty && jobs.isEmpty {
                ContentUnavailableView("Add your first files", systemImage: "doc.badge.plus",
                                       description: Text("Tap + to upload photos, scan a document or create a folder."))
            }
        }
        .groupedBackground()
        .animation(.default, value: jobs.map(\.id))
        .navigationTitle("Home")
        .refreshable { await load() }
        .task {
            actions.changed = { await load() }
            actions.canModify = { $0.owner == Session.shared.user?.id } // others' files: their folder isn't ours to change
            await load()
        }
        // An upload of many files reports each one: they are answered with one reload, not one each.
        .onLiveChange(any: true) { reloadSoon() }
        // "Today" is another day after midnight, and after a night in the background.
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.significantTimeChangeNotification)) { _ in regroup() }
        .onChange(of: phase) { _, p in if p == .active { regroup() } }
        .toolbar {
            if !actions.selecting && !searching { ProfileToolbarItem() }
        }
        .selectionMode(actions, items: sections.flatMap(\.files), canModify: actions.canModify)
        .fileActions(actions)
        .addMenu(to: session.rootId, actions: actions, shows: session.rootId != 0 && !actions.selecting && !searching) {
            open(.folder($0.id, $0.name))
        }
        #if DEBUG
        .task(id: session.rootId) { Screenshots.uploadTest(into: session.rootId, uploads) }
        .onReceive(NotificationCenter.default.publisher(for: .tour)) { note in
            switch note.object as? Screenshots.Step {
            case .select(let n):
                let files = groups.flatMap(\.files)
                if let first = files.first { actions.select(first, more: files.dropFirst().prefix(n - 1).map(\.id)) }
            case .done: actions.endSelection()
            default: break
            }
        }
        #endif
    }

    /// Files moved to the trash leave at once (`actions.gone`), before the server answers.
    private func shown(_ nodes: [FileNode]?) -> [FileNode] {
        let nodes = nodes ?? []
        return actions.gone.isEmpty ? nodes : nodes.filter { !actions.gone.contains($0.id) }
    }

    /// The recent files under Today, This week and Earlier, in the server's order (newest first); groups without
    /// files are left out.
    private var groups: [(group: RecentGroup, files: [FileNode])] {
        let byGroup = Dictionary(grouping: shown(recent)) { groupOf[$0.id] ?? .earlier }
        return RecentGroup.allCases.compactMap { group in byGroup[group].map { (group, $0) } }
    }

    /// "Today" as of now: after a load, after midnight, and when the app comes back.
    private func regroup() {
        let now = Date()
        groupOf = Dictionary((recent ?? []).map { ($0.id, RecentGroup.of($0.modified, now: now)) }, uniquingKeysWith: { a, _ in a })
    }

    private func reloadSoon() {
        guard !reloadPending else { return }
        reloadPending = true
        Task {
            try? await Task.sleep(for: .milliseconds(300))
            reloadPending = false
            await load()
        }
    }

    /// One load at a time, in the order they were asked for: an answer asked for before a change (a delete, an
    /// upload) must not arrive after the newer one's and put a deleted file back on screen.
    private func load() async {
        let previous = loading
        let task = Task { @MainActor in
            await previous?.value
            await fetch()
        }
        loading = task
        await task.value
    }

    private func fetch() async {
        do {
            async let favorites = API.shared.favorites()
            async let recent = API.shared.recent()
            let (stars, files) = try await (favorites, recent)
            // Rows that came or went (upload, delete, a change on another device) slide in and out; the first load just shows.
            withAnimation(self.recent == nil ? nil : .default) {
                self.favorites = stars
                self.recent = files
                regroup()
            }
            loadError = nil
        } catch is CancellationError {
        } catch let e as URLError where e.code == .cancelled {
        } catch {
            loadError = errorText(error)
        }
    }
}

/// Favorites as tiles in a row that scrolls sideways: a picture's thumbnail or the type's icon, the name on up to
/// two lines, and "⋯" for the file's actions.
private struct FavoritesStrip: View {
    let nodes: [FileNode]
    let actions: FileActions
    @ScaledMetric(relativeTo: .caption) private var width: CGFloat = 96 // tiles widen with the text under them

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            LazyHStack(alignment: .top, spacing: 12) {
                ForEach(nodes) { node in
                    FileTile(node: node, actions: actions, inStrip: true).frame(width: min(width, 160))
                }
            }
        }
        // The room the list leaves under its last row for the "+" is not meant for this row's own scrolling.
        .contentMargins(.bottom, 0, for: .scrollContent)
        .scrollClipDisabled()
    }
}
