// The Rust core behind one small Swift surface. Every core call blocks until it answers (sign-in, a folder dialog
// the core asks for through the platform, …), so calls run on their own queue and never on the main thread: the main
// thread must stay free for the dialogs the core asks the platform to show.
import Foundation

struct CoreFailure: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

final class CoreHost: @unchecked Sendable {
    private let core: CloudyCore
    private let queue = DispatchQueue(label: "io.cloudy.desktop.core", qos: .userInitiated, attributes: .concurrent)

    init(config: CoreConfig, platform: PlatformCallback) throws {
        core = try CloudyCore(config: config, platform: platform)
    }

    /// One call by name (app.rs `App::call`); `args` are its positional arguments, JSON-encodable values.
    /// `json`: the arguments, already a JSON array (encode them with `encode` where they are made).
    func call(_ name: String, json: String) async throws -> Any? {
        return try await withCheckedThrowingContinuation { (cont: CheckedContinuation<SendableAny, Error>) in
            queue.async { [core] in
                do {
                    let answer = try core.call(name: name, argsJson: json)
                    cont.resume(returning: SendableAny(value: Self.decodeAny(answer)))
                } catch let CoreError.Failed(message) {
                    cont.resume(throwing: CoreFailure(message: message))
                } catch {
                    cont.resume(throwing: CoreFailure(message: error.localizedDescription))
                }
            }
        }.value
    }

    /// A call whose answer is decoded into `T` (nil for JSON null).
    func call<T: Decodable & Sendable>(_ name: String, json: String, as type: T.Type) async throws -> T? {
        let answer: String = try await withCheckedThrowingContinuation { cont in
            queue.async { [core] in
                do { cont.resume(returning: try core.call(name: name, argsJson: json)) } catch let CoreError.Failed(message) {
                    cont.resume(throwing: CoreFailure(message: message))
                } catch { cont.resume(throwing: CoreFailure(message: error.localizedDescription)) }
            }
        }
        if answer == "null" { return nil }
        return try JSONDecoder().decode(T.self, from: Data(answer.utf8))
    }

    /// Fire and forget (menu items, buttons whose result shows up in the next push).
    func send(_ name: String, _ args: [Any?] = []) {
        let json = Self.encode(args)
        queue.async { [core] in
            do { _ = try core.call(name: name, argsJson: json) } catch { NSLog("Cloudy: \(name): \(error)") }
        }
    }

    /// Answers on the calling queue (blocks): only for the shell's own threads, never the main thread.
    func callBlocking(_ name: String, _ args: [Any?] = []) -> String? {
        try? core.call(name: name, argsJson: Self.encode(args))
    }

    func subscribe(_ listener: CoreListener) {
        queue.async { [core] in try? core.subscribe(listener: listener) }
    }

    /// Stops every engine (bounded by the core: a few seconds at most). Blocks.
    func shutdown() {
        core.shutdown()
    }

    static func encode(_ args: [Any?]) -> String {
        let list: [Any] = args.map { $0 ?? NSNull() }
        guard let data = try? JSONSerialization.data(withJSONObject: list, options: [.fragmentsAllowed]) else { return "[]" }
        return String(decoding: data, as: UTF8.self)
    }

    static func decodeAny(_ json: String) -> Any? {
        guard let v = try? JSONSerialization.jsonObject(with: Data(json.utf8), options: [.fragmentsAllowed]) else { return nil }
        return v is NSNull ? nil : v
    }
}

/// Carries a JSON value (plain Foundation types, never shared mutably) across the continuation.
struct SendableAny: @unchecked Sendable { let value: Any? }

/// The core's pushes, handed to the main actor.
final class CoreEvents: CoreListener, @unchecked Sendable {
    private let handler: @Sendable (String, String) -> Void
    init(_ handler: @escaping @Sendable (String, String) -> Void) { self.handler = handler }
    func onEvent(kind: String, json: String) { handler(kind, json) }
}
