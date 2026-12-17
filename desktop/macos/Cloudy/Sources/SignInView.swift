// The sign-in steps: Server → Sign in → Folders. Also "Sign in again" for an account the server signed out, and
// "Add account".
import SwiftUI

struct Steps: View {
    let at: Int
    var body: some View {
        HStack(spacing: 8) {
            ForEach(Array(["Server", "Sign in", "Folders"].enumerated()), id: \.offset) { i, name in
                if i > 0 { Rectangle().fill(Theme.border).frame(width: 24, height: 1) }
                HStack(spacing: 6) {
                    ZStack {
                        Circle().fill(i <= at ? Theme.primaryButton : Theme.elevated).frame(width: 22, height: 22)
                        if i < at { Image(systemName: "checkmark").font(.caption2.weight(.bold)).foregroundStyle(.white) }
                        else { Text("\(i + 1)").font(.caption.weight(.semibold)).foregroundStyle(i == at ? .white : Theme.muted) }
                    }
                    Text(name).font(.callout.weight(i == at ? .semibold : .regular)).foregroundStyle(i == at ? Theme.text : Theme.muted)
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Step \(at + 1) of 3")
    }
}

struct BrandHead: View {
    let title: String
    let lead: String?
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Image("CloudSymbol").renderingMode(.template).resizable().aspectRatio(contentMode: .fit).frame(width: 26)
                    .foregroundStyle(Theme.primaryButton)
                Text("Cloudy").font(.headline)
            }
            Text(title).font(.system(size: 26, weight: .bold)).padding(.top, 12)
            if let lead { Text(lead).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true) }
        }
    }
}

struct SignInFlow: View {
    @Bindable var model: AppModel
    /// The account signing in again (nil: a new one).
    let forId: String?

    @State private var step = 0
    @State private var server = ""
    @State private var version = ""
    @State private var secure = true
    @State private var user = ""
    @State private var password = ""
    @State private var code = ""
    @State private var twoFactor = false
    @State private var remember = false
    @State private var showPassword = false
    @State private var busy = false
    @State private var error: String?
    @FocusState private var focus: String?

