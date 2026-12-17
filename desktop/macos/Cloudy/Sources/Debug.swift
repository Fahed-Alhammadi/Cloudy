// Development-only hooks for testing and screenshots (README "Debug hooks"). Release builds compile none of it.
//
// At start (environment):
//   CLOUDY_PAGE=overview|folders|transfers|activity|conflicts|accounts|settings   the page to open
//   CLOUDY_TAB=general|sync|about     CLOUDY_LEGAL=license|third-party           Settings tab / About page
//   CLOUDY_THEME=light|dark          the window's look (the saved setting is not changed)
//   CLOUDY_SHOW_WINDOW=1             open the window even when started as a login item
//   CLOUDY_TEST_SERVER=<url>         prefilled server address on the sign-in
//   CLOUDY_TEST_SECRETS=file         tokens in <data>/test-secrets.json instead of the Keychain (Keychain.swift)
// While running: write lines like "page=folders", "tab=about", "theme=dark", "legal=license", "add=1", "open=<path>"
// (expands a folder on Sync folders) or "size=1100x720" into <data>/debug-command; Cloudy reads and deletes the file
// within half a second. The window's number (for `screencapture -l`) is in <data>/debug-window.
import AppKit

@MainActor
enum Debug {
    static func env(_ name: String) -> String? {
        #if DEBUG
        let v = ProcessInfo.processInfo.environment[name]
        return v?.isEmpty == false ? v : nil
        #else
        return nil
        #endif
    }

    static var wantsWindow: Bool { env("CLOUDY_SHOW_WINDOW") == "1" }

    static func apply(_ model: AppModel) {
        #if DEBUG
        var lines: [String] = []
        if let p = env("CLOUDY_PAGE") { lines.append("page=\(p)") }
        if let t = env("CLOUDY_TAB") { lines.append("tab=\(t)") }
        if let l = env("CLOUDY_LEGAL") { lines.append("legal=\(l)") }
        if let t = env("CLOUDY_THEME") { lines.append("theme=\(t)") }
        if !lines.isEmpty {
            // After the first state arrived (the page would be replaced by the core's goTo otherwise).
            Task {
                while model.state == nil { try? await Task.sleep(for: .milliseconds(100)) }
                run(lines, model)
            }
        }
        let file = Places.current().data.appendingPathComponent("debug-command")
        let timer = Timer(timeInterval: 0.5, repeats: true) { _ in
            MainActor.assumeIsolated {
                guard let text = try? String(contentsOf: file, encoding: .utf8) else { return }
                try? FileManager.default.removeItem(at: file)
                run(text.split(whereSeparator: \.isNewline).map(String.init), model)
            }
        }
        // Common modes: the hook also works while a menu is open (`menu=0` closes it).
        RunLoop.main.add(timer, forMode: .common)
        #endif
    }

