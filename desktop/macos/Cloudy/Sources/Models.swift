// What the core sends: the window state (`state` call and `update` pushes), the tray menu model (`menu` pushes) and
// the answers of the window's calls. Field names follow app.rs (`snapshot`, `account_snapshot`, `menu_model`) and
// sync_types.rs; everything is decoded leniently, so a field the core adds later never breaks the window.
import Foundation

struct AppState: Decodable, Equatable {
    var accounts: [Account] = []
    var openAtLogin = false
    var autoUpdate = true
    var home: String?
    var badges: Badges?
    var weakStore = false
    var version = ""
    var theme = "system"
    var notify = NotifySettings()
    var speed = Speeds()
    var ignore: [String] = []
    var proxySettings = false
    var goTo: GoTo?
    var update: UpdateState?
    var computer = ""

    struct Badges: Decodable, Equatable { var state: String; var `where`: String }
    struct NotifySettings: Decodable, Equatable { var stopped = true; var conflict = true; var update = false }
    struct SpeedLimit: Decodable, Equatable { var on: Bool; var mbps: Double }
    struct Speeds: Decodable, Equatable { var up: SpeedLimit?; var down: SpeedLimit? }
    struct GoTo: Decodable, Equatable { var page: String; var id: String?; var seq: Int? }

    enum CodingKeys: String, CodingKey {
        case accounts, openAtLogin, autoUpdate, home, badges, weakStore, version, theme, notify, speed, ignore
        case proxySettings, goTo, update, computer
    }

    init() {}
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        accounts = (try? c.decode([Account].self, forKey: .accounts)) ?? []
        openAtLogin = (try? c.decode(Bool.self, forKey: .openAtLogin)) ?? false
        autoUpdate = (try? c.decode(Bool.self, forKey: .autoUpdate)) ?? true
        home = try? c.decode(String.self, forKey: .home)
        badges = try? c.decode(Badges.self, forKey: .badges)
        weakStore = (try? c.decode(Bool.self, forKey: .weakStore)) ?? false
        version = (try? c.decode(String.self, forKey: .version)) ?? ""
        theme = (try? c.decode(String.self, forKey: .theme)) ?? "system"
        notify = (try? c.decode(NotifySettings.self, forKey: .notify)) ?? NotifySettings()
        speed = (try? c.decode(Speeds.self, forKey: .speed)) ?? Speeds()
        ignore = (try? c.decode([String].self, forKey: .ignore)) ?? []
        proxySettings = (try? c.decode(Bool.self, forKey: .proxySettings)) ?? false
        goTo = try? c.decode(GoTo.self, forKey: .goTo)
        update = try? c.decode(UpdateState.self, forKey: .update)
        computer = (try? c.decode(String.self, forKey: .computer)) ?? ""
    }
}

/// The updater's state as Updater.swift reports it (the same shape the Electron updater had).
struct UpdateState: Codable, Equatable {
    var state: String // idle | checking | none | downloading | ready | error
    var version: String?
    var percent: Int?
    var checkedAt: Double?
    var message: String?
}

struct Account: Decodable, Equatable, Identifiable {
    var id: String
    var label = ""
    var server = ""
    var host = ""
    var user = ""
    var displayName: String?
    var avatar: String?
    var signedIn = false
    var sessionOnly = false
    var configured = false
    var folder: String?
    var defaultFolder: String?
    var excluded: [String] = []
    var paused = false
    var status: Status?
    var statusText = ""
    var statusDetail: String?
    var activity: [Activity] = []
    var problems: [Problem] = []
    var conflicts = 0
    var storage: Storage?
    var serverVersion: String?
    var secure = true

    struct Storage: Decodable, Equatable { var used: Double; var quota: Double? }

