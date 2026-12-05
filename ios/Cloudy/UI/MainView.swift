import SwiftUI

/// The app's tabs, in the bar's order. Search is a tab from iOS 18 on (iOS 26 shows it as the round button beside the
/// tab bar); on iOS 17 the Files tab's top folder carries the search field.
enum AppTab: Int, Hashable { case files, favorites, shared, search }

struct MainView: View {
    @Environment(Session.self) private var session
    @Environment(Uploads.self) private var uploads
    @Environment(\.scenePhase) private var phase
    #if DEBUG
    @State private var tab = Screenshots.firstTab // screenshots
    @State private var filesPath = Screenshots.openPath
    #else
    @State private var tab = AppTab.files
    @State private var filesPath: [Route] = []
    #endif
    @State private var favoritesPath: [Route] = []
    /// Shared's side (With you / By you) and the search text live here, so they are remembered while the app runs.
    @State private var sharedSide = SharedSide.withYou
    @State private var query = ""
    @State private var settings = false
    @State private var settingsPath: [Route] = []

    var body: some View {
        tabs
            // Settings is a sheet over whichever tab the profile picture was tapped on.
            .environment(\.showSettings) { settings = true }
            .sheet(isPresented: $settings, onDismiss: { settingsPath = [] }) {
                SettingsView(path: $settingsPath)
            }
            .sensoryFeedback(.success, trigger: uploads.finished)
            // One live-update stream while the app is active; restarts when it comes back.
            .task(id: phase == .active) {
                guard phase == .active else { return }
                await session.refresh()
                // Offline copies follow the server: at most every 15 minutes, not on mobile data. Not part of this
                // task, which ends when the app leaves the screen.
                Task.detached(priority: .utility) { await Offline.shared.refresh() }
                // Photo backup looks for new photos (as often, and by its own rules about mobile data).
                Backup.shared.activated()
                await Live.run()
            }
            #if DEBUG
            .task { Screenshots.shareTest(); await Screenshots.runTour() }
            .onReceive(NotificationCenter.default.publisher(for: .tour)) { note in
                switch note.object as? Screenshots.Step {
                case .tab(let t):
                    let chosen = AppTab(rawValue: t) ?? .files
                    withAnimation { tab = chosen == .search && !searchIsTab ? .files : chosen }
                // Animated like a tap: NavigationStack pushes and pops path changes.
                case .files(let p): tab = .files; filesPath = p
                case .shared(let side): tab = .shared; sharedSide = side
                case .search(let q):
                    if searchIsTab { tab = .search } else { tab = .files; filesPath = [] } // iOS 17: the field is on the top folder
                    query = q
                case .settings(let p): if let p { settingsPath = p; settings = true } else { settings = false }
                case .pop: filesPath = []; favoritesPath = []; settingsPath = []
                default: break
                }
            }
            #endif
    }

    @ViewBuilder
    private var tabs: some View {
        if #available(iOS 18, *), searchIsTab {
            TabView(selection: $tab) {
                Tab("Files", systemImage: "folder", value: AppTab.files) { FilesTab(path: $filesPath) }
                Tab("Favorites", systemImage: "star", value: AppTab.favorites) { FavoritesTab(path: $favoritesPath) }
                Tab("Shared", systemImage: "person.2", value: AppTab.shared) { SharedTab(side: $sharedSide) }
                Tab(value: AppTab.search, role: .search) { SearchTab(query: $query) }
            }
            .searchOnSelection()
        } else {
            TabView(selection: $tab) {
                FilesTab(path: $filesPath, query: $query)
                    .tabItem { Label("Files", systemImage: "folder") }.tag(AppTab.files)
                FavoritesTab(path: $favoritesPath)
                    .tabItem { Label("Favorites", systemImage: "star") }.tag(AppTab.favorites)
                SharedTab(side: $sharedSide)
                    .tabItem { Label("Shared", systemImage: "person.2") }.tag(AppTab.shared)
            }
        }
    }

    /// Whether search has its own tab (iOS 18 and later). Debug builds can look at the iOS 17 layout on a newer
    /// simulator with `CLOUDY_LEGACY_TABS=1`.
    private var searchIsTab: Bool {
        #if DEBUG
        if Screenshots.legacyTabs { return false }
        #endif
        if #available(iOS 18, *) { return true }
        return false
    }
}

private extension View {
    /// Choosing the Search tab puts the cursor in its field, so typing can start at once (iOS 26 and later).
    @ViewBuilder
    func searchOnSelection() -> some View {
        if #available(iOS 26, *) { tabViewSearchActivation(.searchTabSelection) } else { self }
    }
}
