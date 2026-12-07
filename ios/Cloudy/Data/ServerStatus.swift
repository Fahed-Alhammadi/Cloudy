import Foundation
import Observation

/// Whether the Cloudy server answers, for Home's Server tile, More's Server Connection row and the Server Connection
/// screen. "Connected" means the signed-in account's details (`/api/me`) came back; "Offline" that the server could
/// not be reached (`serverUnreachable`). The version comes from `GET /status`, which needs no sign-in.
@Observable
@MainActor
final class ServerStatus {
    static let shared = ServerStatus()

    enum State: Equatable {
        case unknown
        case connected
        case offline(String)
    }

    private(set) var state = State.unknown
    private(set) var checking = false
    private(set) var version: String?
    /// The last moment the server answered this app: a check, or the live-update stream opening.
    private(set) var lastContact: Date?

    private init() {}

    var isConnected: Bool { state == .connected }

    /// Asks the server now: the account's details, then its version.
    func check() async {
        guard !checking else { return }
        checking = true
        defer { checking = false }
        do {
            let me = try await API.shared.me()
            Session.shared.update(me)
            reached()
            version = (try? await API.shared.serverStatus()) ?? version
        } catch is CancellationError {
        } catch let e as URLError where e.code == .cancelled {
        } catch {
            if serverUnreachable(error) { state = .offline(errorText(error)) }
        }
    }

    /// Something else got an answer from the server (the live-update stream opened, a list loaded).
    func reached() {
        state = .connected
        lastContact = Date()
    }

    /// Signed out: nothing is known about the next server.
    func reset() {
        state = .unknown
        version = nil
        lastContact = nil
    }
}
