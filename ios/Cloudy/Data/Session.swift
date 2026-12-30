import Foundation
import Observation
import UIKit

/// Server address and signed-in user (UserDefaults); the device token lives in the Keychain.
@Observable
final class Session {
    static let shared = Session()

    private(set) var server: String
    private(set) var user: User?
    var isLoggedIn: Bool { user != nil && !waitingForKeychain && API.shared.token != nil }
    /// The Keychain couldn't be read (this iPhone hasn't been unlocked since it started): the account is neither
    /// signed in nor signed out until it can be. Nothing is removed meanwhile, and no request goes out without the
    /// token (a 401 would sign the account out).
    private(set) var waitingForKeychain = false
    /// This launch began before the first unlock: the settings may still read as empty for a moment after it, so nothing
    /// is taken for a reinstall (that would throw away a good sign-in).
    private var startedLocked = false
    /// Uploads of an earlier start or sign-in may be waiting for this account: they go on once its details are here.
    private(set) var uploadsWait = true

    private let defaults = UserDefaults.standard
    /// Shared with the share extension (App Group): where the server is; the device token is in the shared Keychain.
    static let sharedDefaults = UserDefaults(suiteName: appGroup) ?? .standard

    private init() {
        // The server address moved to the App Group so that "Share to Cloudy" can reach the server too.
        if Session.sharedDefaults.string(forKey: "server") == nil, let old = defaults.string(forKey: "server") {
            Session.sharedDefaults.set(old, forKey: "server")
        }
        server = ""
        loadAccount()
        #if DEBUG
        // Simulator testing/screenshots: `SIMCTL_CHILD_CLOUDY_SERVER=… SIMCTL_CHILD_CLOUDY_TOKEN=… xcrun simctl launch …`
        let env = ProcessInfo.processInfo.environment
        if let s = env["CLOUDY_SERVER"], let t = env["CLOUDY_TOKEN"] {
            // Stored like a real sign-in, so the Files extension (which reads them) can be tested too.
            Session.sharedDefaults.set(s, forKey: "server")
            try? Keychain.set("token", t)
            server = s
            API.shared.server = s
            API.shared.token = t
            // The profile saved by an earlier launch stays until the fresh one arrives, so the app can also be started
            // while the server is down (to look at what is kept offline).
            if user == nil { user = User(id: "") }
            waitingForKeychain = false
            Task { await refresh() }
        }
        #endif
        API.shared.onUnauthorized = { [weak self] in self?.signOut(.byServer) }
        // The moment the Keychain becomes readable after a launch before the first unlock.
        NotificationCenter.default.addObserver(forName: UIApplication.protectedDataDidBecomeAvailableNotification,
                                               object: nil, queue: .main) { [weak self] _ in self?.retryKeychain() }
    }

    /// Reads the server address, the user and the device token. Only "there is no token" means signed out; a
    /// Keychain that can't be read leaves the question open until `retryKeychain()` gets through. The settings are
    /// read again with it: before the first unlock they can't be read either.
    private func loadAccount(unlocked: Bool = false) {
        server = Session.sharedDefaults.string(forKey: "server") ?? ""
        API.shared.server = server
        let stored = defaults.data(forKey: "user").flatMap { try? JSONDecoder().decode(User.self, from: $0) }
        switch Keychain.read("token") {
        case .value(let token):
            API.shared.token = token
            if let stored {
                user = stored
                waitingForKeychain = false
                Session.markHere()
            } else if server.isEmpty, unlocked, !startedLocked, !Session.wasHere {
                // The app was deleted and installed again: iOS keeps the Keychain but not the settings, so this token
                // belongs to nothing any more. A fresh start, not a sign-in that "can't be read yet" (that screen was
                // the first thing seen after a reinstall).
                Keychain.delete("token")
                API.shared.token = nil
                user = nil
                waitingForKeychain = false
            } else if server.isEmpty {
                // A token but no settings: they could not be read either (before the first unlock). Signed out has
                // no token, so this is not it; ask again in a moment.
                waitingForKeychain = true
            } else {
                // The saved profile is missing but the sign-in is there: go on with it and fetch the profile.
                user = User(id: "")
                waitingForKeychain = false
                Task { await refresh() }
            }
        case .missing:
            API.shared.token = nil
            user = nil
            waitingForKeychain = false
        case .unavailable:
            startedLocked = true
            API.shared.token = nil
            user = stored
            waitingForKeychain = true
        }
    }

    /// Reads the token again after a failed read (when protected data becomes available, and while the app is open).
    func retryKeychain() {
        if waitingForKeychain { loadAccount(unlocked: UIApplication.shared.isProtectedDataAvailable) }
    }

    /// A file that says an account has been signed in since this app was installed. Whether it exists can be asked at any
    /// time, also before the first unlock (its contents are never read), and it goes with the app when that is deleted.
    private static let hereFile = URL.applicationSupportDirectory.appendingPathComponent("signed-in-once")
    static var wasHere: Bool { FileManager.default.fileExists(atPath: hereFile.path) }
    private static func markHere() {
        guard !wasHere else { return }
        try? FileManager.default.createDirectory(at: .applicationSupportDirectory, withIntermediateDirectories: true)
        FileManager.default.createFile(atPath: hereFile.path, contents: nil, attributes: [.protectionKey: FileProtectionType.none])
    }