    private var account: Account? { forId.flatMap { id in model.state?.accounts.first { $0.id == id } } }
    private var first: Bool { model.state?.accounts.isEmpty ?? true }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                head
                Steps(at: step)
                if step == 0 { serverCard } else { signInCard }
                if account == nil {
                    HStack(spacing: 4) {
                        Text("No server yet?").foregroundStyle(Theme.muted)
                        Button { model.send("openLink", "install") } label: { Label("Set one up", systemImage: "arrow.up.right") }
                            .buttonStyle(.link)
                    }
                }
            }
            .frame(maxWidth: 440)
            .padding(40)
            .frame(maxWidth: .infinity)
        }
        .background(Theme.background)
        .onAppear(perform: reset)
    }

    private var head: some View {
        if let a = account {
            let lead = a.folder.map { f in
                a.sessionOnly ? "You were signed in until Cloudy quit. Sign in again as \(a.user) to keep syncing \(model.tilde(f))."
                    : "The server signed you out. Sign in again as \(a.user) to keep syncing \(model.tilde(f))."
            } ?? "Sign in to finish setting up \(a.user)."
            return BrandHead(title: "Sign in again", lead: lead)
        }
        return BrandHead(title: first ? "Sign in to your Cloudy" : "Add an account",
                         lead: first ? "Keep a folder on this computer in sync with your Cloudy files." : "Each account gets its own folder, next to the others.")
    }

    private func reset() {
        if let a = account {
            step = 1
            server = a.server
            secure = a.server.hasPrefix("https://")
            user = a.user
        } else {
            step = 0
            server = model.state?.accounts.first?.server ?? ""
        }
        #if DEBUG
        if let s = Debug.env("CLOUDY_TEST_SERVER"), account == nil { server = s }
        #endif
        focus = step == 0 ? "server" : (user.isEmpty ? "user" : "password")
    }

    private var serverCard: some View {
        Card(padding: 20) {
            VStack(alignment: .leading, spacing: 8) {
                Text("Server address").fontWeight(.medium)
                TextField("https://cloud.example.com", text: $server).textFieldStyle(.roundedBorder)
                    .textContentType(.URL).focused($focus, equals: "server")
                    .onSubmit { Task { await check() } }
                Text("The address you open Cloudy at in your browser.").font(.caption).foregroundStyle(Theme.muted)
                if let error { Text(error).foregroundStyle(Theme.danger).font(.callout) }
                HStack {
                    if model.adding && !first { Button("Cancel") { model.adding = false } }
                    Spacer()
                    Button(busy ? "Checking…" : "Continue") { Task { await check() } }
                        .buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction)
                        .disabled(busy || server.trimmingCharacters(in: .whitespaces).isEmpty)
                }
                .padding(.top, 8)
            }
        }
    }

    private var signInCard: some View {
        Card(padding: 20) {
            VStack(alignment: .leading, spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Server address").fontWeight(.medium)
                    HStack {
                        Image(systemName: "globe").foregroundStyle(Theme.muted)
                        Text(server).lineLimit(1).truncationMode(.middle)
                        Spacer()
                        if account == nil { Button("Change") { step = 0; twoFactor = false; error = nil }.buttonStyle(.link) }
                    }
                    .padding(8)
                    .background(Theme.elevated.opacity(0.6), in: RoundedRectangle(cornerRadius: 8))
                    if !version.isEmpty {
                        Label(secure ? "Cloudy server \(version) · secure connection" : "Cloudy server \(version) · on your local network",
                              systemImage: secure ? "lock.fill" : "network")
                            .font(.caption).foregroundStyle(secure ? Theme.success : Theme.muted)
                    }
                }
                VStack(alignment: .leading, spacing: 4) {
                    Text("Username").fontWeight(.medium)
                    TextField("", text: $user).textFieldStyle(.roundedBorder).textContentType(.username).focused($focus, equals: "user")
                }
                VStack(alignment: .leading, spacing: 4) {
                    Text("Password").fontWeight(.medium)
                    HStack {
                        Group {
                            if showPassword { TextField("", text: $password) } else { SecureField("", text: $password) }
                        }
                        .textFieldStyle(.roundedBorder).textContentType(.password).focused($focus, equals: "password")
                        .onSubmit { Task { await signIn() } }
                        Button { showPassword.toggle() } label: { Image(systemName: showPassword ? "eye.slash" : "eye") }
                            .buttonStyle(.borderless).accessibilityLabel(showPassword ? "Hide password" : "Show password")
                    }
                }
                if twoFactor {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Two-factor code").fontWeight(.medium)
                        TextField("123456", text: $code).textFieldStyle(.roundedBorder).textContentType(.oneTimeCode)
                            .focused($focus, equals: "code").onSubmit { Task { await signIn() } }
                    }
                }
                if model.state?.weakStore == true {
                    Toggle("Stay signed in after Cloudy quits", isOn: $remember)
                }
                if let error { Text(error).foregroundStyle(Theme.danger).font(.callout) }
                Button { Task { await signIn() } } label: { Text(busy ? "Signing in…" : "Sign in").frame(maxWidth: .infinity) }
                    .buttonStyle(.borderedProminent).controlSize(.large).keyboardShortcut(.defaultAction)
                    .disabled(busy || user.isEmpty || password.isEmpty)
                Text("If your account uses two-factor codes, Cloudy asks for one next.").font(.caption).foregroundStyle(Theme.muted)
                if account != nil || (model.adding && !first) {
                    HStack {
                        if let a = account { Button("Remove this account") { model.send("logout", a.id) }.buttonStyle(.borderless).foregroundStyle(Theme.danger) }
                        Spacer()
                        if model.adding && !first { Button("Cancel") { model.adding = false } }
                    }
                    .controlSize(.small)
                }
            }
        }
    }

    private func check() async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            let r = try await model.call("checkServer", server) as? [String: Any]
            if let e = r?["error"] as? String { error = e; focus = "server"; return }
            server = r?["server"] as? String ?? server
            version = r?["version"] as? String ?? ""
            secure = r?["secure"] as? Bool ?? true
            step = 1
            focus = user.isEmpty ? "user" : "password"
        } catch { self.error = error.localizedDescription }
    }

    private func signIn() async {
        guard !user.isEmpty, !password.isEmpty, !busy else { return }
        busy = true
        error = nil
        defer { busy = false }
        do {
            let r = try await model.call("login", server, user, password, code.isEmpty ? nil : code, account?.id, remember) as? [String: Any]
            if let e = r?["error"] as? String {
                error = e
                if r?["twoFactor"] as? Bool == true && !twoFactor { twoFactor = true; focus = "code" }
                return
            }
            if let id = r?["id"] as? String {
                // The new account may not have reached this window yet: take the whole state.
                await model.reload()
                model.adding = false
                model.go(.overview, account: id)
            }
        } catch { self.error = error.localizedDescription }
    }
}

/// Step three: where the files go and which folders to sync.
struct SetupView: View {
    @Bindable var model: AppModel
    let account: Account

