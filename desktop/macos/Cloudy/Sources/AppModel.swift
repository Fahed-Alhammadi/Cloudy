// The window's model: the core's state (merged from its pushes), what the pages asked the core for, and where the
// window is (page, Settings tab, the account shown). Views read it; buttons call the core through it.
import AppKit
import Observation
import SwiftUI

enum PageID: String, CaseIterable {
    case overview, folders, transfers, activity, conflicts, accounts, settings
}

enum SettingsTab: String { case general, sync, about }

/// Something asked of the core: not there yet, there, or failed.
struct Loaded<T: Equatable>: Equatable {
    var value: T?
    var error: String?
}

@MainActor
@Observable
final class AppModel {
    private(set) var core: CoreHost?
    private(set) var state: AppState?
    private(set) var menu: MenuModel?
    private(set) var startError: String?
    @ObservationIgnored private var raw: [String: Any] = [:]
    @ObservationIgnored private var seenGoTo = 0
    /// Until the first full state is in place, "update" pushes wait here: they carry only what changed since the
    /// last one, so dropping them could lose a change (see `settle`).
    @ObservationIgnored private var settling = true
    @ObservationIgnored private var early: [String] = []

    // where the window is
    var page: PageID = .overview
    var tab: SettingsTab = .general
    var current: String?
    var adding = false
    var legal: String? // About: "license" | "third-party"

    // what the pages asked for
    var numbers: [String: Loaded<Overview>] = [:]
    var serverFolders: [String: Loaded<[ServerFolder]>] = [:]
    var subFolders: [String: Loaded<[ServerFolder]>] = [:]
    var openFolders: [String: Set<String>] = [:]
    var transfers: [String: TransferList] = [:]
    var conflictLists: [String: (count: Int, list: [ConflictInfo])] = [:]
    var ignoreCounts: [String: IgnoreCount]?
    var legalTexts: [String: String] = [:]

    /// Shows the window (a page was asked for: a notification, the menu).
    @ObservationIgnored var showWindow: (() -> Void)?
    @ObservationIgnored var onMenu: ((MenuModel) -> Void)?
    @ObservationIgnored var onState: ((AppState) -> Void)?

    // MARK: start

