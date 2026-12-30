import FileProviderUI
import SwiftUI

/// Shown by iOS inside the Files app when `CloudyFiles` answers "not authenticated": says why no files are listed (App
/// Lock is on, or nobody is signed in) and what to do. Without it Files shows its own "Authentication Required — Open
/// Cloudy", and unlocking the app changed nothing in Files: a loop. Files never opens while App Lock is on, not even
/// after Face ID: iOS keeps its own copies of listed folders and opened files and would show them after a relock.
final class WhyViewController: FPUIActionExtensionViewController {
    private let model = WhyModel()

    override func viewDidLoad() {
        super.viewDidLoad()
        let host = UIHostingController(rootView: WhyView(model: model, close: { [weak self] in self?.close() }))
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
    }

    override func prepare(forError error: Error) {
        model.reason = .current
        // Back from the Cloudy app with this page still open: say what is true now, or let Files list the files.
        NotificationCenter.default.addObserver(self, selector: #selector(returned), name: .NSExtensionHostDidBecomeActive, object: nil)
    }

    @objc private func returned() {
        model.reason = .current
        if model.reason == .notReady { extensionContext.completeRequest() }
    }

    /// `CloudyFiles` offers no actions of its own.
    override func prepare(forAction actionIdentifier: String, itemIdentifiers: [NSFileProviderItemIdentifier]) { close() }

    private func close() {
        extensionContext.cancelRequest(withError: NSError(domain: FPUIErrorDomain, code: Int(FPUIExtensionErrorCode.userCancelled.rawValue)))
    }
}

@Observable
final class WhyModel {
    var reason = Reason.locked
}

enum Reason {
    case locked, signedOut, signedOutAndLocked
    /// Signed in and not locked: iOS has not been given the location yet, or asks this very moment.
    case notReady

    /// App Group: "appLock" = AppLock.key in the app; "rootId" is there while signed in (`Session`).
    static var current: Reason {
        let defaults = UserDefaults(suiteName: "group.io.cloudy.app")
        let locked = defaults?.bool(forKey: "appLock") == true
        guard defaults?.object(forKey: "rootId") != nil else { return locked ? .signedOutAndLocked : .signedOut }
        return locked ? .locked : .notReady
    }

    var symbol: String {
        switch self {
        case .locked: "lock.fill"
        case .signedOut, .signedOutAndLocked: "person.crop.circle.badge.exclamationmark"
        case .notReady: "arrow.clockwise"
        }
    }

    var title: LocalizedStringKey {
        switch self {
        case .locked: "App Lock is on"
        case .signedOut, .signedOutAndLocked: "Sign in to Cloudy"
        case .notReady: "Cloudy isn't ready here yet"
        }
    }

    var text: LocalizedStringKey {
        switch self {
        case .locked: "Your files are not shown in the Files app while App Lock is on. To use Cloudy here, open the Cloudy app and turn off App Lock in More."
        case .signedOut: "Open the Cloudy app and sign in, then come back to Files."
        case .signedOutAndLocked: "Open the Cloudy app, sign in and turn off App Lock in More. Then come back to Files."
        case .notReady: "Open the Cloudy app once, then come back to Files."
        }
    }
}

private struct WhyView: View {
    let model: WhyModel
    let close: () -> Void
    @ScaledMetric(relativeTo: .largeTitle) private var symbol: CGFloat = 44

    var body: some View {
        NavigationStack {
            GeometryReader { geo in
                ScrollView { // large text sizes
                    VStack(spacing: 12) {
                        Image(systemName: model.reason.symbol)
                            .font(.system(size: min(symbol, 72), weight: .semibold))
                            .foregroundStyle(CloudyColor.primary)
                            .padding(.bottom, 8)
                            .accessibilityHidden(true)
                        Text(model.reason.title)
                            .font(.title2.bold()).multilineTextAlignment(.center)
                            .accessibilityAddTraits(.isHeader)
                        Text(model.reason.text)
                            .font(.subheadline).foregroundStyle(CloudyColor.textMuted).multilineTextAlignment(.center)
                    }
                    .padding(24)
                    .frame(maxWidth: .infinity)
                    .glassPanel()
                    .padding(20)
                    .frame(maxWidth: 440)
                    .frame(maxWidth: .infinity, minHeight: geo.size.height)
                }
            }
            .background { Ground() }
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", action: close) } }
        }
    }
}
