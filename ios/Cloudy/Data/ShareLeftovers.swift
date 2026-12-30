import Foundation

/// Goes on with uploads of "Share to Cloudy" whose sheet iOS stopped or ended before they were through (`SharePlan`).
/// Looked for when the app starts and each time it comes to the screen.
@MainActor
enum ShareLeftovers {
    private static var running = false
    /// Asked for once more while it was looking (the account became known meanwhile).
    private static var again = false
    private static var later: Task<Void, Never>?

    static func takeOver() {
        guard Session.shared.isLoggedIn else { return }
        guard !running else { again = true; return }
        running = true
        Task { @MainActor in
            await BackgroundTime.hold("shared") { await look() }
            running = false
            if again { again = false; takeOver() }
        }
    }

    /// Signed out: no copy stays. `keeping`: the server ended the sign-in of `user` (nil: not known); what the sheets had
    /// not sent waits until its owner signs in again.
    static func signedOut(keeping: Bool = false, user: String? = nil) {
        later?.cancel()
        for dir in all() {
            guard keeping, var plan = SharePlan.read(dir) else { try? FileManager.default.removeItem(at: dir); continue }
            guard plan.user == nil else { continue }
            let at = SharePlan.lastSign(dir)
            plan.user = user ?? noOwner
            plan.write(dir)
            SharePlan.alive(dir, at: at) // this was not the sheet
        }
    }

    /// How many files wait here.
    static var count: Int { all().reduce(0) { $0 + (SharePlan.read($1)?.files.count ?? 0) } }

    /// What sheets of any other account than this one left goes.
    static func forget(exceptOf user: String, at server: String) {
        for dir in all() where SharePlan.read(dir).map({ !$0.belongs(to: user, at: server) && !$0.isNobodys(at: server) }) ?? false { try? FileManager.default.removeItem(at: dir) }
    }

    private static func all() -> [URL] {
        (try? FileManager.default.contentsOfDirectory(at: SharePlan.directory, includingPropertiesForKeys: nil)) ?? []
    }

    private static func look() async {
        var waiting = false
        for dir in all() {
            let silent = Date().timeIntervalSince(SharePlan.lastSign(dir))
            guard SharePlan.exists(dir) else {
                // Never sent (the user had not tapped Upload): another sheet may be open now.
                if silent > 3600 { try? FileManager.default.removeItem(at: dir) }
                continue
            }
            var mine = dir
            if dir.lastPathComponent.hasPrefix("share-") {
                guard silent > SharePlan.silence else { waiting = true; continue }
                // From this moment on the sheet, should it come back, finds nothing and leaves it to the app.
                mine = SharePlan.directory.appendingPathComponent("taken-" + UUID().uuidString, isDirectory: true)
                guard (try? FileManager.default.moveItem(at: dir, to: mine)) != nil else { continue }
            }
            await go(mine)
        }
        later?.cancel()
        guard waiting else { return }
        // A sheet that was alive a moment ago: it may be gone by then.
        later = Task { @MainActor in
            try? await Task.sleep(for: .seconds(SharePlan.silence + 1))
            if !Task.isCancelled { takeOver() }
        }
    }

    private static func go(_ dir: URL) async {
        guard let user = Session.shared.user?.id, !user.isEmpty else { return } // not known yet: with the next look
        if var plan = SharePlan.read(dir), plan.isNobodys(at: Session.shared.server) {
            guard await API.shared.owns(user, folder: plan.target) else { return } // it waits
            plan.user = user
            plan.write(dir)
        }
        guard var plan = SharePlan.read(dir), let token = API.shared.token, plan.belongs(to: user, at: Session.shared.server) else {
            try? FileManager.default.removeItem(at: dir) // unreadable, or another server's
            return
        }
        do {
            try await makeFolders(&plan, dir)
        } catch {
            return // no connection: with the next look
        }
        guard API.shared.token == token else { return } // signed out meanwhile
        for file in plan.files {
            let url = dir.appendingPathComponent(file.path)
            guard FileManager.default.fileExists(atPath: url.path) else { continue } // taken over before
            let folder = file.folder.flatMap { key in plan.folders.first { $0.key == key }?.id } ?? plan.target
            Uploads.shared.takeOver(url, name: file.name, size: file.size, parentId: folder)
        }
        try? FileManager.default.removeItem(at: dir)
        #if DEBUG
        NSLog("CLOUDY shared: %d files taken over", plan.files.count)
        #endif
    }

    private static func makeFolders(_ plan: inout SharePlan, _ dir: URL) async throws {
        guard plan.folders.contains(where: { $0.id == nil }) else { return }
        for i in plan.folders.indices where plan.folders[i].id == nil {
            let f = plan.folders[i]
            let parent = f.parent.flatMap { key in plan.folders.first { $0.key == key }?.id } ?? plan.target
            var asked = f.asked
            let id: Int64
            do {
                id = try await API.shared.makeShared(f.name, in: parent, inside: f.parent != nil, asked: f.asked) { asked = $0
                    plan.folders[i].asked = asked
                    plan.write(dir)
                }
            } catch let e as APIError where e.said && [403, 404, 409].contains(e.status) && f.parent == nil && plan.target != Session.shared.rootId {
                // The chosen folder is gone or no longer shared with this account: at the top, where it is found.
                plan.target = Session.shared.rootId
                id = try await API.shared.makeShared(f.name, in: plan.target, inside: false, asked: nil) { _ in }
            }
            plan.folders[i].id = id
            plan.write(dir)
        }
    }
}

extension SharePlan {
    func belongs(to user: String, at server: String) -> Bool { (self.user ?? user) == user && oneServer(self.server, server) }
    func isNobodys(at server: String) -> Bool { user == noOwner && oneServer(self.server, server) }
}
