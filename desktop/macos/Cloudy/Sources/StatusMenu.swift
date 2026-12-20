// The menu bar item: the cloud (a template image the menu bar tints) and the core's tray menu model (`menu` pushes,
// at most once a second and only when something it shows changed). The first account as the board draws it; the
// others in submenus, each with its own status.
import AppKit

@MainActor
final class StatusMenu: NSObject {
    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    private let model: AppModel
    private let updater: Updater
    private var last: MenuModel?

    #if DEBUG
    /// For the development hook `menu=1|0` (screenshots of the menu).
    nonisolated(unsafe) static weak var current: StatusMenu?
    func openForDebug() { item.button?.performClick(nil) }
    func closeForDebug() { item.menu?.cancelTracking() }
    #endif

    init(model: AppModel, updater: Updater) {
        self.model = model
        self.updater = updater
        super.init()
        #if DEBUG
        StatusMenu.current = self
        #endif
        if let image = NSImage(named: "trayMacTemplate") {
            image.isTemplate = true
            image.size = NSSize(width: 18, height: 18)
            item.button?.image = image
        }
        item.button?.setAccessibilityLabel("Cloudy")
        item.button?.toolTip = "Cloudy"
        build(nil)
    }

    func show(_ m: MenuModel) {
        last = m
        build(m)
    }

    /// Long names are cut in the middle (the end shows the extension), so the time stays on the same line.
    static func short(_ name: String, max: Int = 36) -> String {
        guard name.count > max else { return name }
        let keep = (max - 1) / 2
        return "\(name.prefix(keep))…\(name.suffix(max - 1 - keep))"
    }

    /// The updater changed (Sparkle reports to the shell, not through the core's menu).
    func refresh() { build(last) }

    private func build(_ m: MenuModel?) {
        item.button?.toolTip = m?.tooltip ?? "Cloudy"
        let menu = NSMenu()
        menu.autoenablesItems = false
        if let m, let first = m.accounts.first {
            add(accountItems(first), to: menu)
            if m.accounts.count > 1 {
                menu.addItem(.separator())
                for a in m.accounts.dropFirst() {
                    let sub = NSMenuItem(title: "\(a.label) · \(a.host)", action: nil, keyEquivalent: "")
                    Self.setSubtitle(sub, a.statusText)
                    let inner = NSMenu()
                    inner.autoenablesItems = false
                    add(accountItems(a), to: inner)
                    sub.submenu = inner
                    menu.addItem(sub)
                }
            }
        } else {
            menu.addItem(disabled(m == nil ? "Starting…" : "Not signed in"))
            menu.addItem(.separator())
            menu.addItem(action("Open Cloudy…") { [weak self] in self?.model.go(.overview); self?.model.showWindow?() })
        }
        menu.addItem(.separator())
        let settings = action("Settings…") { [weak self] in
            guard let self else { return }
            self.model.go(.settings, account: m?.accounts.first?.id, tab: .general)
            self.model.showWindow?()
        }
        settings.keyEquivalent = ","
        menu.addItem(settings)
        if updater.state?.state == "ready", let v = updater.state?.version {
            menu.addItem(action("Restart to update to \(v)") { [weak self] in self?.model.send("installUpdate") })
        }
        let quit = action("Quit Cloudy") { NSApp.terminate(nil) }
        quit.keyEquivalent = "q"
        menu.addItem(quit)
        item.menu = menu
    }

    private func add(_ items: [NSMenuItem], to menu: NSMenu) { items.forEach(menu.addItem) }

    /// One account: its status, what happened lately, its folder and web page, sync now, pause or resume.
    private func accountItems(_ a: MenuModel.Item) -> [NSMenuItem] {
        var out: [NSMenuItem] = []
        let status = disabled(a.statusText)
        if !a.statusSub.isEmpty { Self.setSubtitle(status, a.statusSub) }
        out.append(status)
        out.append(.separator())
        if !a.recent.isEmpty {
            out.append(disabled("Recent"))
            for x in a.recent {
                let title = "\(x.arrow)  \(Self.short(x.name))\(x.keptBoth ? " · kept both" : "")"
                let it = action(title) { [weak self] in if let m = self?.model { showOrOpen(m, "showItem", a.id, x.path) } }
                it.isEnabled = x.canShow
                it.attributedTitle = Self.withTime(title, x.when)
                out.append(it)
            }
            out.append(action("Show all activity…") { [weak self] in
                self?.model.go(.activity, account: a.id)
                self?.model.showWindow?()
            })
            out.append(.separator())
        }
        let folder = action("Open Cloudy folder") { [weak self] in self?.model.send("openFolder", a.id) }
        folder.isEnabled = a.folder
        out.append(folder)
        out.append(action("Open on the web") { [weak self] in self?.model.send("openWeb", a.id) })
        let sync = action("Sync now") { [weak self] in self?.model.send("syncNow", a.id) }
        sync.isEnabled = a.running && !a.paused
        out.append(sync)
        if a.paused {
            out.append(action("Resume syncing") { [weak self] in self?.model.send("resume", a.id) })
        } else {
            let pause = action("Pause syncing") { [weak self] in self?.model.send("pause", a.id) }
            pause.isEnabled = a.running
            out.append(pause)
        }
        return out
    }

    /// "↑  report.pdf" with the time at the right edge, in the secondary colour.
    private static func withTime(_ title: String, _ time: String) -> NSAttributedString {
        let s = NSMutableAttributedString(string: title, attributes: [.font: NSFont.menuFont(ofSize: 0)])
        let tab = NSTextTab(textAlignment: .right, location: 300)
        let para = NSMutableParagraphStyle()
        para.tabStops = [tab]
        s.append(NSAttributedString(string: "\t\(time)", attributes: [
            .font: NSFont.menuFont(ofSize: 0), .foregroundColor: NSColor.secondaryLabelColor,
        ]))
        s.addAttribute(.paragraphStyle, value: para, range: NSRange(location: 0, length: s.length))
        return s
    }

    /// The grey second line under an item (macOS 14.4+; before that a second line in the title).
    private static func setSubtitle(_ item: NSMenuItem, _ text: String) {
        if #available(macOS 14.4, *) {
            item.subtitle = text
        } else {
            let s = NSMutableAttributedString(string: item.title, attributes: [.font: NSFont.menuFont(ofSize: 0)])
            s.append(NSAttributedString(string: "\n" + text, attributes: [
                .font: NSFont.menuFont(ofSize: NSFont.smallSystemFontSize), .foregroundColor: NSColor.secondaryLabelColor,
            ]))
            item.attributedTitle = s
        }
    }

    private func disabled(_ title: String) -> NSMenuItem {
        let it = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        it.isEnabled = false
        return it
    }

    private func action(_ title: String, _ run: @escaping @MainActor () -> Void) -> NSMenuItem {
        let it = ClosureItem(title: title, run: run)
        it.isEnabled = true
        return it
    }
}

/// A menu item that runs a closure.
@MainActor
final class ClosureItem: NSMenuItem {
    private let run: @MainActor () -> Void
    init(title: String, run: @escaping @MainActor () -> Void) {
        self.run = run
        super.init(title: title, action: #selector(fire), keyEquivalent: "")
        target = self
    }
    @available(*, unavailable) required init(coder: NSCoder) { fatalError() }
    @objc private func fire() { run() }
}
