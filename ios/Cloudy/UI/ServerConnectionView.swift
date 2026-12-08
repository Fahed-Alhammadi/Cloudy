import SwiftUI

/// More → Server Connection (board 14), also Home's Server tile: whether the server answers, its address, the account,
/// the server's version and when it last answered, and "Check Again". No disconnect here: signing out (and with it
/// using another server) stays in Account.
struct ServerConnectionView: View {
    /// The header picture grows with the text size, up to half again (HIG: Dynamic Type).
    @ScaledMetric(relativeTo: .title2) private var scale: CGFloat = 1
    private var heroScale: CGFloat { min(scale, 1.5) }
    @Environment(Session.self) private var session
    private let status = ServerStatus.shared

    var body: some View {
        List {
            Section {
                header
                    .frame(maxWidth: .infinity)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 12, trailing: 16))
            }
            Section {
                row("Server URL") { Text(verbatim: session.server).lineLimit(1).truncationMode(.middle).textSelection(.enabled) }
                row("Status") { ServerSummary.current().view }
                if let user = session.user, !user.id.isEmpty {
                    row("Account") { Text(verbatim: user.id) }
                }
                row("Server Version") { Text(verbatim: status.version ?? "—") }
                row("Last Sync") { Text(status.lastContact.map { formatDate($0) } ?? "—") }
            }
            .cloudyRows()
            Section {
                Button {
                    Task { await status.check() }
                } label: {
                    HStack(spacing: 8) {
                        if status.checking { ProgressView() } else { Image(systemName: "arrow.clockwise") }
                        Text("Check Again")
                    }
                    .font(.body.weight(.semibold))
                    .frame(maxWidth: .infinity, minHeight: 34)
                }
                .buttonStyle(.bordered)
                .buttonBorderShape(.capsule)
                .controlSize(.large)
                .tint(CloudyColor.primary)
                .disabled(status.checking)
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
            } footer: {
                Text("To use another server, sign out in Account.")
                    .frame(maxWidth: .infinity)
                    .multilineTextAlignment(.center)
                    .padding(.top, 8)
            }
        }
        .groupedBackground()
        .navigationTitle("Server Connection")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await status.check() }
        .task { await status.check() }
        .sensoryFeedback(trigger: status.state) { _, new in new == .connected ? .success : .error }
    }

    /// A name on the left, its value in the muted colour on the right (board 14).
    private func row<Value: View>(_ title: LocalizedStringKey, @ViewBuilder value: () -> Value) -> some View {
        LabeledContent {
            value().foregroundStyle(Theme.textMuted)
        } label: {
            Text(title).foregroundStyle(Theme.text)
        }
    }

    /// The server symbol on its tile with a tick (or a cross), the state in large type and one line under it.
    private var header: some View {
        let connected = status.isConnected
        let unknown = status.state == .unknown
        return VStack(spacing: 8) {
            Image(systemName: "server.rack")
                .font(.system(size: 34 * heroScale, weight: .medium))
                .foregroundStyle(.white)
                .frame(width: 72 * heroScale, height: 72 * heroScale)
                .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(CloudyColor.primaryButton))
                .overlay(alignment: .bottomTrailing) {
                    if !unknown {
                        Image(systemName: connected ? "checkmark.circle.fill" : "xmark.circle.fill")
                            .font(.system(size: 24 * heroScale))
                            .foregroundStyle(.white, connected ? CloudyColor.successFill : CloudyColor.dangerFill)
                            .background(Circle().fill(Theme.grouped).padding(-2))
                            .offset(x: 8, y: 8)
                    }
                }
                .padding(.bottom, 8)
                .accessibilityHidden(true)
            Text(connected ? "Connected" : unknown ? "Checking…" : status.state.isOffline ? "Can't reach the server" : "The server answered with an error")
                .font(.title2.bold()).foregroundStyle(Theme.text)
                .multilineTextAlignment(.center)
            Group {
                switch status.state {
                case .connected: Text("Your Cloudy server is online.")
                case .unknown: Text("Asking your Cloudy server…")
                case .offline(let why), .failed(let why): Text(why)
                }
            }
            .font(.subheadline).foregroundStyle(Theme.textMuted).multilineTextAlignment(.center)
        }
        .accessibilityElement(children: .combine)
    }
}