    @State private var folder = ""
    @State private var excluded: Set<String> = []
    @State private var filter = ""
    @State private var hasFiles = false
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        let a = account
        let sf = model.serverFolders[a.id]
        let all = sf?.value ?? []
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    BrandHead(title: "Choose your folders", lead: "Where \(a.label)’s files go on this computer, and which folders to sync.")
                    Steps(at: 2)
                    Card(padding: 20) {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Where your files go").fontWeight(.medium)
                            HStack(spacing: 10) {
                                FileIcon(name: "", dir: true, size: 24)
                                Text(model.tilde(folder)).font(.callout.monospaced()).lineLimit(1).truncationMode(.middle).help(folder)
                                Spacer()
                                Button("Change…") { Task { await choose() } }.controlSize(.small)
                            }
                            .padding(10)
                            .background(Theme.elevated.opacity(0.6), in: RoundedRectangle(cornerRadius: 8))
                            Text("You can pick any place on this computer: Cloudy makes a Cloudy/\((folder as NSString).lastPathComponent) folder there for this account.")
                                .font(.caption).foregroundStyle(Theme.muted)
                            if hasFiles {
                                Label("This folder already has files. They are merged with your Cloudy files; nothing is overwritten.", systemImage: "info.circle")
                                    .font(.callout).foregroundStyle(Theme.warning)
                            }
                        }
                        Divider().padding(.vertical, 16)
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Folders to sync").fontWeight(.medium)
                            if sf == nil {
                                Text("Loading folders…").foregroundStyle(Theme.muted)
                            } else if let e = sf?.error {
                                HStack { Text("Could not load the folders: \(e)"); Button("Try again") { Task { await model.loadFolders(a) } }.buttonStyle(.link) }
                                    .foregroundStyle(Theme.muted)
                            } else if all.isEmpty {
                                Text("There are no folders in My files yet. Everything will be synced.").foregroundStyle(Theme.muted)
                            } else {
                                Text("Files at the top of My files are always synced.").font(.caption).foregroundStyle(Theme.muted)
                                if all.count > 6 { TextField("Filter folders", text: $filter).textFieldStyle(.roundedBorder) }
                                let q = filter.trimmingCharacters(in: .whitespaces).precomposedStringWithCanonicalMapping.lowercased()
                                let shown = q.isEmpty ? all : all.filter { $0.name.precomposedStringWithCanonicalMapping.lowercased().contains(q) }
                                if shown.isEmpty {
                                    Text("No folder matches “\(filter.trimmingCharacters(in: .whitespaces))”.").foregroundStyle(Theme.muted)
                                }
                                ForEach(shown, id: \.name) { f in
                                    Toggle(isOn: Binding(get: { !excluded.contains(f.name) }, set: { on in
                                        if on { excluded.remove(f.name) } else { excluded.insert(f.name) }
                                    })) {
                                        HStack(spacing: 8) {
                                            FileIcon(name: f.name, dir: true, size: 20)
                                            Text(f.name).lineLimit(1)
                                            Spacer()
                                            Text(Fmt.size(f.size)).font(.caption).foregroundStyle(Theme.muted).monospacedDigit()
                                        }
                                    }
                                    .toggleStyle(.checkbox)
                                }
                                Text("\(all.filter { !excluded.contains($0.name) }.count) of \(all.count) \(all.count == 1 ? "folder" : "folders") selected")
                                    .font(.caption).foregroundStyle(Theme.muted).monospacedDigit()
                            }
                        }
                        Divider().padding(.vertical, 16)
                        Toggle("Start Cloudy when I log in", isOn: Binding(get: { model.state?.openAtLogin ?? false }, set: { model.send("setOpenAtLogin", $0) }))
                            .toggleStyle(.switch)
                        if let error { Text(error).foregroundStyle(Theme.danger).padding(.top, 8) }
                    }
                }
                .frame(maxWidth: 560)
                .padding(40)
                .frame(maxWidth: .infinity)
            }
            Divider()
            HStack {
                Button("Remove this account") { model.send("logout", a.id) }.buttonStyle(.borderless).foregroundStyle(Theme.danger)
                Spacer()
                Button("Start syncing") { Task { await start() } }.buttonStyle(.borderedProminent).controlSize(.large)
                    .keyboardShortcut(.defaultAction).disabled(busy || folder.isEmpty)
            }
            .frame(maxWidth: 560)
            .padding(.horizontal, 40).padding(.vertical, 14)
            .frame(maxWidth: .infinity)
            .background(Theme.surface)
        }
        .background(Theme.background)
        .task(id: a.id) {
            folder = a.folder ?? a.defaultFolder ?? ""
            await refreshHasFiles()
            // Folders made on the server meanwhile show up too.
            while !Task.isCancelled {
                await model.loadFolders(a)
                try? await Task.sleep(for: .seconds(10))
            }
        }
    }

    private func refreshHasFiles() async {
        hasFiles = (try? await model.call("folderHasFiles", folder) as? Bool) ?? false
    }

    private func choose() async {
        if let p = try? await model.call("chooseFolder", account.id) as? String {
            folder = p
            await refreshHasFiles()
        }
    }

    private func start() async {
        busy = true
        defer { busy = false }
        do {
            if let e = model.errorOf(try await model.call("setup", account.id, folder, Array(excluded))) { error = e } else { model.go(.overview, account: account.id) }
        } catch { self.error = error.localizedDescription }
    }
}
