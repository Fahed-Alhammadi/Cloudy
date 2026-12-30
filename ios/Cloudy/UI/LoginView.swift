import SwiftUI

struct LoginView: View {
    @Environment(Session.self) private var session
    @Environment(\.openURL) private var openURL
    @Environment(\.verticalSizeClass) private var heightClass
    @Environment(\.dynamicTypeSize) private var typeSize
    /// The last server (kept in the App Group since the share extension; signing out keeps the address).
    @State private var server = Session.shared.server
    @State private var user = ""
    @State private var password = ""
    @State private var code = ""
    @State private var needsCode = false
    @State private var busy = false
    @State private var error: String?
    /// The user declined the Local Network permission: sign-in to a local server can't work until it is turned on.
    @State private var networkDenied = false
    /// "Sign In with a Passkey" is running (the server's sign-in page is open): the rest of the form waits.
    @State private var passkeyBusy = false
    @State private var passkey = PasskeySignIn()
    /// "Forgot Password?" is asking the server what it can do.
    @State private var askingReset = false
    /// Counts sign-in attempts, so a late answer to "Forgot Password?" knows it was overtaken.
    @State private var attempts = 0
    /// Files that could not be sent before the server ended the sign-in (how many, never which).
    @State private var waiting = 0
    @FocusState private var focus: Field?

