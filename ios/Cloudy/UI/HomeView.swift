import SwiftUI

/// The Home tab (board 02): the brand row with the account picture, the search field, shortcuts to Camera Backup,
/// Transfers and the server's state, then the latest files (Recent) and the favorites, each with "See All". What the search field
/// finds covers the screen while something is typed, as on the Files tab.
struct HomeTab: View {
    @Binding var path: [Route]
    @Binding var query: String
    @State private var filter = TypeFilter.all

    var body: some View {
        NavigationStack(path: $path) {
            let searching = !query.trimmingCharacters(in: .whitespaces).isEmpty
            HomeView(path: $path, searching: searching)
                .accessibilityHidden(searching)
                .overlay { if searching { SearchResults(query: query, filter: filter) } }
                .searchField($query, filter: $filter, prompt: "Search in Cloudy")
                .withRoutes()
        }
    }
}

private struct HomeView: View {
    @Binding var path: [Route]
    let searching: Bool
    @Environment(Session.self) private var session
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var home: HomeData?
    @State private var loadError: String?
    @State private var actions = FileActions()
    @State private var reload: Task<Void, Never>?

    private static let recentShown = 3
    private static let favoritesShown = 3

    var body: some View {
        List(selection: actions.ticked) {
            Section {
                shortcuts
                    .listRowSeparator(.hidden)
                    .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 16, trailing: 0)) // room for the shadow
                    .selectionDisabled()
            }
            .listRowBackground(Color.clear)
            if let home {
                section("Recent", route: .recent, nodes: home.recent, max: Self.recentShown,
                        empty: "Files you open, add or change show up here.", recent: true)
                section("Favorites", route: .favorites, nodes: home.favorites, max: Self.favoritesShown,
                        empty: "Star a file or folder to find it here.")
            }
        }
        .largeTitleAtStart()
        .environment(\.editMode, .constant(actions.selecting ? .active : .inactive))
        .groupedBackground()
        .refreshProblem(home == nil ? nil : loadError)
        .overlay {
            if let loadError, home == nil {
                ErrorState(message: loadError) { Task { await load() } }.padding(.top, 160)
            } else if home == nil {
                ProgressView().padding(.top, 160)
            }
        }
        .navigationTitle("Home")
        .toolbar {
            if !actions.selecting && !searching {
                BrandToolbarItem()
                AccountToolbarItem()
            }
        }
        .refreshable {
            async let status: Void = ServerStatus.shared.check()
            await load()
            await status
        }
        .task {
            actions.changed = { await load() }
            actions.reloadAfterPreview = true // the file just opened moves to the top of Recent
            actions.canModify = { $0.owner == nil || $0.owner == Session.shared.user?.id } // others' files: their folder isn't ours to change
            await load()
        }
        // Any change may be a recent file or a favorite, and a file opened on another device moves up Recent: reload,
        // once for a burst of changes, and only while on screen.
        .onLiveChangeWhileVisible(recent: true) { scheduleReload() }
        .fileActions(actions)
        .selectionMode(actions, items: selectable, canModify: actions.canModify)
    }

    // MARK: Shortcuts

    @ViewBuilder
    private var shortcuts: some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 12)) : AnyLayout(HStackLayout(spacing: 12))
        layout {
            ShortcutTile(title: "Camera Backup", icon: "camera", color: TileColor.blue, status: BackupSummary.current()) { path.append(.backup) }
            ShortcutTile(title: "Transfers", icon: "arrow.up.arrow.down", color: TileColor.indigo, status: TransferSummary.current()) { path.append(.transfers) }
            ShortcutTile(title: "Server", icon: "server.rack", color: TileColor.green, status: ServerSummary.current()) { path.append(.server) }
        }
        .fixedSize(horizontal: false, vertical: true) // all as tall as the tallest
        .disabled(actions.selecting)
    }

    // MARK: Sections

    private var shownRecent: [FileNode] {
        Array((home?.recent ?? []).filter { !actions.gone.contains($0.id) && !actions.outOfRecent.contains($0.id) }.prefix(Self.recentShown))
    }

    private var shownFavorites: [FileNode] {
        Array((home?.favorites ?? []).filter { !actions.gone.contains($0.id) }.prefix(Self.favoritesShown))
    }

    /// What multi-select works on: a recent file that is also a favorite counts once.
    private var selectable: [FileNode] {
        var seen = Set<Int64>()
        return (shownRecent + shownFavorites).filter { seen.insert($0.id).inserted }
    }

    @ViewBuilder
    private func section(_ title: LocalizedStringKey, route: Route, nodes: [FileNode], max: Int, empty: LocalizedStringKey,
                         recent: Bool = false) -> some View {
        let shown = Array(nodes.filter { !actions.gone.contains($0.id) && !(recent && actions.outOfRecent.contains($0.id)) }.prefix(max))
        Section {
            if shown.isEmpty {
                Text(empty).font(.subheadline).foregroundStyle(Theme.textMuted)
                    .selectionDisabled()
            }
            ForEach(shown) { node in FileRow(node: node, actions: actions, recentList: recent) }
        } header: {
            HStack(alignment: .firstTextBaseline) {
                Text(title).font(.title2.bold()).foregroundStyle(Theme.text)
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                Button { path.append(route) } label: { Text("See All").foregroundStyle(Color.accentColor) }
                    .buttonStyle(.borderless)
                    .fixedSize()
                    .accessibilityLabel(Text("See all \(Text(title))"))
            }
            .textCase(nil)
        }
        .cloudyRows()
    }

    // MARK: Loading

    private func scheduleReload() {
        reload?.cancel()
        reload = Task {
            try? await Task.sleep(for: .milliseconds(400))
            if !Task.isCancelled { await load() }
        }
    }

    /// `GET /api/home`; servers before 2.6 have no such route: Recent and Favorites come from their own lists then.
    private func load() async {
        let me = session.user?.knownId
        let confirmed = actions.confirmed
        do {
            let fresh: HomeData
            do {
                fresh = try await API.shared.home()
            } catch let e as APIError where e.status == 404 {
                async let recent = API.shared.recent()
                async let favorites = API.shared.favorites()
                fresh = HomeData(recent: Array(try await recent.prefix(8)), favorites: try await favorites)
            }
            if let me, me != session.user?.knownId { return } // signed out meanwhile (account not known yet at the start: keep it)
            actions.forget(confirmed)
            withAnimation(home == nil ? nil : .default) { home = fresh }
            loadError = nil
            ServerStatus.shared.reached()
        } catch is CancellationError {
        } catch let e as URLError where e.code == .cancelled {
        } catch {
            loadError = errorText(error)
        }
    }
}

