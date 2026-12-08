import SwiftUI
import UIKit

/// The design tokens (`CloudyTokens.swift`, generated from Cloudy-redesign/tokens/tokens.json) mapped onto iOS roles,
/// as in the iPhone boards' `ios.css`: plain and grouped backgrounds, cells, fills, separators. System controls (tab
/// bar, navigation bar glass, sheets, alerts) keep their own looks; these colours are for Cloudy's own screens.
enum Theme {
    /// Behind plain lists (Files, Home, Shared, Photos): white in light mode, the page navy in dark mode.
    static let plain = dynamic(light: 0xFFFFFF, dark: 0x0B1120)
    /// Behind grouped lists (More, Account, Server Connection…).
    static let grouped = dynamic(light: 0xF1F5F9, dark: 0x0B1120)
    /// A grouped list's cells and Cloudy's own cards.
    static let cell = dynamic(light: 0xFFFFFF, dark: 0x151D2E)
    /// Tiles on a plain screen (Home's shortcuts).
    static let tile = dynamic(light: 0xF1F5F9, dark: 0x151D2E)
    /// Search fields, the segmented control's track, progress tracks.
    static let fill = Color(UIColor { $0.userInterfaceStyle == .dark ? hex(0x7C8BA1, alpha: 0.22) : hex(0x64748B, alpha: 0.13) })
    static let separator = dynamic(light: 0xE2E8F0, dark: 0x293449)
    /// Text on warningSoft (offline banner): deeper amber than warningText in light mode, 6.4:1 instead of 4.5:1.
    static let warningOnSoft = dynamic(light: 0x92400E, dark: 0xFBBF24)
    static let text = CloudyColor.text
    static let textMuted = CloudyColor.textMuted
    static let textSubtle = CloudyColor.textSubtle

    /// Settings-style tiles in More (a white symbol on a fixed colour, the same in light and dark mode).
    enum TileColor {
        static let blue = Color(uiColor: hex(0x2563EB))
        static let green = Color(uiColor: hex(0x16A34A))
        static let teal = Color(uiColor: hex(0x0D9488))
        static let gray = Color(uiColor: hex(0x64748B))
        static let indigo = Color(uiColor: hex(0x4F46E5))
        static let slate = Color(uiColor: hex(0x475569))
        static let purple = Color(uiColor: hex(0x9333EA))
        static let sky = Color(uiColor: hex(0x0284C7))
        static let orange = Color(uiColor: hex(0xEA580C))
    }

    static func hex(_ rgb: UInt32, alpha: CGFloat = 1) -> UIColor {
        UIColor(red: CGFloat((rgb >> 16) & 0xFF) / 255, green: CGFloat((rgb >> 8) & 0xFF) / 255,
                blue: CGFloat(rgb & 0xFF) / 255, alpha: alpha)
    }

    static func dynamicUI(light: UInt32, dark: UInt32) -> UIColor {
        UIColor { $0.userInterfaceStyle == .dark ? hex(dark) : hex(light) }
    }

    private static func dynamic(light: UInt32, dark: UInt32) -> Color { Color(uiColor: dynamicUI(light: light, dark: dark)) }

    /// UIKit parts SwiftUI has no modifier for: the navigation bar's title colours (every screen, sheets included).
    static func applyUIKitLooks() {
        let text = dynamicUI(light: 0x0F172A, dark: 0xF8FAFC)
        UINavigationBar.appearance().largeTitleTextAttributes = [.foregroundColor: text]
        UINavigationBar.appearance().titleTextAttributes = [.foregroundColor: text]
        // Shared's With me / By me (board 06) reads at body size.
        let segment = UISegmentedControl.appearance()
        segment.setTitleTextAttributes([.font: UIFont.preferredFont(forTextStyle: .body)], for: .normal)
        let body = UIFontDescriptor.preferredFontDescriptor(withTextStyle: .body).withSymbolicTraits(.traitBold)
        segment.setTitleTextAttributes([.font: UIFont(descriptor: body ?? UIFontDescriptor(), size: 0)], for: .selected)
    }
}

extension View {
    /// A grouped list on the token background; its rows get the token cell colour and separators with `.cloudyRows()`.
    func groupedBackground() -> some View {
        scrollContentBackground(.hidden).background(Theme.grouped.ignoresSafeArea())
    }

    /// A plain list on the token background (Files, Home, Shared).
    func plainBackground() -> some View {
        scrollContentBackground(.hidden).background(Theme.plain.ignoresSafeArea())
    }