    private enum Field { case server, user, password, code }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    BrandHeader(compact: heightClass == .compact)
                }
                .cloudyRows()
                if waiting > 0 {
                    Section {
                        Label {
                            Text(waiting == 1 ? "1 file is waiting to upload. It goes on after you sign in."
                                 : "\(waiting) files are waiting to upload. They go on after you sign in.").foregroundStyle(Theme.text)
                        } icon: {
                            Image(systemName: "arrow.up.circle").foregroundStyle(Color.accentColor)
                        }
                    }
                    .cloudyRows()
                }
                // Board 01: a label in front of each field, the hint under them.
                Section {
                    field("Server") {
                        TextField("Server", text: $server, prompt: Text(verbatim: "cloud.example.com"))
                            .keyboardType(.URL).textContentType(.URL)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                            .focused($focus, equals: .server).submitLabel(.next)
                            .onSubmit { focus = .user }
                    }
                    field("Username") {
                        TextField("Username", text: $user, prompt: Text("Required"))
                            .textContentType(.username).textInputAutocapitalization(.never).autocorrectionDisabled()
                            .focused($focus, equals: .user).submitLabel(.next)
                            .onSubmit { focus = .password }
                    }
                    field("Password") {
                        PasswordField("Password", text: $password, prompt: Text("Required"), isFocused: Binding(
                            get: { focus == .password },
                            set: { if $0 { focus = .password } else if focus == .password { focus = nil } }))
                            .submitLabel(.go)
                            .onSubmit(signIn)
                    }
                    if needsCode {
                        field("Code") {
                            TextField("Two-factor code", text: $code, prompt: Text("6 digits or a recovery code"))
                                .keyboardType(.asciiCapable).textContentType(.oneTimeCode)
                                .textInputAutocapitalization(.never).autocorrectionDisabled()
                                .focused($focus, equals: .code)
                        }
                    }
                } footer: {
                    Text("The address of your server, for example cloud.example.com. Plain http:// works only on your local network. Ask your administrator if you don't know it.").foregroundStyle(Theme.textMuted)
                }
                .cloudyRows()
                .disabled(passkeyBusy)
                if let error {
                    Section {
                        Label(error, systemImage: "exclamationmark.triangle.fill").foregroundStyle(CloudyColor.dangerText)
                        if networkDenied {
                            Button("Open Settings") {
                                if let u = URL(string: UIApplication.openSettingsURLString) { openURL(u) }
                            }
                        }
                    }
                    .cloudyRows()
                }
                Section {
                    VStack(spacing: 14) {
                        Button(action: signIn) {
                            // The label keeps its place under the spinner, so the button doesn't change size while busy.
                            Text("Connect").opacity(busy ? 0 : 1)
                                .frame(maxWidth: .infinity)
                                .overlay { if busy { ProgressView().tint(.white) } }
                        }
                        .primaryButton()
                        // Busy keeps the button's color under the white spinner (a disabled button turns gray and hid it);
                        // signIn() ignores a second tap anyway.
                        .disabled(server.isEmpty || user.isEmpty || password.isEmpty || passkeyBusy)
                        .allowsHitTesting(!busy)
                        .accessibilityValue(busy ? Text("Connecting") : Text(verbatim: ""))
                        // The second way in: the server's own sign-in page with the passkey of that address.
                        // Always there, waiting for an address like Connect does (it used to appear only once one was typed).
                        Group {
                            orDivider
                            Button(action: passkeySignIn) {
                                Label("Sign In with a Passkey", systemImage: "person.badge.key")
                                    .opacity(passkeyBusy ? 0 : 1)
                                    .frame(maxWidth: .infinity)
                                    .overlay { if passkeyBusy { ProgressView() } }
                            }
                            .buttonStyle(PillButton(quiet: true))
                            .disabled(busy || !hasServer)
                            .allowsHitTesting(!passkeyBusy)
                            .accessibilityValue(passkeyBusy ? Text("Signing in") : Text(verbatim: ""))
                        }
                    }
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
                } footer: {
                    VStack(spacing: 18) {
                        Link("Don't have a server yet?", destination: installURL).font(.body)
                        HStack(spacing: 6) {
                            Button("Forgot Password?", action: forgotPassword)
                                .disabled(!hasServer || busy || askingReset)
                            if askingReset { ProgressView().controlSize(.mini) }
                            Text(verbatim: "·").foregroundStyle(Theme.textSubtle).accessibilityHidden(true)
                            Link("Privacy Policy", destination: privacyPolicyURL)
                        }
                        .font(.footnote)
                        .buttonStyle(.borderless)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.top, 14)
                    .disabled(passkeyBusy)
                }
                .cloudyRows()
            }
            .groupedBackground()
            .navigationBarTitleDisplayMode(.inline)
            .animation(.default, value: error) // the error row fades in and out instead of jolting the form
            .animation(.default, value: needsCode)
            // Looked at again and again: a file that was still being copied when the sign-in ended is noted after it.
            .task {
                while !Task.isCancelled {
                    waiting = BackgroundUploads.count + ShareLeftovers.count
                    try? await Task.sleep(for: .seconds(1))
                }
            }
            .sensoryFeedback(trigger: error) { _, new in new == nil ? nil : .error }
            #if DEBUG
            // Screenshots: CLOUDY_LOGIN_TEST=<user>:<password> fills in the form, CLOUDY_SERVER (without a token) the address.
            .task {
                error = Screenshots.loginError
                if let s = ProcessInfo.processInfo.environment["CLOUDY_SERVER"] { server = s }
                guard let v = ProcessInfo.processInfo.environment["CLOUDY_LOGIN_TEST"], let i = v.firstIndex(of: ":") else { return }
                user = String(v[..<i])
                password = String(v[v.index(after: i)...])
            }
            // CLOUDY_PASSKEY_TEST=1 (with CLOUDY_SERVER) taps "Sign In with a Passkey" once the screen is up.
            .task {
                guard ProcessInfo.processInfo.environment["CLOUDY_PASSKEY_TEST"] != nil else { return }
                try? await Task.sleep(for: .seconds(1))
                passkeySignIn()
            }
            #endif
        }
    }

    /// One row of the form: its name in front, the field after it.
    /// At the accessibility text sizes the name goes above the field, so the field keeps the whole width.
    private func field<Field: View>(_ label: LocalizedStringKey, @ViewBuilder _ field: () -> Field) -> some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 12))
        return layout {
            Text(label).foregroundStyle(Theme.text)
                .frame(minWidth: typeSize.isAccessibilitySize ? nil : 88, alignment: .leading)
                .fixedSize()
                .accessibilityHidden(true) // the field carries the same name
            field()
        }
    }

    private func normalized(_ s: String) -> String {
        var s = s.trimmingCharacters(in: .whitespacesAndNewlines)
        while s.hasSuffix("/") { s.removeLast() }
        if !s.isEmpty && !s.contains("://") { s = "https://" + s }
        return s
    }

    private func signIn() {
        guard !busy, !server.isEmpty, !user.isEmpty, !password.isEmpty else { return }
        let address = normalized(server)
        server = address
        busy = true
        attempts += 1
        error = nil
        networkDenied = false
        Task {
            guard await localNetworkAllowed(address) else {
                busy = false
                return
            }
            do {
                let r = try await retryingConnection {
                    try await API.shared.login(server: address, user: user.trimmingCharacters(in: .whitespaces),
                                               password: password, code: needsCode ? code : nil)
                }
                try session.signIn(server: address, token: r.token, user: r.user)
            } catch let e as APIError where e.twoFactor {
                if needsCode { error = e.message }
                needsCode = true
                focus = .code
            } catch {
                self.error = errorText(error)
            }
            busy = false
        }
    }

    /// The server's own "forgot password" page, when that server can send the email; else what to do instead (the page
    /// would take the name and nothing would ever arrive).
    private func forgotPassword() {
        guard !busy, !passkeyBusy, !askingReset else { return }
        let address = normalized(server)
        error = nil
        networkDenied = false
        askingReset = true
        let attempt = attempts
        Task {
            defer { askingReset = false }
            // Another address typed, or a sign-in started, while the server was thinking: its answer no longer matters.
            var stale: Bool { normalized(server) != address || attempts != attempt }
            guard await localNetworkAllowed(address) else { return }
            do {
                let options = try await retryingConnection { try await API.shared.authOptions(server: address) }
                if stale { return }
                if options.passwordReset == false {
                    error = String(localized: "This server doesn't send emails, so it can't reset passwords. Ask your administrator for a new one.")
                    return
                }
            } catch let e as APIError where e.status == 404 { // an older server that doesn't say: its page knows
            } catch {
                if !stale { self.error = errorText(error) }
                return
            }
            // The old form of the address: servers before 1.18 know only this one, newer ones turn it into /forgot.
            if !stale, let u = URL(string: address + "/#/forgot") { openURL(u) }
        }
    }

    private var hasServer: Bool { !server.trimmingCharacters(in: .whitespaces).isEmpty }

    /// "or" between the two ways to sign in.
    private var orDivider: some View {
        HStack(spacing: 12) {
            Rectangle().fill(Theme.separator).frame(height: 1)
            Text("or").font(.footnote).foregroundStyle(Theme.textMuted)
            Rectangle().fill(Theme.separator).frame(height: 1)
        }
        .accessibilityHidden(true)
    }

    /// A server on the local network needs iOS's Local Network permission: its dialog appears now, right from the
    /// button the person tapped (no screen of our own before it, App Review 5.1.1(iv)). Internet servers skip this.
    /// The simulator has no such permission and never answers the probe, so it is skipped there.
    private func localNetworkAllowed(_ address: String) async -> Bool {
        #if !targetEnvironment(simulator)
        if let host = URL(string: address)?.host(), LocalNetwork.isLocal(host), !LocalNetwork.isLoopback(host),
           await LocalNetwork.request() == false {
            error = String(localized: "Cloudy isn't allowed to use your local network, so it can't reach this server. Turn on Local Network for Cloudy in the Settings app.")
            networkDenied = true
            return false
        }
        #endif
        return true
    }

    /// "Sign In with a Passkey": the server's own sign-in page in the system sheet, then the same sign-in as with a
    /// password (`PasskeySignIn`, server 2.7+).
    private func passkeySignIn() {
        guard !busy, !passkeyBusy, hasServer else { return }
        let address = normalized(server)
        server = address
        error = nil
        networkDenied = false
        focus = nil
        #if !DEBUG
        // Passkeys work only on https:// pages (Debug builds allow http:// for a test server).
        guard URL(string: address)?.scheme?.lowercased() == "https" else {
            error = String(localized: "Passkeys need HTTPS. Sign in with your password.")
            return
        }
        #endif
        passkeyBusy = true
        attempts += 1
        Task {
            defer { passkeyBusy = false }
            guard await localNetworkAllowed(address) else { return }
            do {
                let options: AuthOptions
                do {
                    options = try await retryingConnection { try await API.shared.authOptions(server: address) }
                } catch let e as APIError where e.status == 404 && e.said {
                    options = AuthOptions() // a server from before these options
                }
                guard options.appPasskeys == true else {
                    error = String(localized: "This server doesn't offer passkey sign-in yet. It needs Cloudy 2.7 or later.")
                    return
                }
                guard let r = try await passkey.run(server: address) else { return } // cancelled: back to the form
                try session.signIn(server: address, token: r.token, user: r.user)
            } catch {
                self.error = errorText(error)
            }
        }
    }
}

