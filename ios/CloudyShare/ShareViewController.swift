import UIKit
import SwiftUI
import UniformTypeIdentifiers
import Observation

/// "Share to Cloudy": collects the shared files into a folder of its own (`SharePlan.directory`), then shows `ShareView`, which uploads
/// them with the app's device token (shared Keychain) to a folder on the server the app is signed in to.
/// With the app lock on it first asks for Face ID, Touch ID or the passcode, like the app itself.
final class ShareViewController: UIViewController {
    private let work = SharePlan.directory.appendingPathComponent("share-\(UUID().uuidString)", isDirectory: true)
    private var finished = false
    private let model = ShareModel()
    private var askedToUnlock = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        isModalInPresentation = true // closed with Cancel or Done, which remove the copies; not by a swipe
        sweepOldCopies()
        API.shared.server = UserDefaults(suiteName: appGroup)?.string(forKey: "server") ?? ""
        model.user = UserDefaults(suiteName: appGroup)?.string(forKey: SharePlan.userKey)
        switch Keychain.read("token") {
        case .value(let token):
            API.shared.token = token
            model.account = API.shared.server.isEmpty ? .signedOut : .signedIn
        case .missing: model.account = .signedOut
        case .unavailable: model.account = .unreadable // not "signed out": the token may be fine
        }
        model.locked = model.account == .signedIn && AppLock.isOn
        // The sheet shows at once ("Preparing…"); copying a long video out of Photos can take a while.
        present(model)
        Task {
            let found = await collect()
            model.folders = found.folders
            model.items = found.items
        }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard model.locked, !askedToUnlock else { return }
        askedToUnlock = true
        Task { await unlock() }
    }

    /// Copies left by a sheet that iOS ended before Upload was tapped: anything older than an hour (another sheet may be
    /// open). Those with a plan wait for the app. Sheets before 1.32.1 kept theirs in tmp.
    private func sweepOldCopies() {
        let fm = FileManager.default
        for dir in [SharePlan.directory, fm.temporaryDirectory] {
            for name in (try? fm.contentsOfDirectory(atPath: dir.path)) ?? [] where name.hasPrefix("share-") {
                let old = dir.appendingPathComponent(name)
                if !SharePlan.exists(old), Date().timeIntervalSince(SharePlan.lastSign(old)) > 3600 { try? fm.removeItem(at: old) }
            }
        }
    }

    /// The system's Face ID / Touch ID / passcode prompt, straight from the user's tap on "Cloudy" in the share
    /// sheet. Until it succeeds the sheet shows no folder and uploads nothing; otherwise it says so and closes.
    private func unlock() async {
        switch await AppLock.authenticate(reason: String(localized: "Unlock Cloudy")) {
        case .ok, .notSetUp: // no passcode on this iPhone: nothing to ask for, as in the app
            model.locked = false
        case .failed:
            model.lockFailed = true
            try? await Task.sleep(for: .seconds(1.8))
            finish()
        }
    }

    private func present(_ model: ShareModel) {
        let host = UIHostingController(rootView: ShareView(model: model, work: work) { [weak self] in
            self?.finish()
        })
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
    }

    /// Ends the extension once (Cancel while the "locked" message is still up must not complete the request twice).
    private func finish() {
        guard !finished else { return }
        finished = true
        try? FileManager.default.removeItem(at: work)
        extensionContext?.completeRequest(returningItems: nil)
    }

    /// Copies every attachment into `work`. A file (photos and videos included) keeps its name; a shared folder is
    /// copied whole and listed with its subfolders, so the sheet can make the same folders on the server.
    private func collect() async -> (items: [SharedItem], folders: [SharedFolder]) {
        try? FileManager.default.createDirectory(at: work, withIntermediateDirectories: true)
        var out: [SharedItem] = []
        var folders: [SharedFolder] = []
        var used = Set<String>()
        for item in extensionContext?.inputItems as? [NSExtensionItem] ?? [] {
            for provider in item.attachments ?? [] {
                let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
                let src: URL?
                var linked = false
                if types.contains(where: { $0.conforms(to: .folder) }) {
                    src = await copy(from: provider, type: .folder)
                } else if let type = types.first(where: { $0.conforms(to: .data) && !$0.conforms(to: .url) }) {
                    src = await copy(from: provider, type: type)
                } else if types.contains(where: { $0.conforms(to: .fileURL) }) {
                    // Files (and other apps) hand a shared folder over as only its address. Uploading that as data
                    // stored a small file called "file URL"; the folder (or file) it points to is copied instead.
                    src = await copyLinked(from: provider)
                    linked = true
                } else {
                    src = nil // a web link or text: not a file
                }
                guard let src else { continue }
                // The sharing app's name for it, except for an address (its "name" is then the words "file URL").
                let given = linked ? nil : provider.suggestedName.flatMap { $0.isEmpty ? nil : $0 }
                let original = linked ? nil : await originalName(of: provider)
                if isFolder(src) {
                    addFolder(src, name: safeFileName(given ?? src.lastPathComponent, fallback: String(localized: "Folder")),
                              items: &out, folders: &folders)
                } else {
                    // Also a folder some app sent as a .zip: uploaded as that file.
                    add(src, name: Self.fileName(given: given, original: original, copy: src.lastPathComponent), used: &used, to: &out)
                }
            }
        }
        return (out, folders)
    }

    /// The name a shared file is uploaded under. The system's copy is named after the type it was asked for, not after
    /// the file: "nginx.conf" shared as plain text came as "nginx.conf.txt", a Files item even as "Configuration.conf"
    /// or ".com.apple.Foundation.NSItemProvider.XXXX.conf". So, in this order: the sharing app's name when it has an
    /// extension; the file's own name (its address, which Files gives), with the app's name in front when it has one;
    /// the app's name with the copy's extension; the copy's name only when nothing else is known.
    nonisolated static func fileName(given: String?, original: String?, copy: String) -> String {
        func ext(_ n: String) -> String { (n as NSString).pathExtension }
        let copy = copy.hasPrefix(".com.apple.") ? "" : copy
        if let g = given, !ext(g).isEmpty { return g }
        if let o = original {
            guard let g = given else { return o }
            return ext(o).isEmpty ? g : "\(g).\(ext(o))"
        }
        if let g = given { return ext(copy).isEmpty ? g : "\(g).\(ext(copy))" }
        return copy.isEmpty ? String(localized: "File") : copy
    }

    /// The shared file's own name, from its address when the sharing app hands one over (Files does).
    private func originalName(of provider: NSItemProvider) async -> String? {
        guard provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) else { return nil }
        return await withCheckedContinuation { cont in
            provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier) { item, _ in
                let url = (item as? URL) ?? (item as? Data).flatMap { URL(dataRepresentation: $0, relativeTo: nil) }
                let name = url.flatMap { $0.isFileURL ? $0.lastPathComponent : nil }
                cont.resume(returning: name.flatMap { $0.isEmpty || $0 == "/" ? nil : $0 })
            }
        }
    }

    /// A shared file at the top, under `name` (see `fileName`), kept to one path component inside `work`.
    private func add(_ src: URL, name: String, used: inout Set<String>, to out: inout [SharedItem]) {
        let name = safeFileName(name)
        var candidate = name, n = 2
        while used.contains(candidate.lowercased()) {
            let base = (name as NSString).deletingPathExtension, ext = (name as NSString).pathExtension
            candidate = ext.isEmpty ? "\(base) (\(n))" : "\(base) (\(n)).\(ext)"
            n += 1
        }
        used.insert(candidate.lowercased())
        let dest = work.appendingPathComponent(candidate)
        // `src` is already our own copy: move it (a second copy doubled the time and disk space for big videos).
        if (try? FileManager.default.moveItem(at: src, to: dest)) != nil {
            out.append(SharedItem(name: candidate, url: dest, size: size(of: dest)))
        }
    }

    /// A shared folder (already our own copy): the folder itself, then every folder and file inside it, parents before
    /// their contents. Links and system clutter (`systemClutter`: ".DS_Store" and the like) are left out.
    private func addFolder(_ root: URL, name: String, items: inout [SharedItem], folders: inout [SharedFolder]) {
        let rootKey = UUID().uuidString
        folders.append(SharedFolder(key: rootKey, name: name, parent: nil))
        let keys: [URLResourceKey] = [.isDirectoryKey, .isRegularFileKey, .isSymbolicLinkKey]
        // Hidden files are part of the folder (".env", ".htaccess", ".gitignore": they were left out without a word);
        // only the system's own clutter stays out, as on the desktop app.
        guard let walk = FileManager.default.enumerator(at: root, includingPropertiesForKeys: keys, options: []) else { return }
        // The walk goes depth first: `open[level - 1]` is the folder an item at `level` is in.
        var open = [rootKey]
        for case let url as URL in walk {
            let level = walk.level
            guard level >= 1, level <= open.count else { walk.skipDescendants(); continue }
            open.removeLast(open.count - level)
            let parent = open[level - 1]
            let values = try? url.resourceValues(forKeys: Set(keys))
            if values?.isSymbolicLink == true { continue }
            if Self.systemClutter(url.lastPathComponent) {
                if values?.isDirectory == true { walk.skipDescendants() }
                continue
            }
            let itemName = safeFileName(url.lastPathComponent)
            if values?.isDirectory == true {
                let key = UUID().uuidString
                folders.append(SharedFolder(key: key, name: itemName, parent: parent))
                open.append(key)
            } else if values?.isRegularFile == true {
                items.append(SharedItem(name: itemName, url: url, size: size(of: url), folder: parent, root: rootKey))
            }
        }
    }

    /// Files the system makes in folders by itself, never the user's: not uploaded.
    nonisolated static func systemClutter(_ name: String) -> Bool {
        [".DS_Store", ".localized", "Icon\r", ".Trashes", ".Spotlight-V100", ".fseventsd", ".TemporaryItems", "Thumbs.db", "desktop.ini"]
            .contains(name) || name.hasPrefix("._")
    }

    private func isFolder(_ url: URL) -> Bool {
        (try? url.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true
    }

    private func size(of url: URL) -> Int64 {
        (try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? NSNumber)?.int64Value ?? 0
    }

    /// Our own copy of the attachment in `work` (a folder is copied with everything in it). The system's copy is used
    /// first; when it gives none, the original in place (Files hands some folders over only that way).
    private func copy(from provider: NSItemProvider, type: UTType) async -> URL? {
        if let url = await withCheckedContinuation({ (cont: CheckedContinuation<URL?, Never>) in
            // The URL is only valid inside the handler, so the copy happens here (synchronously).
            provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
                cont.resume(returning: url.flatMap { self.copyIn($0) })
            }
        }) { return url }
        return await withCheckedContinuation { cont in
            provider.loadInPlaceFileRepresentation(forTypeIdentifier: type.identifier) { url, _, _ in
                cont.resume(returning: url.flatMap { self.copyCoordinated($0) })
            }
        }
    }

    /// The file or folder a shared file address points to, copied into `work` (with the access the sharing app gave).
    private func copyLinked(from provider: NSItemProvider) async -> URL? {
        await withCheckedContinuation { cont in
            provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier) { item, _ in
                let url = (item as? URL) ?? (item as? Data).flatMap { URL(dataRepresentation: $0, relativeTo: nil) }
                guard let url, url.isFileURL else { return cont.resume(returning: nil) }
                cont.resume(returning: self.copyCoordinated(url))
            }
        }
    }

    nonisolated private func copyCoordinated(_ url: URL) -> URL? {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        var copied: URL?
        // Coordinated read: the files may still be downloading from iCloud Drive or another provider.
        NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: nil) { copied = self.copyIn($0) }
        return copied
    }

    nonisolated private func copyIn(_ url: URL) -> URL? {
        let tmp = work.appendingPathComponent("in-\(UUID().uuidString)").appendingPathComponent(safeFileName(url.lastPathComponent))
        try? FileManager.default.createDirectory(at: tmp.deletingLastPathComponent(), withIntermediateDirectories: true)
        return (try? FileManager.default.copyItem(at: url, to: tmp)) != nil ? tmp : nil
    }
}

/// The files to upload; nil while they are still being copied out of the sharing app.
@MainActor @Observable
final class ShareModel {
    enum Account { case signedIn, signedOut, unreadable }

    var items: [SharedItem]?
    /// The shared folders and every folder inside them, each after its parent.
    var folders: [SharedFolder] = []
    var account = Account.signedOut
    /// Whose uploads these are, read once: the app forgets the id when the sign-in ends, which may be while the sheet is open.
    var user: String?
    /// The app lock is on and hasn't been passed yet: no folders, no upload.
    var locked = false
    /// Face ID / Touch ID / the passcode failed or was cancelled; the sheet is about to close.
    var lockFailed = false
}

struct SharedItem: Identifiable {
    let id = UUID()
    let name: String
    let url: URL
    let size: Int64
    /// The shared folder (or folder inside it) this file is in; nil = shared on its own.
    var folder: String? = nil
    /// The shared folder at the top that holds it.
    var root: String? = nil
}

/// A folder to make on the server. `parent` nil = a shared folder, made in the chosen folder under the next free name.
struct SharedFolder: Identifiable {
    let key: String
    let name: String
    let parent: String?
    var id: String { key }
}
