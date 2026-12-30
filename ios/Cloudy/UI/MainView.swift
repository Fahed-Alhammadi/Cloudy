import SwiftUI

/// The app's tabs, in the bar's order: Home · Files · Photos · Shared · More (redesign 2026-12-07). Search is the field
/// at the top of Home and of the Files tab's top folder. The bar is the same `TabView` on every iOS version (iOS 26
/// draws it as the floating glass bar, earlier versions as the flat one).
enum AppTab: Int, Hashable { case home, files, photos, shared, more }

struct MainView: View {
    @Environment(Session.self) private var session
    @Environment(Uploads.self) private var uploads
    @Environment(\.scenePhase) private var phase
    #if DEBUG
    @State private var tab = Screenshots.firstTab // screenshots
    @State private var filesPath = Screenshots.openPath
    #else
    @State private var tab = AppTab.home
    @State private var filesPath: [Route] = []
    #endif
    @State private var homePath: [Route] = []
    @State private var photosPath: [Route] = []
    @State private var morePath: [Route] = []
    /// Shared's side (With me / By me) and the search texts live here, so they are remembered while the app runs.
    @State private var sharedSide = SharedSide.withYou
    @State private var homeQuery = ""
    @State private var filesQuery = ""
    /// The tabs' icons have been made once (`tabLabel`).
    @State private var iconsMade = false

    var body: some View {
        TabView(selection: $tab) {
            HomeTab(path: $homePath, query: $homeQuery)
                .tabItem { tabLabel("Home", "house", .home) }.tag(AppTab.home)
            FilesTab(path: $filesPath, query: $filesQuery)
                .tabItem { tabLabel("Files", "folder", .files) }.tag(AppTab.files)
            PhotosTab(path: $photosPath)
                .tabItem { tabLabel("Photos", "photo", .photos) }.tag(AppTab.photos)
            SharedTab(side: $sharedSide)
                .tabItem { tabLabel("Shared", "person.2", .shared) }.tag(AppTab.shared)
            MoreTab(path: $morePath)
                .tabItem { tabLabel("More", "ellipsis.circle", .more) }.tag(AppTab.more)
        }
        .onAppear { DispatchQueue.main.async { iconsMade = true } }
        .sensoryFeedback(.success, trigger: uploads.finished)
        // VoiceOver hears how uploads end, wherever its focus is (the haptic alone says nothing to it).
        .onChange(of: uploads.finished) { announce(String(localized: "Upload finished")) }
        .onChange(of: uploads.jobs.filter { $0.error != nil }.count) { old, new in
            if new > old { announce(String(localized: "Upload failed")) }
        }
        // One live-update stream while the app is active; restarts when it comes back.
        .task(id: phase == .active) {
            guard phase == .active else { return }
            await ServerStatus.shared.check() // also refreshes the account's details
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
            case .tab(let t): withAnimation { tab = AppTab(rawValue: t) ?? .home }
            // Animated like a tap: NavigationStack pushes and pops path changes.
            case .files(let p): tab = .files; filesPath = p
            case .home(let p): tab = .home; homePath = p
            case .shared(let side): tab = .shared; sharedSide = side
            case .search(let q): tab = .home; homePath = []; homeQuery = q
            case .more(let p): tab = .more; morePath = p
            case .pop: homePath = []; filesPath = []; photosPath = []; morePath = []
            default: break
            }
        }
        #endif
    }
}

private extension MainView {
    /// A tab's icon: outlined, filled while it is the open tab (board 02; iOS would fill every tab's symbol).
    /// A tab bar made in a window that is already on screen (right after signing in) fills them all the same the first
    /// time, whatever `symbolVariants` says, and asks again only when a symbol changes: so they do once, right after that.
    func tabLabel(_ title: LocalizedStringKey, _ symbol: String, _ me: AppTab) -> some View {
        Label { Text(title) } icon: {
            Image(systemName: tab == me || !iconsMade ? "\(symbol).fill" : symbol)
                .environment(\.symbolVariants, .none)
        }
    }
}