    enum CodingKeys: String, CodingKey {
        case id, label, server, host, user, displayName, avatar, signedIn, sessionOnly, configured, folder
        case defaultFolder, excluded, paused, status, statusText, statusDetail, activity, problems, conflicts
        case storage, serverVersion, secure
    }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        label = (try? c.decode(String.self, forKey: .label)) ?? ""
        server = (try? c.decode(String.self, forKey: .server)) ?? ""
        host = (try? c.decode(String.self, forKey: .host)) ?? ""
        user = (try? c.decode(String.self, forKey: .user)) ?? ""
        displayName = try? c.decode(String.self, forKey: .displayName)
        avatar = try? c.decode(String.self, forKey: .avatar)
        signedIn = (try? c.decode(Bool.self, forKey: .signedIn)) ?? false
        sessionOnly = (try? c.decode(Bool.self, forKey: .sessionOnly)) ?? false
        configured = (try? c.decode(Bool.self, forKey: .configured)) ?? false
        folder = try? c.decode(String.self, forKey: .folder)
        defaultFolder = try? c.decode(String.self, forKey: .defaultFolder)
        excluded = (try? c.decode([String].self, forKey: .excluded)) ?? []
        paused = (try? c.decode(Bool.self, forKey: .paused)) ?? false
        status = try? c.decode(Status.self, forKey: .status)
        statusText = (try? c.decode(String.self, forKey: .statusText)) ?? ""
        statusDetail = try? c.decode(String.self, forKey: .statusDetail)
        activity = (try? c.decode([Activity].self, forKey: .activity)) ?? []
        problems = (try? c.decode([Problem].self, forKey: .problems)) ?? []
        conflicts = (try? c.decode(Int.self, forKey: .conflicts)) ?? 0
        storage = try? c.decode(Storage.self, forKey: .storage)
        serverVersion = try? c.decode(String.self, forKey: .serverVersion)
        secure = (try? c.decode(Bool.self, forKey: .secure)) ?? true
    }

    var name: String { (displayName?.isEmpty == false ? displayName : nil) ?? user }
    var phase: String? { status?.phase }
}

struct Status: Decodable, Equatable {
    var phase: String
    var done = 0
    var total = 0
    var current: String?
    var lastSync: Double?
    var error: String?
    var code: String?
}

struct Activity: Decodable, Equatable, Hashable {
    var time: Double
    var path: String
    var kind: String
    var size: Double?
    var from: String?
    var copy: String?
}

struct Problem: Decodable, Equatable, Hashable {
    var path: String
    var message: String
}

/// `overview`: the engine's numbers ({summary, free}).
struct Overview: Decodable, Equatable {
    var summary: Summary?
    var free: Double?
}

struct Summary: Decodable, Equatable {
    var files: Double = 0
    var bytes: Double = 0
    var top: [String: FolderStats] = [:]
    var sub: [String: [String: FolderStats]] = [:]
}

struct FolderStats: Decodable, Equatable {
    var dir: Bool
    var items: Double
    var bytes: Double
    var busy: Double
    var problems: Double
}

/// `folders`: the server's folders in one place.
struct ServerFolder: Decodable, Equatable, Hashable {
    var name: String
    var size: Double
}

struct Transfer: Decodable, Equatable, Hashable {
    var path: String
    var up: Bool
    var size: Double
    var done: Double
    var state: String
    var started: Double?
    var ended: Double?
    var rate: Double?
    var error: String?
    var batch: Bool?
}

struct TransferList: Decodable, Equatable {
    struct Group: Decodable, Equatable { var list: [Transfer]; var count: Int; var bytes: Double? }
    var active: [Transfer]
    var waiting: Group
    var failed: [Transfer]
    var done: Group
    var limit: Int
}

struct ConflictInfo: Decodable, Equatable, Identifiable {
    struct Side: Decodable, Equatable { var size: Double; var mtime: Double }
    var path: String
    var copy: String
    var time: Double
    var local: Side
    var server: Side?
    var id: String { path }
}

struct IgnoreCount: Decodable, Equatable { var items: Int; var dirs: Int }

/// The tray menu (`menu_model` in app.rs).
struct MenuModel: Decodable, Equatable {
    struct Recent: Decodable, Equatable {
        var arrow: String
        var name: String
        var kind: String
        var when: String
        var keptBoth: Bool
        var path: String
        var canShow: Bool
    }
    struct Item: Decodable, Equatable {
        var id: String
        var label: String
        var host: String
        var statusText: String
        var statusSub: String
        var folder: Bool
        var running: Bool
        var paused: Bool
        var recent: [Recent]
    }
    var text: String
    var tooltip: String
    var accounts: [Item]
    var update: UpdateState?
}