/// One of Home's shortcuts: an icon, a name and a short state ("On · 48%", "Connected"), opening its screen.
private struct ShortcutTile: View {
    let title: LocalizedStringKey
    let icon: String
    let color: UInt32
    let status: StatusLine
    let open: () -> Void
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .subheadline) private var scale: CGFloat = 1

    var body: some View {
        Button(action: open) {
            VStack(alignment: .leading, spacing: 2) {
                IconTile(color: color, side: 34 * min(scale, 1.5)) { Image(systemName: icon) }
                    .padding(.bottom, 8)
                // Three tiles side by side: one line, shrinking a little before it would wrap ("Camera Backup").
                Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.text)
                    .lineLimit(typeSize.isAccessibilitySize ? 2 : 1).minimumScaleFactor(0.7)
                status.view
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .padding(.horizontal, 10)
            .padding(.vertical, 14)
            .glassPanel()
            .contentShape(RoundedRectangle(cornerRadius: CloudyRadius.panel, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
    }
}

/// A short state with an optional coloured dot: "On · 48%", "● Connected".
struct StatusLine {
    enum Tone { case plain, good, bad, warning }

    var text: String
    var tone = Tone.plain
    var dot = false

    var color: Color {
        switch tone {
        case .plain: Theme.textMuted
        case .good: CloudyColor.successFill
        case .bad: CloudyColor.dangerFill
        case .warning: CloudyColor.warningText
        }
    }

    var view: some View {
        HStack(spacing: 6) {
            if dot { Circle().fill(color).frame(width: 8, height: 8).accessibilityHidden(true) }
            Text(text).font(.subheadline).foregroundStyle(tone == .warning ? color : Theme.textMuted)
                // One word shrinks a little before it would break ("Connect-ed" on the smallest iPhone).
                .lineLimit(text.contains(" ") ? 2 : 1).minimumScaleFactor(0.8)
        }
    }
}

/// Camera Backup's state in a few words, from the backup engine (Home's tile and More's row).
enum BackupSummary {
    @MainActor static func current(short: Bool = false) -> StatusLine {
        let backup = Backup.shared
        guard backup.settings.enabled else { return StatusLine(text: String(localized: "Off")) }
        switch backup.access {
        case .denied, .restricted, .limited:
            return StatusLine(text: String(localized: "Needs access"), tone: .warning)
        default: break
        }
        if short { return StatusLine(text: String(localized: "On")) }
        if backup.running {
            if let p = backup.progress, p.total > 0 {
                let percent = Int((Double(p.index - 1) / Double(p.total) * 100).rounded())
                return StatusLine(text: String(localized: "On · \(percent)%"))
            }
            return StatusLine(text: String(localized: "On · Checking"))
        }
        if backup.waitingForWifi { return StatusLine(text: String(localized: "On · Waiting for Wi-Fi")) }
        if let failed = backup.counts?.failed, failed > 0 {
            return StatusLine(text: String(localized: "\(failed) failed"), tone: .warning)
        }
        return StatusLine(text: String(localized: "On"))
    }
}

/// The server's state in one word, with a dot (Home's tile, More's row).
enum ServerSummary {
    @MainActor static func current() -> StatusLine {
        switch ServerStatus.shared.state {
        case .connected: StatusLine(text: String(localized: "Connected"), tone: .good, dot: true)
        case .offline: StatusLine(text: String(localized: "Offline"), tone: .bad, dot: true)
        case .failed: StatusLine(text: String(localized: "Error"), tone: .bad, dot: true)
        case .unknown: StatusLine(text: String(localized: "Checking…"), dot: true)
        }
    }
}

/// The cloud and "Cloudy" at the top left of Home, without the glass capsule iOS 26 puts around bar items.
private struct BrandToolbarItem: ToolbarContent {
    var body: some ToolbarContent {
        if #available(iOS 26, *) {
            ToolbarItem(placement: .topBarLeading) { brand }.sharedBackgroundVisibility(.hidden)
        } else {
            ToolbarItem(placement: .topBarLeading) { brand }
        }
    }

    private var brand: some View {
        HStack(spacing: 8) {
            Image("CloudSymbol").resizable().scaledToFit().frame(width: 32).foregroundStyle(CloudyColor.primaryButton)
            Text(verbatim: "Cloudy").font(.title2.bold()).foregroundStyle(Theme.text)
        }
        .dynamicTypeSize(.large) // bar items keep their size at larger text sizes
        .fixedSize()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: "Cloudy"))
        .accessibilityAddTraits(.isHeader)
    }
}

/// The account picture at the top right of Home: opens Account. No glass capsule on iOS 26 (the picture is the button).
private struct AccountToolbarItem: ToolbarContent {
    var body: some ToolbarContent {
        if #available(iOS 26, *) {
            ToolbarItem(placement: .topBarTrailing) { AccountButton() }.sharedBackgroundVisibility(.hidden)
        } else {
            ToolbarItem(placement: .topBarTrailing) { AccountButton() }
        }
    }
}

private struct AccountButton: View {
    @Environment(Session.self) private var session

    var body: some View {
        NavigationLink(value: Route.account) {
            Avatar(name: session.user?.name ?? "", size: 36, userId: session.user?.id, version: session.user?.avatar)
                .dynamicTypeSize(.large)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text("Account"))
    }
}