/// Logo, name and one line of text at the top of the sign-in screen. `compact` (landscape): the logo moves
/// beside the text, so the form below starts on the first screen.
struct BrandHeader: View {
    let compact: Bool

    var body: some View {
        let logo = Image("Logo")
            .resizable().frame(width: compact ? 56 : 88, height: compact ? 56 : 88)
            .clipShape(RoundedRectangle(cornerRadius: compact ? 13 : 20, style: .continuous))
            .shadow(color: .black.opacity(0.1), radius: 10, y: 5)
            .accessibilityHidden(true)
        let name = Text("Cloudy").font(compact ? .title2.bold() : .largeTitle.bold())
        let line = Text("Sign in to your own Cloudy server.").font(.subheadline).foregroundStyle(Theme.textMuted)
        Group {
            if compact {
                HStack(spacing: 16) {
                    logo
                    VStack(alignment: .leading, spacing: 4) { name; line }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                VStack(spacing: 10) {
                    logo.padding(.bottom, 4)
                    name.multilineTextAlignment(.center)
                    line.multilineTextAlignment(.center)
                }
                .frame(maxWidth: .infinity)
            }
        }
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets(top: 8, leading: 4, bottom: 0, trailing: 4))
    }
}

/// Runs `work`, trying again a few times when the connection itself failed: on the very first use the request can
/// fail while iOS is still showing the Local Network permission dialog, and the user's "Allow" arrives seconds later.
func retryingConnection<T>(_ work: () async throws -> T) async throws -> T {
    let attempts = 4
    var attempt = 0
    while true {
        do { return try await work() } catch let e as URLError {
            attempt += 1
            let transient: [URLError.Code] = [.notConnectedToInternet, .cannotConnectToHost, .cannotFindHost, .networkConnectionLost, .timedOut, .dnsLookupFailed]
            guard attempt < attempts, transient.contains(e.code) else { throw e }
            try await Task.sleep(for: .seconds(Double(attempt) * 1.5))
        }
    }
}

let privacyPolicyURL = URL(string: "https://fahed-alhammadi.github.io/Cloudy/privacy-policy.html")!
/// For people who don't have a server yet: the support page's "Signing in" section, which says what a Cloudy server
/// is and leads to the install guide. (Not the GitHub README, which shows other platforms' store badges.)
let installURL = URL(string: "https://fahed-alhammadi.github.io/Cloudy/support.html#signing-in")!
