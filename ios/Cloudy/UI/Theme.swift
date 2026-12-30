import SwiftUI
import UIKit

/// The design tokens (`CloudyTokens.swift`) mapped onto iOS roles. The glass itself (the ground, panels, rows, tiles,
/// buttons) is in `Glass.swift`. System controls (tab bar, navigation bar, sheets, menus, alerts) keep their own looks:
/// from iOS 26 on that is Apple's glass, before it the system's material.
enum Theme {
    /// Behind what opens over content (sheets), and the cards in it.
    static let sheet = CloudyColor.sheet
    static let cell = CloudyColor.sheetCell
    /// A picture that is still loading, small round buttons, progress tracks.
    static let fill = Color(light: 0x123C8C, dark: 0xA0BEFF, alpha: (0.08, 0.12))
    static let separator = CloudyColor.line
    /// Clear like a panel, solid with Reduce Transparency.
    static var searchField: UIColor { UIColor(UIAccessibility.isReduceTransparencyEnabled ? CloudyColor.panelSolid : CloudyColor.panel) }
    /// Text on warningSoft (offline banner): deeper amber than warningText in light mode, 6.4:1 instead of 4.5:1.
    static let warningOnSoft = Color(light: 0x92400E, dark: 0xFBBF24)
    static let text = CloudyColor.text
    static let textMuted = CloudyColor.textMuted
    static let textSubtle = CloudyColor.textSubtle

    /// UIKit parts SwiftUI has no modifier for: the navigation bar's title colours (every screen, sheets included).
    static func applyUIKitLooks() {
        let text = UIColor(CloudyColor.text)
        UINavigationBar.appearance().largeTitleTextAttributes = [.foregroundColor: text]
        UINavigationBar.appearance().titleTextAttributes = [.foregroundColor: text]
        // The search field is a panel like the others (iOS's grey was dull on the coloured ground).
        UISearchTextField.appearance().backgroundColor = searchField
        // Shared's With me / By me (board 06) reads at body size.
        let segment = UISegmentedControl.appearance()
        segment.setTitleTextAttributes([.font: UIFont.preferredFont(forTextStyle: .body)], for: .normal)
        let body = UIFontDescriptor.preferredFontDescriptor(withTextStyle: .body).withSymbolicTraits(.traitBold)
        segment.setTitleTextAttributes([.font: UIFont(descriptor: body ?? UIFontDescriptor(), size: 0)], for: .selected)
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

        override func viewWillAppear(_ animated: Bool) {
            super.viewWillAppear(animated)
            clearSearchField()
        }

        /// The search field is a panel like the others. (`UISearchTextField.appearance()` alone is not enough: a tab
        /// opened later got iOS's grey back.)
        private func clearSearchField() {
            navigationController?.topViewController?.navigationItem.searchController?.searchBar.searchTextField.backgroundColor = Theme.searchField
        }

        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            clearSearchField()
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
            clearSearchField()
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
