#if DEBUG
import SwiftUI
import UniformTypeIdentifiers
import UIKit

/// Debug builds only: opens a screen from the launch environment so App Store screenshots can be taken without
/// tapping (see ios/appstore/README.md). `CLOUDY_TAB` = 0 Home, 1 Files, 2 Photos, 3 Shared, 4 More (default Home;
/// Files when `CLOUDY_OPEN` is set). `CLOUDY_OPEN` = `folder:<id>:<name>`, `text:<id>:<name>` or `share:<id>:<name>`
/// (a folder's share sheet), on the Files tab. `CLOUDY_APPEARANCE=light|dark` starts in that look (More → Appearance
/// is not changed).
/// `CLOUDY_TOUR` = `<folder id>:<folder name>:<text file id>:<text file name>` plays a scripted ~20 s walk
/// through the app for the App Store preview video; screens follow it via `.tour` notifications.
/// `CLOUDY_SCRIPT` = `<seconds>:<step>;…` plays any steps, to look at states and motion without tapping:
/// `tab:<n>`, `folder:<id>:<name>` and `text:<id>:<name>` (on the Files tab), `route:favorites|recent` (Home's "See
/// All" lists), `settings` (the More tab), `route:account|trash|offline|backup|about|whatsnew|license|devices|password|server|appearance|applock|transfers`
/// (that screen on the More tab), `close` (More back to its first screen), `shared:with|by|links` (the Shared tab's side),
/// `search:<text>` (Home's search field), `pop` (every stack back to its first screen),
/// `pin:<name>` and `unpin:<name>` (makes the top folder's file or folder of that name available offline, or removes
/// its copy; logs "CLOUDY pin …" when the download is over),
/// `backup:switch` (taps Photo backup's switch, with the page open: iOS asks for the photo library), `backup:ask` (shows
/// its "Existing photos" question), and without the page: `backup:on:all`, `backup:on:new` (switches it on with that
/// answer; access must have been given, e.g. `xcrun simctl privacy <device> grant photos io.cloudy.app`), `backup:now`, `backup:again` ("Check Server Again"),
/// `backup:off`, `backup:videos:on|off`, `backup:wifi:on|off`, `backup:folder:<name>` (a folder of the top folder);
/// each run logs "CLOUDY backup: <result>" at its end,
/// `download:<name>` (downloads the top folder's file of that name as opening it does, so it shows in Transfers),
/// `grid` (list ↔ grid), `sort:name|date|size|flip`, `select:<n>` (multi-select with the first n files ticked),
/// `select:names:<name>|<name>` (these files of the folder ticked), `done`,
/// `add` (the "+" sheet of the folder on screen), `open:<name>` (the top folder's file of that name in the viewer),
/// `actions` (the viewer's actions sheet), `share:<name>` (the sharing sheet of the top folder's item of that name),
/// `scroll:<points>` (the list on screen, down by that much), `landscape`, `portrait`.
/// Example: `2:tab:1;1:tab:2;1:route:account;2:close;1:landscape`.
/// `CLOUDY_LANDSCAPE=1` starts rotated, `CLOUDY_LOCK=1` shows the app-lock screen (and keeps it), `CLOUDY_ICONS=1` shows
/// one row per file type, `CLOUDY_LOGIN_ERROR=<text>` shows the sign-in screen with that error.
enum Screenshots {
    private static let env = ProcessInfo.processInfo.environment

    /// What `CLOUDY_OPEN` asks for: the Files tab's path, or the folder whose share sheet opens.
    private static let open: (path: [Route], share: FileNode?) = {
        guard let open = env["CLOUDY_OPEN"] else { return ([], nil) }
        let parts = open.split(separator: ":", maxSplits: 2).map(String.init)
        guard parts.count == 3, let id = Int64(parts[1]) else { return ([], nil) }
        switch parts[0] {
        case "folder": return ([.folder(id, parts[2])], nil)
        case "text": return ([.text(FileNode(id: id, name: parts[2], isDir: false))], nil)
        case "share": return ([], FileNode(id: id, name: parts[2], isDir: true))
        default: return ([], nil)
        }
    }()
    static var openPath: [Route] { open.path }
    static var shareOnOpen: FileNode? { open.share }

    /// `CLOUDY_TAB`, else Home (where the app opens), or Files when `CLOUDY_OPEN` opens something there.
    static var firstTab: AppTab {
        if let tab = env["CLOUDY_TAB"].flatMap(Int.init).flatMap(AppTab.init) { return tab }
        return env["CLOUDY_OPEN"] == nil ? .home : .files
    }