    var rootId: Int64 { user?.rootId ?? 0 }

    /// Throws, changing nothing, when the sign-in can't be stored: the account that was here stays as it was.
    func signIn(server: String, token: String, user: User) throws {
        // Stored first: nothing about the account changes unless the token is safe in the Keychain (the share and
        // Files extensions read it there, and so does the next launch).
        try Keychain.set("token", token)
        Session.markHere()
        waitingForKeychain = false
        // Another account (or server: node ids are per server) signed in here before: its offline copies go.
        Offline.shared.signedIn(server: server, user: user.id)
        // And its photo backup, before the new sign-in is stored.
        MainActor.assumeIsolated { Backup.shared.signedIn(server: server, user: user) }
        self.server = server
        Session.sharedDefaults.set(server, forKey: "server")
        API.shared.server = server
        API.shared.token = token
        uploadsWait = true
        update(user)
    }

    /// `told`: `user` is an answer of `/api/me`, which also says what the server can do (that to a sign-in does not).
    func update(_ user: User, told: Bool = false) {
        defaults.set(try? JSONEncoder().encode(user), forKey: "user")
        // The Files extension maps the root folder to the location itself.
        if let root = user.rootId { Session.sharedDefaults.set(root, forKey: "rootId") }
        Session.sharedDefaults.set(user.id, forKey: SharePlan.userKey)
        if self.user?.id == "", !user.id.isEmpty { BackgroundUploads.claim(for: user.id, at: server) }
        self.user = user
        if uploadsWait { goOnWithUploads(user, told: told) }
        // Also when the account's details arrive later than the sign-in itself.
        Offline.shared.signedIn(server: server, user: user.id)
        // Photo backup also notes what this server can do (`/api/me` tells).
        MainActor.assumeIsolated { Backup.shared.signedIn(server: server, user: user) }
    }

    /// What another account left waiting goes at once; what this one left goes on when `/api/me` has told what the
    /// server can do (the answer to a sign-in does not).
    private func goOnWithUploads(_ user: User, told: Bool) {
        guard !user.id.isEmpty else { return }
        BackgroundUploads.forget(exceptOf: user.id, at: server)
        MainActor.assumeIsolated { ShareLeftovers.forget(exceptOf: user.id, at: server) }
        guard told else { return }
        uploadsWait = false
        Task { @MainActor in
            await BackgroundUploads.shared.goOnWithKept()
            ShareLeftovers.takeOver()
        }
    }

    /// The server answers again: when `/api/me` failed right after the sign-in, the kept uploads still wait for it.
    func reached() async { if uploadsWait { await refresh() } }

    /// How a sign-in ends.
    enum End {
        /// "Sign Out": the token is revoked on the server too, and nothing of the account stays.
        case byUser
        /// The server no longer takes the token (the device was removed, the password reset), or it can't be read any more.
        case byServer
        /// The account is gone.
        case deleted
    }

    func refresh() async {
        // Dropped when the sign-in ended while the request was out: it would put the old account back.
        let token = API.shared.token
        if let me = try? await API.shared.me() {
            await MainActor.run { if API.shared.token == token, token != nil { update(me, told: true) } }
        }
    }

    /// The user's own "Sign out" also invalidates the token on the server, removes the files kept offline and switches
    /// photo backup off; a sign-out forced by the server (it answered 401) keeps both for when the same account signs in
    /// again, and the uploads that were not through yet. Photo backup's list of what
    /// was uploaded stays in both cases, until another account signs in (`Backup.signedOut`).
    func signOut(_ end: End = .byUser) {
        guard user != nil || waitingForKeychain else { return }
        let revoke = end == .byUser
        let keeping = end == .byServer
        // The id noted for the share sheet, when the saved profile could not be read.
        let whose = [user?.id, Session.sharedDefaults.string(forKey: SharePlan.userKey)].compactMap { $0 }.first { !$0.isEmpty }
        if revoke { Offline.shared.clearAll() }
        // The revoke request gets the token explicitly: `API.shared.token` is cleared below, before the task runs
        // (it used to go out without one, so the server kept the device signed in). The Keychain entry goes now, so a
        // quick sign-in again can't have its new token deleted by this task.
        if revoke, let token = API.shared.token { Task { await API.shared.logout(token: token) } }
        Keychain.delete("token")
        API.shared.token = nil
        waitingForKeychain = false
        // "Share to Cloudy" remembers a folder of this account; it means nothing to the next one.
        Session.sharedDefaults.removeObject(forKey: "shareFolderId")
        Session.sharedDefaults.removeObject(forKey: "shareFolderName")
        Session.sharedDefaults.removeObject(forKey: "rootId")
        Session.sharedDefaults.removeObject(forKey: SharePlan.userKey)
        defaults.removeObject(forKey: "user")
        user = nil
        uploadsWait = true
        FileCache.clear()
        Task { await Thumbnails.shared.clear() }
        Task { await Avatars.shared.clear() }
        // Nothing is uploaded while signed out; the user's own sign-out also switches photo backup off.
        MainActor.assumeIsolated {
            Backup.shared.signedOut(byUser: revoke)
            // More → Transfers: the account's finished and failed transfers go.
            Transfers.shared.clearAll()
            Uploads.shared.signedOut(keeping: keeping, user: whose)
            ShareLeftovers.signedOut(keeping: keeping, user: whose)
        }
    }
}