    #if DEBUG
    private static func run(_ lines: [String], _ model: AppModel) {
        for line in lines {
            let parts = line.split(separator: "=", maxSplits: 1).map(String.init)
            guard parts.count == 2 else { continue }
            let (k, v) = (parts[0].trimmingCharacters(in: .whitespaces), parts[1].trimmingCharacters(in: .whitespaces))
            switch k {
            case "page": if let p = PageID(rawValue: v) { model.go(p) }
            case "tab": if let t = SettingsTab(rawValue: v) { model.go(.settings, tab: t) }
            case "legal":
                model.go(.settings, tab: .about)
                model.legal = v
                Task { await model.loadLegal(v) }
            case "theme": NSApp.appearance = v == "dark" ? NSAppearance(named: .darkAqua) : v == "light" ? NSAppearance(named: .aqua) : nil
            case "add": model.adding = v == "1"
            case "open":
                if let a = model.account {
                    var set = model.openFolders[a.id] ?? []
                    set.insert(v)
                    model.openFolders[a.id] = set
                    Task { await model.loadSub(a, v); await model.loadNumbers(a) }
                }
            case "size":
                let wh = v.split(separator: "x").compactMap { Double($0) }
                if wh.count == 2, let w = NSApp.windows.first(where: { $0.title == "Cloudy" }) {
                    w.setContentSize(NSSize(width: wh[0], height: wh[1]))
                }
            case "show": model.showWindow?()
            case "modal":
                // An open dialog (confirm, choose folder): "ok" answers its first button, "cancel" closes it, "window"
                // writes its window number to <data>/debug-modal-window.
                switch v {
                case "ok": NSApp.stopModal(withCode: .alertFirstButtonReturn)
                case "cancel": NSApp.abortModal()
                default:
                    let n = NSApp.modalWindow?.windowNumber ?? 0
                    try? String(n).write(to: Places.current().data.appendingPathComponent("debug-modal-window"), atomically: true, encoding: .utf8)
                }
            case "menu":
                if v == "1" {
                    // Opens the menu bar menu (that blocks in the menu's own loop), then writes its window number.
                    let out = Places.current().data.appendingPathComponent("debug-menu-window")
                    let probe = Timer(timeInterval: 0.8, repeats: false) { _ in
                        let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
                        let mine = list.filter { ($0[kCGWindowOwnerPID as String] as? Int32) == getpid() && ($0[kCGWindowLayer as String] as? Int ?? 0) > 0 }
                        let ids = mine.compactMap { $0[kCGWindowNumber as String] as? Int }.map(String.init).joined(separator: "\n")
                        try? ids.write(to: out, atomically: true, encoding: .utf8)
                    }
                    RunLoop.main.add(probe, forMode: .common)
                    DispatchQueue.main.async { StatusMenu.current?.openForDebug() }
                } else {
                    StatusMenu.current?.closeForDebug()
                }
            case "signin":
                // signin=<server>|<user>|<file with the password>: the sign-in form's call, without typing.
                let f = v.split(separator: "|", maxSplits: 2).map(String.init)
                guard f.count == 3, let pw = try? String(contentsOfFile: f[2], encoding: .utf8) else { break }
                Task {
                    let r = try? await model.call("login", f[0], f[1], pw.trimmingCharacters(in: .newlines), nil, nil, false) as? [String: Any]
                    await model.reload()
                    if let id = r?["id"] as? String { model.go(.overview, account: id) }
                    log("signin: \(r?["error"] as? String ?? "ok")")
                }
            case "setup":
                // setup=1: "Start syncing" with the suggested folder and every folder.
                guard let a = model.account else { break }
                Task {
                    let r = try? await model.call("setup", a.id, a.folder ?? a.defaultFolder ?? "", [String]())
                    log("setup: \(model.errorOf(r) ?? "ok")")
                }
            case "call":
                // call=<name> <JSON array of arguments>: any core call; the answer goes to <data>/debug-log.
                let f = v.split(separator: " ", maxSplits: 1).map(String.init)
                let args = f.count > 1 ? (CoreHost.decodeAny(f[1]) as? [Any?] ?? []) : []
                Task {
                    do {
                        let r = try await model.callList(f[0], args)
                        let text = r.flatMap { try? JSONSerialization.data(withJSONObject: $0, options: [.fragmentsAllowed]) }
                            .map { String(decoding: $0, as: UTF8.self) } ?? "null"
                        log("\(f[0]): \(text)")
                    } catch { log("\(f[0]): error \(error.localizedDescription)") }
                }
            default: break
            }
        }
    }

    private static func log(_ line: String) {
        let url = Places.current().data.appendingPathComponent("debug-log")
        let data = Data((line + "\n").utf8)
        if let h = try? FileHandle(forWritingTo: url) { h.seekToEndOfFile(); h.write(data); try? h.close() } else { try? data.write(to: url) }
    }
    #endif

    /// Writes the window's number for screenshots.
    static func style(_ w: NSWindow) {
        #if DEBUG
        let file = Places.current().data.appendingPathComponent("debug-window")
        DispatchQueue.main.async { try? String(w.windowNumber).write(to: file, atomically: true, encoding: .utf8) }
        #endif
    }
}
