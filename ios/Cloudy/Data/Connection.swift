import Foundation
import Network

/// The connection as iOS describes it (`NWPathMonitor`): used to keep work that nobody is waiting for (refreshing
/// offline copies) off mobile data. Asking needs no permission.
final class Connection: @unchecked Sendable {
    static let shared = Connection()

    private let monitor = NWPathMonitor()
    private let lock = NSLock()
    private var path: NWPath?
    private var waiting: [CheckedContinuation<NWPath?, Never>] = []

    private init() {
        monitor.pathUpdateHandler = { [weak self] path in
            guard let self else { return }
            let waiting: [CheckedContinuation<NWPath?, Never>] = self.lock.withLock {
                self.path = path
                defer { self.waiting = [] }
                return self.waiting
            }
            for w in waiting { w.resume(returning: path) }
        }
        monitor.start(queue: DispatchQueue(label: "io.cloudy.app.connection", qos: .utility))
    }

    /// The current path. Right after the app started the monitor has not reported yet: this waits for its first
    /// report, a second at most (nil then).
    func current() async -> NWPath? {
        if let path = lock.withLock({ path }) { return path }
        let timeout = Task {
            try? await Task.sleep(for: .seconds(1))
            if Task.isCancelled { return }
            let waiting: [CheckedContinuation<NWPath?, Never>] = lock.withLock {
                defer { self.waiting = [] }
                return self.waiting
            }
            for w in waiting { w.resume(returning: nil) }
        }
        defer { timeout.cancel() }
        return await withCheckedContinuation { c in
            let known: NWPath? = lock.withLock {
                if let path { return path }
                waiting.append(c)
                return nil
            }
            if let known { c.resume(returning: known) }
        }
    }

    /// Mobile data or a personal hotspot ("expensive"), or Low Data Mode ("constrained"): nothing large should move
    /// by itself. An unknown connection counts as not metered: the request itself then decides.
    func isMetered() async -> Bool {
        #if DEBUG
        if ProcessInfo.processInfo.environment["CLOUDY_METERED"] != nil { return true } // simulator testing
        #endif
        guard let path = await current() else { return false }
        return path.isExpensive || path.isConstrained
    }
}