    /// Rows of a grouped list: the token cell colour and separator. Works on a row, a `ForEach` or a `Section`.
    func cloudyRows() -> some View {
        listRowBackground(Theme.cell).listRowSeparatorTint(Theme.separator)
    }

    /// Rows of a plain list.
    func cloudyPlainRows() -> some View {
        listRowBackground(Theme.plain).listRowSeparatorTint(Theme.separator)
    }
}

// MARK: - Appearance

/// More → Appearance: System, Light or Dark, kept on this iPhone. Applied to every window of the app (sheets, Quick
/// Look and the share sheet are shown inside them; the lock window gets it when it is made).
enum Appearance: String, CaseIterable, Identifiable {
    case system, light, dark

    static let key = "appearance"

    var id: String { rawValue }

    var title: LocalizedStringKey {
        switch self {
        case .system: "System"
        case .light: "Light"
        case .dark: "Dark"
        }
    }

    var style: UIUserInterfaceStyle {
        switch self {
        case .system: .unspecified
        case .light: .light
        case .dark: .dark
        }
    }

    static var current: Appearance {
        #if DEBUG
        // Screenshots: `CLOUDY_APPEARANCE=light|dark` starts with that look without changing the stored choice.
        if let forced = ProcessInfo.processInfo.environment["CLOUDY_APPEARANCE"].flatMap(Appearance.init) { return forced }
        #endif
        return UserDefaults.standard.string(forKey: key).flatMap(Appearance.init) ?? .system
    }

    /// Sets the chosen look on every window of the app.
    @MainActor static func apply(_ look: Appearance = current) {
        for scene in UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }) {
            for window in scene.windows {
                window.overrideUserInterfaceStyle = look.style
                // Setting the style dropped the app's accent colour (the brand blue) for iOS's own blue on iOS 26+.
                window.tintColor = UIColor(named: "AccentColor")
            }
        }
    }
}

extension View {
    /// Shows the screen's large title when it first appears. With the search field always shown (Home, Files), iOS 26+
    /// opens the tab the app starts on, and a tab's first visit, with the title already folded into the bar, as if the
    /// list had been scrolled; asking the bar to size itself once brings the large title back.
    /// `following`: a screen that swaps its scroll view (Files: list ↔ grid) passes what decides which one shows; the
    /// navigation bar is pointed at the new one each time. Otherwise it kept following the scroll view that was gone:
    /// the large title stayed over the files while they scrolled under it.
    func largeTitleAtStart<Token: Equatable>(following token: Token) -> some View {
        background(LargeTitleFix(token: AnyHashable(String(describing: token))).frame(width: 0, height: 0).accessibilityHidden(true))
    }

    func largeTitleAtStart() -> some View { largeTitleAtStart(following: 0) }
}

private struct LargeTitleFix: UIViewControllerRepresentable {
    let token: AnyHashable

    func makeUIViewController(context: Context) -> Controller { Controller(token) }
    func updateUIViewController(_ controller: Controller, context: Context) { controller.follow(token) }

    final class Controller: UIViewController {
        private var done = false
        private var token: AnyHashable

        init(_ token: AnyHashable) {
            self.token = token
            super.init(nibName: nil, bundle: nil)
        }
        required init?(coder: NSCoder) { fatalError("not used") }

        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            if !done {
                done = true
                navigationController?.navigationBar.sizeToFit()
            }
            later()
        }

        func follow(_ new: AnyHashable) {
            guard new != token else { return }
            token = new
            later()
        }

        /// SwiftUI sometimes builds a new controller when the scroll view is swapped (List ↔ ScrollView), so a new
        /// one points the bar at the scroll view too, not only `follow`.
        private func later() {
            // Once the new scroll view is on screen (the old one has gone by then).
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self] in self?.attach() }
        }

        /// Points the bar (large title, and on iOS 26+ the edge effect) at the biggest scroll view of this screen.
        private func attach() {
            guard let page = navigationController?.topViewController, let root = page.view, root.window != nil else { return }
            var best: UIScrollView?
            var queue: [UIView] = [root]
            while !queue.isEmpty {
                let v = queue.removeFirst()
                if let sv = v as? UIScrollView, !sv.isHidden, sv.bounds.width * sv.bounds.height > (best.map { $0.bounds.width * $0.bounds.height } ?? 0) {
                    best = sv
                    continue // a scroll view's own subviews are its content
                }
                queue.append(contentsOf: v.subviews)
            }
            guard let best else { return }
            page.setContentScrollView(best, for: .top)
            page.setContentScrollView(best, for: .bottom)
        }
    }
}
