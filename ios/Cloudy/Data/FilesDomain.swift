import FileProvider
import Foundation
import os

/// Console.app / `log stream`: subsystem io.cloudy.app, category "files" (app side) or "provider" (extension).
let filesLog = Logger(subsystem: "io.cloudy.app", category: Bundle.main.bundleURL.pathExtension == "appex" ? "provider" : "files")

/// "Cloudy" under Locations in the Files app: one File Provider domain while signed in and the app lock is off
/// (`CloudyFiles` extension). Without that domain iOS still lists "Cloudy" (its own default domain) and shows
/// the page of `CloudyFilesUI`: never say that the location is gone. The app adds it after sign-in or when the lock is
/// turned off (and at every launch, a no-op when it exists), removes it on sign-out or when the lock is turned on (with
/// the copies iOS downloaded), and tells the extension about server changes it hears over live updates.
enum FilesDomain {
    static let domain = NSFileProviderDomain(identifier: NSFileProviderDomainIdentifier("cloudy"), displayName: "Cloudy")

    /// Extension state in the App Group container (`Index`); removed with the domain so another account starts clean.
    static var stateDir: URL {
        (FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup)
            ?? FileManager.default.temporaryDirectory).appendingPathComponent("FileProvider", isDirectory: true)
    }

    /// Adds and removes run one after another, so a quick sign-out + sign-in can't end with no domain.
    @MainActor private static var queue: Task<Void, Never>?

    @MainActor static func setAvailable(_ on: Bool) {
        let previous = queue
        queue = Task {
            await previous?.value
            do {
                #if DEBUG
                // Testing: `SIMCTL_CHILD_CLOUDY_FILES_RESET=1` starts the Files location from scratch.
                if on, ProcessInfo.processInfo.environment["CLOUDY_FILES_RESET"] != nil {
                    try await NSFileProviderManager.removeAllDomains()
                    try? FileManager.default.removeItem(at: stateDir)
                }
                #endif
                if on {
                    try await NSFileProviderManager.add(domain)
                } else {
                    try await NSFileProviderManager.removeAllDomains()
                    try? FileManager.default.removeItem(at: stateDir)
                }
            } catch {
                filesLog.error("Files location \(on ? "add" : "remove", privacy: .public) failed: \(error, privacy: .public)")
            }
        }
    }

    /// Something changed on the server: the extension compares the folders it has shown with the server's.
    static func changed() {
        NSFileProviderManager(for: domain)?.signalEnumerator(for: .workingSet) { error in
            if let error { filesLog.debug("signalEnumerator: \(error, privacy: .public)") }
        }
    }
}

extension APIError {
    /// The server takes no changes to this file (a read-only share): the Files extension puts the server's version back.
    var isReadOnly: Bool { said && status == 403 }
}

/// Server and network errors as File Provider errors, so the Files app shows the right state.
func providerError(_ error: Error) -> Error {
    if let e = error as? APIError {
        switch e.status {
        // Only in the server's own words: something else at this address (a Wi-Fi sign-in page, another device) is not
        // "signed out", not "you may not", and not "this file is gone", which would take it off the iPhone.
        case 401 where e.said: return NSFileProviderError(.notAuthenticated)
        case 404 where e.said: return NSFileProviderError(.noSuchItem)
        case 403 where e.said: return CocoaError(.fileWriteNoPermission)
        case 409 where e.said: return NSFileProviderError(.filenameCollision)
        case 507 where e.said: return NSFileProviderError(.insufficientQuota)
        case 413: return NSFileProviderError(.insufficientQuota) // also a proxy's: the file is too large for it
        default: return NSFileProviderError(.serverUnreachable)
        }
    }
    if error is URLError { return NSFileProviderError(.serverUnreachable) }
    if error is CancellationError { return CocoaError(.userCancelled) }
    return error
}