    func start(config: CoreConfig, platform: MacPlatform) {
        let model = self
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let host = try CoreHost(config: config, platform: platform)
                host.subscribe(CoreEvents { kind, json in
                    DispatchQueue.main.async { MainActor.assumeIsolated { model.push(kind, json) } }
                })
                let first = host.callBlocking("state")
                let menu = host.callBlocking("menu")
                DispatchQueue.main.async {
                    MainActor.assumeIsolated {
                        model.core = host
                        if let first { model.loadState(first) }
                        if let menu { model.push("menu", menu) }
                        model.settle(host, tries: 5)
                    }
                }
            } catch {
                let message = error.localizedDescription
                DispatchQueue.main.async { MainActor.assumeIsolated { model.startError = message } }
            }
        }
    }

    private func loadState(_ json: String) {
        guard let dict = CoreHost.decodeAny(json) as? [String: Any] else { return }
        raw = dict
        decode()
        if let g = state?.goTo { seenGoTo = g.seq ?? 0 }
        if let g = state?.goTo, let id = g.id, state?.accounts.contains(where: { $0.id == id }) == true {
            page = PageID(rawValue: g.page) ?? .overview
            current = id
        } else {
            current = (state?.accounts.first { !$0.configured } ?? state?.accounts.first)?.id
        }
    }

    /// Pushes arrived while the first state was read: it may be older than they are. The whole state is read again
    /// (the core then sends everything anew) until a read passes without a push, so nothing is lost or applied twice.
    private func settle(_ host: CoreHost, tries: Int) {
        if early.isEmpty || state == nil {
            settling = false
            return
        }
        early.removeAll()
        let model = self
        DispatchQueue.global(qos: .userInitiated).async {
            let fresh = host.callBlocking("state")
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    if let fresh, let dict = CoreHost.decodeAny(fresh) as? [String: Any] {
                        model.raw = dict
                        model.decode()
                    }
                    if tries > 1 {
                        model.settle(host, tries: tries - 1)
                    } else {
                        // pushes keep coming: apply what came, in order, and go on as usual
                        model.settling = false
                        let rest = model.early
                        model.early.removeAll()
                        for json in rest { model.push("update", json) }
                    }
                }
            }
        }
    }

    private func push(_ kind: String, _ json: String) {
        switch kind {
        case "update":
            if settling {
                early.append(json)
                return
            }
            guard state != nil, let dict = CoreHost.decodeAny(json) as? [String: Any] else { return }
            merge(dict)
            decode()
            if let g = state?.goTo, let seq = g.seq, seq != seenGoTo {
                seenGoTo = seq
                if let id = g.id, state?.accounts.contains(where: { $0.id == id }) == true {
                    go(PageID(rawValue: g.page) ?? .overview, account: id)
                }
            }
        case "menu":
            if let m = try? JSONDecoder().decode(MenuModel.self, from: Data(json.utf8)) {
                menu = m
                onMenu?(m)
            }
        case "open":
            guard let dict = CoreHost.decodeAny(json) as? [String: Any], let p = dict["page"] as? String else { return }
            if let seq = dict["seq"] as? Int { seenGoTo = seq }
            go(PageID(rawValue: p) ?? .overview, account: dict["id"] as? String)
            showWindow?()
        default:
            break
        }
    }

    /// Updates carry each account's problems, activity and picture only when they changed: merged account by account.
    private func merge(_ data: [String: Any]) {
        let old = (raw["accounts"] as? [[String: Any]] ?? []).reduce(into: [String: [String: Any]]()) { m, a in
            if let id = a["id"] as? String { m[id] = a }
        }
        for (k, v) in data where k != "accounts" { raw[k] = v }
        if let list = data["accounts"] as? [[String: Any]] {
            raw["accounts"] = list.map { a -> [String: Any] in
                guard let id = a["id"] as? String, var merged = old[id] else { return a }
                for (k, v) in a { merged[k] = v }
                return merged
            }
        }
    }

    private func decode() {
        guard let data = try? JSONSerialization.data(withJSONObject: raw),
              let s = try? JSONDecoder().decode(AppState.self, from: data) else { return }
        if s != state {
            state = s
            onState?(s)
        }
    }

    /// Takes the whole state again (after a sign-in: the new account may not have arrived in a push yet).
    func reload() async {
        guard let core else { return }
        if let s = try? await core.call("state", json: "[]") as? [String: Any] {
            raw = s
            decode()
        }
    }

    // MARK: navigation

    var account: Account? {
        guard let s = state else { return nil }
        return s.accounts.first { $0.id == current } ?? s.accounts.first
    }

    enum Screen: Equatable { case signIn(String?), setup(String), page(PageID, String) }

    /// What the window shows: the sign-in (new account or signed out), the setup, or a page.
    var screen: Screen {
        guard let a = account, !adding else { return .signIn(nil) }
        if page == .accounts || page == .settings { return .page(page, a.id) }
        if !a.signedIn { return .signIn(a.id) }
        if !a.configured { return .setup(a.id) }
        return .page(page, a.id)
    }

    /// No account syncs yet: the sign-in steps fill the whole window.
    var firstRun: Bool {
        switch screen {
        case .signIn, .setup: return !(state?.accounts.contains { $0.configured } ?? false)
        case .page: return false
        }
    }

    func go(_ p: PageID, account id: String? = nil, tab t: SettingsTab? = nil) {
        page = p
        if let t { tab = t; legal = nil }
        if let id { current = id }
        adding = false
    }

    // MARK: calls

    func send(_ name: String, _ args: Any?...) { core?.send(name, args) }

    func call(_ name: String, _ args: Any?...) async throws -> Any? { try await callList(name, args) }

    func callList(_ name: String, _ args: [Any?]) async throws -> Any? {
        guard let core else { throw CoreFailure(message: "Cloudy is starting") }
        return try await core.call(name, json: CoreHost.encode(args))
    }

    func call<T: Decodable & Sendable>(_ name: String, _ args: [Any?], as type: T.Type) async throws -> T? {
        guard let core else { throw CoreFailure(message: "Cloudy is starting") }
        return try await core.call(name, json: CoreHost.encode(args), as: type)
    }

    /// An answer {error} or {ok}: the error message, if any.
    func errorOf(_ answer: Any?) -> String? { (answer as? [String: Any])?["error"] as? String }

    // MARK: data the pages ask for

    func loadNumbers(_ a: Account) async {
        let open = Array(openFolders[a.id] ?? [])
        do {
            let n = try await call("overview", [a.id, open], as: Overview.self)
            numbers[a.id] = Loaded(value: n ?? Overview())
        } catch {
            numbers[a.id] = Loaded(value: numbers[a.id]?.value, error: error.localizedDescription)
        }
    }

    func loadFolders(_ a: Account) async {
        guard a.signedIn else { return }
        do {
            let list = try await call("folders", [a.id], as: [ServerFolder].self) ?? []
            serverFolders[a.id] = Loaded(value: list)
        } catch {
            serverFolders[a.id] = Loaded(value: serverFolders[a.id]?.value, error: error.localizedDescription)
        }
    }

    static func subKey(_ a: Account, _ p: String) -> String { "\(a.id)\u{0}\(p)" }

    func loadSub(_ a: Account, _ p: String) async {
        let k = Self.subKey(a, p)
        do {
            subFolders[k] = Loaded(value: try await call("folders", [a.id, p], as: [ServerFolder].self) ?? [])
        } catch {
            subFolders[k] = Loaded(error: error.localizedDescription)
        }
    }

    func toggleOpen(_ a: Account, _ p: String) {
        var set = openFolders[a.id] ?? []
        if set.contains(p) { set = set.filter { $0 != p && !Rel.inside($0, p) } } else { set.insert(p) }
        openFolders[a.id] = set
    }

    func loadTransfers(_ a: Account) async {
        if let x = try? await call("transfers", [a.id], as: TransferList.self), transfers[a.id] != x { transfers[a.id] = x }
    }

    func loadConflicts(_ a: Account) async {
        let list = (try? await call("conflicts", [a.id], as: [ConflictInfo].self)) ?? conflictLists[a.id]?.list ?? []
        conflictLists[a.id] = (a.conflicts, list)
    }

    func loadIgnoreCounts() async {
        if let c = try? await call("ignoreCounts", [], as: [String: IgnoreCount].self), c != ignoreCounts { ignoreCounts = c }
    }

    func loadLegal(_ key: String) async {
        if legalTexts[key] != nil { return }
        do { legalTexts[key] = try await call("legalText", key) as? String ?? "" } catch { legalTexts[key] = error.localizedDescription }
    }

    // MARK: helpers

    /// A path in the home folder as "~/…".
    func tilde(_ p: String?) -> String {
        guard let p else { return "" }
        guard let home = state?.home, !home.isEmpty else { return p }
        if p == home { return "~" }
        if p.hasPrefix(home + "/") { return "~" + p.dropFirst(home.count) }
        return p
    }
}

// MARK: - how an account is doing

enum Tone {
    case ok, busy, paused, warn, bad
    var icon: String {
        switch self { case .ok: "synced"; case .busy: "syncing"; case .paused: "paused"; case .warn, .bad: "failed" }
    }
}

extension Account {
    var tone: Tone {
        let p = status?.phase
        if !signedIn || ["error", "auth", "offline"].contains(p ?? "") { return .bad }
        if paused || !configured { return .paused }
        if p == "syncing" { return .busy }
        return problems.isEmpty ? .ok : .warn
    }

    func isOff(_ p: String) -> Bool { excluded.contains { $0 == p || Rel.inside(p, $0) } }
    func isPartly(_ p: String) -> Bool { !isOff(p) && excluded.contains { Rel.inside($0, p) } }
}
