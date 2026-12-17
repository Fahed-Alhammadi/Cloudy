// The window: a sidebar with the pages and the account's status, and the page itself. Until an account syncs, the
// sign-in steps fill the whole window.
import SwiftUI

struct RootView: View {
    @Bindable var model: AppModel

    var body: some View {
        Group {
            if let error = model.startError {
                ContentUnavailableView("Cloudy could not start", systemImage: "exclamationmark.triangle", description: Text(error))
            } else if model.state == nil {
                ProgressView().controlSize(.large).frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if model.firstRun {
                FirstRunView(model: model)
            } else {
                HStack(spacing: 0) {
                    Sidebar(model: model)
                        .frame(width: 236)
                        .background(SidebarMaterial().ignoresSafeArea())
                    Divider().ignoresSafeArea()
                    detail.frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
        }
        .frame(minWidth: 760, minHeight: 560)
        .background(Theme.background)
        .tint(Theme.primaryButton)
    }

    @ViewBuilder private var detail: some View {
        switch model.screen {
        case .signIn(let id):
            SignInFlow(model: model, forId: id).id("signin-\(id ?? "new")")
        case .setup(let id):
            if let a = model.state?.accounts.first(where: { $0.id == id }) { SetupView(model: model, account: a).id("setup-\(id)") }
        case .page(let p, let id):
            if let a = model.state?.accounts.first(where: { $0.id == id }) {
                switch p {
                case .overview: OverviewPage(model: model, account: a)
                case .folders: FoldersPage(model: model, account: a)
                case .transfers: TransfersPage(model: model, account: a)
                case .activity: ActivityPage(model: model, account: a)
                case .conflicts: ConflictsPage(model: model, account: a)
                case .accounts: AccountsPage(model: model)
                case .settings: SettingsPage(model: model)
                }
            }
        }
    }
}

/// The first sign-in: the brand on the left, the steps on the right.
struct FirstRunView: View {
    @Bindable var model: AppModel
    var body: some View {
        HStack(spacing: 0) {
            ZStack {
                Theme.brandInk
                CloudMotif()
                VStack(alignment: .leading, spacing: 16) {
                    Image("AppTile").resizable().frame(width: 64, height: 64)
                    Text("Cloudy").font(.system(size: 34, weight: .bold)).foregroundStyle(.white)
                    Text("Your files on your own server, kept in sync with this Mac.")
                        .font(.title3).foregroundStyle(Color(hex: 0xCBD5E1)).fixedSize(horizontal: false, vertical: true)
                }
                .padding(40)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
            }
            .frame(width: 380)
            Group {
                switch model.screen {
                case .setup(let id):
                    if let a = model.state?.accounts.first(where: { $0.id == id }) { SetupView(model: model, account: a) }
                case .signIn(let id):
                    SignInFlow(model: model, forId: id)
                default:
                    EmptyView()
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.background)
        }
        .ignoresSafeArea()
    }
}

/// A few faint clouds behind the brand panels.
struct CloudMotif: View {
    var body: some View {
        GeometryReader { g in
            ZStack {
                ForEach(0..<3, id: \.self) { i in
                    Image("CloudSymbol").renderingMode(.template).resizable().aspectRatio(contentMode: .fit)
                        .foregroundStyle(.white.opacity(0.05))
                        .frame(width: [120, 72, 96][i])
                        .position(x: g.size.width * [0.86, 0.12, 0.74][i], y: g.size.height * [0.22, 0.3, 0.7][i])
                }
            }
        }
        .clipped()
        .accessibilityHidden(true)
    }
}

struct Sidebar: View {
    @Bindable var model: AppModel

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Image("AppTile").resizable().frame(width: 28, height: 28)
                Text("Cloudy").font(.title3.weight(.semibold))
                Spacer()
            }
            .padding(.horizontal, 20).padding(.top, 6).padding(.bottom, 14)

            if let accounts = model.state?.accounts, accounts.count > 1 {
                Picker("Account", selection: Binding(get: { model.account?.id ?? "" }, set: { model.go(model.page, account: $0) })) {
                    ForEach(accounts) { a in Text("\(a.label) · \(a.host)").tag(a.id) }
                }
                .labelsHidden()
                .padding(.horizontal, 12).padding(.bottom, 8)
            }

            VStack(spacing: 2) {
                row(.overview, "Overview", "house")
                Button { if let a = model.account { model.send("openWeb", a.id) } } label: {
                    HStack(spacing: 10) {
                        Image(systemName: "globe").frame(width: 20).foregroundStyle(Theme.muted)
                        Text("My files")
                        Spacer()
                        Image(systemName: "arrow.up.right").imageScale(.small).foregroundStyle(Theme.muted)
                    }
                    .padding(.horizontal, 10).frame(height: 32).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help("Opens your files on the web")
                row(.folders, "Sync folders", "folder")
                row(.transfers, "Transfers", "arrow.up.arrow.down")
                row(.activity, "Activity", "clock.arrow.circlepath")
                row(.conflicts, "Conflicts", "exclamationmark.triangle", badge: model.account?.conflicts ?? 0)
                row(.accounts, "Accounts", "person.2")
                row(.settings, "Settings", "gearshape")
                Spacer()
            }
            .padding(.horizontal, 10)

            if let a = model.account { SidebarStatus(model: model, account: a) }
        }
    }

    private func row(_ p: PageID, _ title: String, _ symbol: String, badge: Int = 0) -> some View {
        let on = model.page == p && !model.adding
        return Button { model.go(p) } label: {
            HStack(spacing: 10) {
                Image(systemName: symbol).frame(width: 20).foregroundStyle(on ? Theme.primary : Theme.muted)
                Text(title).fontWeight(on ? .semibold : .regular)
                Spacer()
                if badge > 0 {
                    Text("\(badge)").font(.caption.weight(.semibold)).padding(.horizontal, 6).padding(.vertical, 1)
                        .foregroundStyle(.white).background(Theme.warning, in: Capsule())
                        .accessibilityLabel("\(badge) to review")
                }
            }
            .padding(.horizontal, 10).frame(height: 32)
            .background(on ? Theme.selected : .clear, in: RoundedRectangle(cornerRadius: 8))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

struct SidebarStatus: View {
    let model: AppModel
    let account: Account
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Divider()
            HStack(spacing: 8) {
                SyncIcon(name: account.tone.icon)
                VStack(alignment: .leading, spacing: 1) {
                    Text(account.statusText).font(.callout.weight(.medium)).lineLimit(1)
                    if let last = account.status?.lastSync { Text("Last synced \(Fmt.when(last))").font(.caption).foregroundStyle(Theme.muted).lineLimit(1) }
                }
            }
            if let s = account.storage {
                VStack(alignment: .leading, spacing: 4) {
                    if let q = s.quota, q > 0 {
                        Bar(value: s.used / q)
                        Text("\(Fmt.size(s.used)) of \(Fmt.size(q)) used").font(.caption).foregroundStyle(Theme.muted)
                    } else {
                        Text("\(Fmt.size(s.used)) used").font(.caption).foregroundStyle(Theme.muted)
                    }
                }
            }
        }
        .padding(.horizontal, 16).padding(.bottom, 14)
    }
}

/// The sidebar's native material (follows the window's light or dark look).
struct SidebarMaterial: NSViewRepresentable {
    func makeNSView(context: Context) -> NSVisualEffectView {
        let v = NSVisualEffectView()
        v.material = .sidebar
        v.blendingMode = .behindWindow
        v.state = .followsWindowActiveState
        return v
    }
    func updateNSView(_ nsView: NSVisualEffectView, context: Context) {}
}
