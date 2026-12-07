import Foundation
import Observation
import UniformTypeIdentifiers

/// What More → Transfers lists besides the uploads (`Uploads`): the downloads the app makes when a file is opened or
/// sent to another app (`FileCache.fetch`), and the transfers that finished. Photo backup and "Available offline"
/// keep their own state (`Backup`, `Offline`); the screen reads them from there.
///
/// Finished transfers are kept in Application Support/transfers.json (the last 100, no file contents), so the list
/// survives the app being closed. Signing out clears it: the names belong to that account.
@MainActor @Observable
final class Transfers {
    static let shared = Transfers()

    /// A download on its way. `task` arrives a moment after it starts (the request is created then); progress is read
    /// from it, and cancelling it stops the download (the screen that asked for the file then shows nothing).
    struct Download: Identifiable {
        let id = UUID()
        let node: FileNode
        var task: URLSessionTask?
        var error: String?
        /// Cancel was tapped before `task` arrived: the task is cancelled the moment it does, and `FileCache.fetch`
        /// doesn't start one at all.
        var cancelled = false
        /// Bytes so far and the total (0 when the server sends no length, e.g. a folder's ZIP).
        var received: Int64 { task?.countOfBytesReceived ?? 0 }
        var expected: Int64 {
            let n = task?.countOfBytesExpectedToReceive ?? 0
            return n > 0 ? n : node.bytes
        }
        var fraction: Double? { expected > 0 ? min(1, Double(received) / Double(expected)) : nil }
    }

    /// A transfer that is over: what it was, when, and the file's id on the server when it is known (its thumbnail).
    struct Finished: Codable, Identifiable, Equatable {
        var id = UUID()
        var name: String
        var mime: String?
        var bytes: Int64
        var upload: Bool
        var at: Date
        var nodeId: Int64?
        var etag: String?

        /// The file as the rows draw it (type icon, picture thumbnail).
        var node: FileNode {
            FileNode(id: nodeId ?? 0, name: name, isDir: false, size: bytes, mime: mime ?? Transfers.mime(for: name), etag: etag)
        }
    }

    private(set) var downloads: [Download] = []
    private(set) var finished: [Finished] = []
    private static let kept = 100

    private var file: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("transfers.json")
    }

    private init() {
        if let data = try? Data(contentsOf: file), let saved = try? JSONDecoder().decode([Finished].self, from: data) {
            finished = saved
        }
    }

    // MARK: Downloads

    /// Called by `FileCache.fetch` before it downloads `node`; returns the id to report the end with.
    func downloadStarted(_ node: FileNode) -> UUID {
        let d = Download(node: node)
        downloads.append(d)
        return d.id
    }

    func downloadBegan(_ id: UUID, task: URLSessionTask) {
        guard let i = downloads.firstIndex(where: { $0.id == id }) else { return }
        downloads[i].task = task
        if downloads[i].cancelled { task.cancel() }
    }

    /// Cancel was tapped for this download (also before its request existed).
    func isCancelled(_ id: UUID) -> Bool { downloads.first { $0.id == id }?.cancelled ?? false }

    /// The download is over: done (it goes to the finished list), cancelled (it just goes), or failed (it stays, with
    /// the reason and "Try Again").
    func downloadEnded(_ id: UUID, error: Error?) {
        guard let i = downloads.firstIndex(where: { $0.id == id }) else { return }
        let d = downloads[i]
        if let error {
            let cancelled = error is CancellationError || (error as? URLError)?.code == .cancelled
            if cancelled { downloads.remove(at: i) } else { downloads[i].error = errorText(error); downloads[i].task = nil }
        } else {
            downloads.remove(at: i)
            note(Finished(name: d.node.isDir ? d.node.name + ".zip" : d.node.name, mime: d.node.isDir ? "application/zip" : d.node.mime,
                          bytes: d.received > 0 ? d.received : d.node.bytes, upload: false, at: Date(),
                          nodeId: d.node.isDir ? nil : d.node.id, etag: d.node.etag))
        }
    }

    func cancel(_ id: UUID) {
        guard let i = downloads.firstIndex(where: { $0.id == id }) else { return }
        if downloads[i].error != nil { downloads.remove(at: i); return }
        downloads[i].cancelled = true
        downloads[i].task?.cancel()
    }

    /// A failed download again: into the same cache the file opens from, so opening it afterwards is instant.
    func retry(_ id: UUID) {
        guard let i = downloads.firstIndex(where: { $0.id == id }), downloads[i].error != nil else { return }
        let node = downloads.remove(at: i).node
        Task { _ = try? await FileCache.fetch(node) }
    }

    // MARK: Finished

    func uploaded(name: String, bytes: Int64, nodeId: Int64?) {
        note(Finished(name: name, mime: Self.mime(for: name), bytes: bytes, upload: true, at: Date(), nodeId: nodeId))
    }

    private func note(_ f: Finished) {
        finished.insert(f, at: 0)
        if finished.count > Self.kept { finished.removeLast(finished.count - Self.kept) }
        save()
    }

    /// "Clear": the finished transfers (`uploads`: only uploads / only downloads; nil: all).
    func clearFinished(uploads: Bool? = nil) {
        finished = uploads.map { up in finished.filter { $0.upload != up } } ?? []
        save()
    }

    /// Sign-out: nothing of the account stays (the downloads were stopped with the session).
    func clearAll() {
        for d in downloads { d.task?.cancel() }
        downloads = []
        clearFinished()
    }

    private func save() {
        let list = finished
        let url = file
        Task.detached(priority: .utility) {
            if list.isEmpty { try? FileManager.default.removeItem(at: url); return }
            guard let data = try? JSONEncoder().encode(list) else { return }
            try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        }
    }

    /// The type a name stands for, for the icon of an upload (the server decides the real one).
    nonisolated static func mime(for name: String) -> String? {
        let ext = (name as NSString).pathExtension
        guard !ext.isEmpty else { return nil }
        return UTType(filenameExtension: ext)?.preferredMIMEType
    }
}
