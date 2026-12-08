import AuthenticationServices
import CryptoKit
import UIKit

/// "Sign In with a Passkey" (server 2.7+). iOS lets an app use passkeys itself only for the web addresses written into
/// its Associated Domains at build time, which a self-hosted server can't be. So the app opens the server's own
/// `/app-signin` page in the system sign-in sheet (ASWebAuthenticationSession): the person signs in there with the
/// passkey of that address, and the page hands the app a one-time code through `io.cloudy.app://signin?code=…&state=…`.
/// The code is bound to a PKCE challenge (RFC 7636, S256) made here: only this app holds the verifier, so a code caught
/// by another app is useless. `POST /api/auth/code` swaps it for a device token, the same answer as a password sign-in.
@MainActor
final class PasskeySignIn: NSObject, ASWebAuthenticationPresentationContextProviding {
    /// The app's own address the page sends the answer to (the server allows only the Cloudy apps' schemes).
    static let scheme = "io.cloudy.app"

    enum Failure: LocalizedError {
        /// The page said passkeys can't work at this address (an IP address, no HTTPS, an old browser engine).
        case unsupported
        /// The answer didn't belong to this sign-in (another state) or carried nothing usable.
        case invalidAnswer

        var errorDescription: String? {
            switch self {
            case .unsupported: String(localized: "Passkeys can't be used with this server address. Sign in with your password.")
            case .invalidAnswer: String(localized: "This sign-in has expired. Try again.")
            }
        }
    }

    private var session: ASWebAuthenticationSession?

    /// Runs the whole sign-in against `server` (already normalized, `https://…`). Returns nil when the person cancelled
    /// (the sheet's Cancel or the page's): nothing to say then.
    func run(server: String) async throws -> TokenResponse? {
        let verifier = Self.randomText(bytes: 32)
        let challenge = Data(SHA256.hash(data: Data(verifier.utf8))).base64URL
        let state = Self.randomText(bytes: 16)

        var parts = URLComponents(url: try API.shared.url("/app-signin", server: server), resolvingAgainstBaseURL: false)
        parts?.queryItems = [
            URLQueryItem(name: "challenge", value: challenge),
            URLQueryItem(name: "state", value: state),
            URLQueryItem(name: "redirect", value: Self.scheme),
            URLQueryItem(name: "device", value: API.deviceName),
        ]
        guard let url = parts?.url else { throw APIError(status: 0, message: String(localized: "Invalid server address")) }

        guard let answer = try await open(url) else { return nil }
        let items = URLComponents(url: answer, resolvingAgainstBaseURL: false)?.queryItems ?? []
        func value(_ name: String) -> String? { items.first { $0.name == name }?.value }
        // An answer for another sign-in (an old sheet, or a link someone else made) is never used.
        guard value("state") == state else { throw Failure.invalidAnswer }
        switch value("error") {
        case "cancelled"?: return nil
        case "unsupported"?: throw Failure.unsupported
        case nil: break
        default: throw Failure.invalidAnswer
        }
        guard let code = value("code"), !code.isEmpty else { throw Failure.invalidAnswer }
        return try await API.shared.signInWithCode(server: server, code: code, verifier: verifier)
    }

    /// Shows the sign-in sheet on `url`; the answer is the address the page sent back to the app, nil when the sheet
    /// was cancelled.
    private func open(_ url: URL) async throws -> URL? {
        try await withCheckedThrowingContinuation { (done: CheckedContinuation<URL?, Error>) in
            // Resumed once: a session that fails to start may still call its completion handler.
            var resumed = false
            let finished: (URL?, Error?) -> Void = { [weak self] answer, error in
                self?.session = nil
                guard !resumed else { return }
                resumed = true
                if let answer { done.resume(returning: answer) }
                else if let e = error as? ASWebAuthenticationSessionError, e.code == .canceledLogin { done.resume(returning: nil) }
                else { done.resume(throwing: error ?? Failure.invalidAnswer) }
            }
            let session: ASWebAuthenticationSession
            if #available(iOS 17.4, *) {
                session = ASWebAuthenticationSession(url: url, callback: .customScheme(Self.scheme), completionHandler: finished)
            } else {
                session = ASWebAuthenticationSession(url: url, callbackURLScheme: Self.scheme, completionHandler: finished)
            }
            session.presentationContextProvider = self
            // No cookies are needed (the page makes no browser session), and an ephemeral sheet opens without iOS's
            // "Cloudy wants to use … to sign in" question. Passkeys are offered there all the same: they aren't cookies.
            session.prefersEphemeralWebBrowserSession = true
            self.session = session
            if !session.start(), !resumed {
                resumed = true
                self.session = nil
                done.resume(throwing: APIError(status: 0, message: String(localized: "Couldn't open the sign-in page. Try again.")))
            }
        }
    }

    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
            return windows.first { $0.isKeyWindow } ?? windows.first ?? ASPresentationAnchor()
        }
    }

    /// `bytes` random bytes as base64url without padding (32 bytes → 43 characters, an RFC 7636 verifier).
    private static func randomText(bytes: Int) -> String {
        var data = Data(count: bytes)
        let ok = data.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, bytes, $0.baseAddress!) }
        precondition(ok == errSecSuccess, "no random bytes")
        return data.base64URL
    }
}

private extension Data {
    var base64URL: String {
        base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