    /// `CLOUDY_UPLOAD_TEST=[single:]<count>x<bytes>[,<count>x<bytes>…]`: uploads that many generated files of that size
    /// into the first folder shown, which is the top folder on the Files tab (the photo picker and file importer can't be scripted); `single:` sends each on its
    /// own, as with a server before 2.3. Each file starts with its own name. Logs "CLOUDY_UPLOAD_TEST done: … s" once
    /// none is left running. `CLOUDY_UPLOAD_DISMISS=<n>` cancels the n-th file a second after the start.
    /// `CLOUDY_UPLOAD_NAME=<prefix>` names the files `<prefix><n>.bin` instead of `test-<time>-<n>.bin`.
    @MainActor static func uploadTest(into folder: Int64, _ uploads: Uploads) {
        guard folder != 0, let spec = env["CLOUDY_UPLOAD_TEST"], !uploadTestStarted else { return }
        uploadTestStarted = true
        let single = spec.hasPrefix("single:")
        let sizes = spec.dropFirst(single ? 7 : 0).split(separator: ",").flatMap { group -> [Int] in
            let p = group.split(separator: "x")
            guard p.count == 2, let count = Int(p[0]), let size = Int(p[1]), count > 0, size >= 0 else { return [] }
            return Array(repeating: size, count: count)
        }
        guard !sizes.isEmpty else { return }
        if single { API.shared.batchUnavailable = true }
        let stamp = Int(Date().timeIntervalSince1970)
        let files = sizes.enumerated().map { i, size in
            let name = env["CLOUDY_UPLOAD_NAME"].map { "\($0)\(i + 1).bin" } ?? "test-\(stamp)-\(i + 1).bin"
            let url = FileManager.default.temporaryDirectory.appendingPathComponent("upload-" + name)
            var bytes = Data(count: size)
            if size > 0 { bytes.withUnsafeMutableBytes { arc4random_buf($0.baseAddress!, size) } }
            let head = Data(name.utf8)
            bytes.replaceSubrange(0..<min(head.count, size), with: head.prefix(size))
            try? bytes.write(to: url)
            return (url, name)
        }
        let started = Date()
        // `CLOUDY_UPLOAD_LATE=<seconds>`: the files get ready only then, also when the app was left meanwhile.
        if let late = env["CLOUDY_UPLOAD_LATE"].flatMap(Double.init) {
            Task { @MainActor in
                await BackgroundTime.hold("late") {
                    try? await Task.sleep(for: .seconds(late))
                    NSLog("CLOUDY_UPLOAD_TEST late: %d files are ready", files.count)
                    for (url, name) in files { uploads.start(url, name: name, parentId: folder) }
                    try? await Task.sleep(for: .seconds(2))
                }
            }
            return
        }
        for (url, name) in files { uploads.start(url, name: name, parentId: folder) }
        // `CLOUDY_UPLOAD_DISMISS=<n>`: taps ✕ on the n-th file's row a second later.
        if let n = env["CLOUDY_UPLOAD_DISMISS"].flatMap(Int.init), n >= 1, n <= files.count {
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(1))
                if let job = uploads.jobs.first(where: { $0.name == files[n - 1].1 }) { uploads.dismiss(job.id) }
            }
        }
        Task { @MainActor in
            while uploads.jobs.contains(where: { $0.error == nil }) { try? await Task.sleep(for: .milliseconds(20)) }
            NSLog("CLOUDY_UPLOAD_TEST done: %d files, %lld bytes in %.2f s, %d failed%@", sizes.count, Int64(sizes.reduce(0, +)),
                  Date().timeIntervalSince(started), uploads.jobs.count, single ? " (one by one)" : "")
        }
    }
    private static var uploadTestStarted = false

    static var lock: Bool { env["CLOUDY_LOCK"] != nil }
    static var icons: Bool { env["CLOUDY_ICONS"] != nil }
    static var loginError: String? { env["CLOUDY_LOGIN_ERROR"] }

    /// Turns the window (the simulator can't be rotated from the command line).
    @MainActor static func rotate(landscape: Bool) {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        scene?.requestGeometryUpdate(.iOS(interfaceOrientations: landscape ? .landscapeRight : .portrait))
    }

    /// One row per file type, to judge the tiles' glyphs and tints side by side.
    struct IconSamples: View {
        var body: some View {
            let names = ["Folder", "Photo.jpg", "Clip.mp4", "Song.mp3", "Paper.pdf", "Backup.zip", "Budget.xlsx", "Deck.pptx",
                         "Letter.docx", "Notes.txt", "Disk.bin"]
            let mimes = ["Photo.jpg": "image/jpeg", "Clip.mp4": "video/mp4", "Song.mp3": "audio/mpeg", "Paper.pdf": "application/pdf",
                         "Notes.txt": "text/plain"]
            let nodes = names.enumerated().map { i, n in
                FileNode(id: Int64(i + 1), name: n, isDir: i == 0, size: 48_000, mime: mimes[n], favorite: i % 4 == 1, shared: i % 5 == 2)
            }
            NavigationStack {
                List(nodes) { NodeRow(node: $0) }.navigationTitle(Text(verbatim: "File types"))
            }
        }
    }

    /// `CLOUDY_SHARE_TEST=1`: opens the system share sheet with a small text file, to check that the "Cloudy"
    /// share extension is offered and works (simulator testing); `CLOUDY_SHARE_TEST=<n>` shares n such files;
    /// `CLOUDY_SHARE_TEST=folder` shares a folder "Trip 2026" (subfolders, an empty one, a hidden file) and one file.
    @MainActor static func shareTest() {
        guard let spec = env["CLOUDY_SHARE_TEST"] else { return }
        let tmp = FileManager.default.temporaryDirectory
        let urls: [Any]
        if spec == "names" {
            // A ".conf" file shared as a file (like Files), and a ".log" that an app hands over only as plain text with
            // its address: both must arrive under their own names, not "….txt".
            let conf = tmp.appendingPathComponent("nginx.conf"), log = tmp.appendingPathComponent("server.log")
            try? "server { listen 80; }".write(to: conf, atomically: true, encoding: .utf8)
            try? "started".write(to: log, atomically: true, encoding: .utf8)
            let text = NSItemProvider()
            text.registerFileRepresentation(forTypeIdentifier: UTType.plainText.identifier, fileOptions: [], visibility: .all) { done in
                done(log, false, nil); return nil
            }
            text.registerItem(forTypeIdentifier: UTType.fileURL.identifier) { done, _, _ in done?(log as NSURL, nil) }
            urls = [conf, text]
        } else if spec == "folder" {
            let root = tmp.appendingPathComponent("Trip 2026")
            try? FileManager.default.removeItem(at: root)
            for (path, text) in [("notes.txt", "packing list"), ("Day 1/plan.txt", "museum"), ("Day 1/Photos/a.txt", "photo a"),
                                 ("Day 2/plan.txt", "beach"), (".DS_Store", "hidden"), (".env", "KEY=1")] {
                let url = root.appendingPathComponent(path)
                try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
                try? text.write(to: url, atomically: true, encoding: .utf8)
            }
            try? FileManager.default.createDirectory(at: root.appendingPathComponent("Empty"), withIntermediateDirectories: true)
            let loose = tmp.appendingPathComponent("share-test.txt")
            try? "hello from the share sheet".write(to: loose, atomically: true, encoding: .utf8)
            urls = [root, loose]
        } else {
            urls = (1...max(Int(spec) ?? 1, 1)).map { i in
                let url = tmp.appendingPathComponent(i == 1 ? "share-test.txt" : "share-test-\(i).txt")
                try? "hello from the share sheet \(i)".write(to: url, atomically: true, encoding: .utf8)
                return url
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
            let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
            guard let root = scene?.keyWindow?.rootViewController else { return }
            var top = root
            while let p = top.presentedViewController { top = p }
            top.present(UIActivityViewController(activityItems: urls, applicationActivities: nil), animated: true)
        }
    }

    enum Step {
        case tab(Int)
        /// The Files tab's path (the tab comes to the front).
        case files([Route])
        /// Home's path.
        case home([Route])
        case shared(SharedSide)
        case search(String)
        /// The More tab with this path.
        case more([Route])
        case pop
        case share(FileNode?)
        case type(String)
        case grid
        case sort(String)
        case select(Int)
        case selectNames([String])
        case done
        /// The "+" sheet of the folder on screen.
        case add
        /// Opens this file of the top folder in the viewer.
        case openNode(FileNode)
        /// The viewer's actions sheet.
        case actions
        /// The folder on screen asks the server again (after `offline`).
        case reload
        /// For the Photo backup page: "switch" or "ask".
        case backup(String)
    }

    /// Things to do once the first screen is up: rotate, play `CLOUDY_SCRIPT`.
    static func start() async {
        if env["CLOUDY_LANDSCAPE"] != nil {
            try? await Task.sleep(nanoseconds: 300_000_000)
            await rotate(landscape: true)
        }
        for item in (env["CLOUDY_SCRIPT"] ?? "").split(separator: ";") {
            let p = item.split(separator: ":", maxSplits: 3, omittingEmptySubsequences: false).map(String.init)
            guard p.count >= 2, let wait = Double(p[0]) else { continue }
            let arg = p.count > 2 ? p[2] : "", name = p.count > 3 ? p[3] : ""
            try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
            var step: Step?
            switch p[1] {
            case "tab": step = .tab(Int(arg) ?? 0)
            case "folder": step = .files([.folder(Int64(arg) ?? 0, name)])
            case "text": step = .files([.text(FileNode(id: Int64(arg) ?? 0, name: name, isDir: false))])
            case "route":
                // Account, and what is reached through it, are screens of the More tab; Recent and Favorites of Home.
                let inMore: [String: [Route]] = ["account": [.account], "trash": [.trash], "offline": [.offline], "backup": [.backup], "about": [.about],
                                                 "whatsnew": [.about, .whatsNew], "license": [.about, .license],
                                                 "devices": [.account, .devices], "password": [.account, .password], "server": [.server],
                                                 "appearance": [.appearance], "applock": [.appLock],
                                                 "transfers": [.transfers]]
                let onHome: [String: [Route]] = ["favorites": [.favorites], "recent": [.recent]]
                step = onHome[arg].map { .home($0) } ?? inMore[arg].map { .more($0) }
            case "settings", "close": step = .more([])
            case "shared": step = .shared(arg == "by" ? .byYou : arg == "links" ? .links : .withYou)
            case "search": step = .search(name.isEmpty ? arg : arg + ":" + name)
            case "pop": step = .pop
            case "grid": step = .grid
            case "sort": step = .sort(arg)
            case "select": step = arg == "names" ? .selectNames(name.split(separator: "|").map(String.init)) : .select(Int(arg) ?? 1)
            case "done": step = .done
            case "add": step = .add
            case "actions": step = .actions
            case "offline":
                // Every request now fails as without a connection; the folder on screen tries again (board 16a).
                API.debugOffline = true
                step = .reload
            case "open", "share": await openOrShare(p[1], name.isEmpty ? arg : arg + ":" + name)
            case "scroll": await scroll(by: Double(arg) ?? 200)
            case "landscape", "portrait": await rotate(landscape: p[1] == "landscape")
            case "pin", "unpin": await offline(pin: p[1] == "pin", name: name.isEmpty ? arg : arg + ":" + name)
            case "download": await download(name.isEmpty ? arg : arg + ":" + name)
            case "backup": if arg == "switch" || arg == "ask" { step = .backup(arg) } else { await backup(arg, name) }
            default: break
            }
            if let step { await MainActor.run { NotificationCenter.default.post(name: .tour, object: step) } }
        }
    }

    /// `scroll:<points>`: moves the tallest list on screen, to see what its rows look like under the bars.
    @MainActor private static func scroll(by points: Double) {
        func lists(in view: UIView) -> [UIScrollView] {
            view.isHidden ? [] : ((view as? UICollectionView).map { [$0] } ?? []) + view.subviews.flatMap(lists)
        }
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        let all = windows.flatMap(lists).filter { $0.window != nil && $0.bounds.height > 300 }
        guard let list = all.max(by: { $0.contentSize.height < $1.contentSize.height }) else { return NSLog("CLOUDY scroll: no list on screen") }
        list.setContentOffset(CGPoint(x: 0, y: list.contentOffset.y + points), animated: true)
    }

    /// `pin:<name>` / `unpin:<name>`: the menu's "Make available offline" / "Remove offline copy" for the item of that
    /// name in the top folder, without tapping.
    private static func offline(pin: Bool, name: String) async {
        // The account's details (and with them the top folder) may still be on their way.
        var root: Int64 = 0, tries = 0
        while root == 0, tries < 50 {
            root = await MainActor.run { Session.shared.rootId }
            if root == 0 { try? await Task.sleep(for: .milliseconds(100)) }
            tries += 1
        }
        guard let node = (try? await API.shared.node(root))?.children?.first(where: { $0.name == name }) else {
            NSLog("CLOUDY pin: \"%@\" is not in the top folder", name)
            return
        }
        guard pin else { return await MainActor.run { Offline.shared.unpin(node.id) } }
        let download = await MainActor.run { Offline.shared.pin(node) }
        Task {
            do { try await download.value; NSLog("CLOUDY pin: \"%@\" is available offline", name) }
            catch { NSLog("CLOUDY pin: \"%@\" failed: %@", name, errorText(error)) }
        }
    }

    /// `open:<name>`: the top folder's file of that name in the viewer; `share:<name>`: its sharing sheet.
    private static func openOrShare(_ what: String, _ name: String) async {
        var root: Int64 = 0, tries = 0
        while root == 0, tries < 50 {
            root = await MainActor.run { Session.shared.rootId }
            if root == 0 { try? await Task.sleep(for: .milliseconds(100)) }
            tries += 1
        }
        guard let node = (try? await API.shared.node(root))?.children?.first(where: { $0.name == name }) else {
            NSLog("CLOUDY %@: \"%@\" is not in the top folder", what, name)
            return
        }
        let step: Step = what == "open" ? .openNode(node) : .share(node)
        await MainActor.run { NotificationCenter.default.post(name: .tour, object: step) }
    }

    /// `download:<name>`: downloads the top folder's file of that name the way opening it does (it shows in Transfers),
    /// without opening it.
    private static func download(_ name: String) async {
        var root: Int64 = 0, tries = 0
        while root == 0, tries < 50 {
            root = await MainActor.run { Session.shared.rootId }
            if root == 0 { try? await Task.sleep(for: .milliseconds(100)) }
            tries += 1
        }
        guard let node = (try? await API.shared.node(root))?.children?.first(where: { $0.name == name }) else {
            NSLog("CLOUDY download: \"%@\" is not in the top folder", name)
            return
        }
        Task {
            do { _ = try await FileCache.fetch(node); NSLog("CLOUDY download: \"%@\" done", name) }
            catch { NSLog("CLOUDY download: \"%@\" failed: %@", name, errorText(error)) }
        }
    }

    /// `backup:<what>[:<value>]`: Photo backup's switches and button, without tapping.
    private static func backup(_ what: String, _ value: String) async {
        // Switching on needs the account's details (they name the account the backup belongs to).
        var tries = 0
        while await MainActor.run(body: { Session.shared.rootId }) == 0, tries < 50 {
            try? await Task.sleep(for: .milliseconds(100))
            tries += 1
        }
        let folder: FileNode?
        if what == "folder" {
            let root = await MainActor.run { Session.shared.rootId }
            folder = (try? await API.shared.node(root))?.children?.first(where: { $0.isDir && $0.name == value })
            if folder == nil { NSLog("CLOUDY backup: no folder \"%@\" in the top folder", value) }
        } else {
            folder = nil
        }
        await MainActor.run {
            let backup = Backup.shared
            backup.checkAccess()
            switch what {
            case "on": backup.turnOn(all: value == "all")
            case "off": backup.turnOff()
            case "now": backup.run(asked: true)
            case "again": backup.checkAgain()
            case "videos": backup.setIncludeVideos(value == "on")
            case "wifi": backup.setWifiOnly(value == "on")
            case "folder": if let folder { backup.setFolder(id: folder.id, name: folder.name) }
            default: break
            }
        }
    }

    /// Starts the tour if `CLOUDY_TOUR` is set; waits a few seconds first so the recording can start.
    static func runTour() async {
        guard let tour = env["CLOUDY_TOUR"] else { return }
        let p = tour.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
        guard p.count >= 4, let folderId = Int64(p[0]), let textId = Int64(p[2]) else { return }
        let folder = FileNode(id: folderId, name: p[1], isDir: true)
        let text = FileNode(id: textId, name: p[3], isDir: false)
        // Files → a folder → its share sheet → Home → Photos → Shared → typing in the note.
        let script: [(Double, Step)] = [
            (2.5, .files([.folder(folderId, p[1])])),
            (3.0, .share(folder)),
            (3.5, .share(nil)),
            (1.0, .files([])),
            (1.0, .tab(AppTab.home.rawValue)),
            (2.0, .tab(AppTab.photos.rawValue)),
            (2.0, .tab(AppTab.shared.rawValue)),
            (2.5, .files([.text(text)])),
            (1.5, .type("\n## Call\n- Amira about the launch")),
        ]
        for (wait, step) in script {
            try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
            await MainActor.run { NotificationCenter.default.post(name: .tour, object: step) }
        }
    }
}

extension Notification.Name {
    static let tour = Notification.Name("cloudyTour")
}
#endif
