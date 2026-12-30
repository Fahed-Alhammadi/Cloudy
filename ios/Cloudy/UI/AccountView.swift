import SwiftUI

/// More → Account: everything about the account in one place. The picture (change or remove), the name, the
/// username, the server and the storage used; Change password and Devices; then Sign out; and Delete account at the
/// very bottom with what it does (App Store 5.1.1(v): the account can be deleted in the app).
struct AccountView: View {
    @Environment(Session.self) private var session
    @State private var confirmSignOut = false
    @State private var confirmDelete = false
    @State private var deletePassword = ""
    @State private var deleting = false
    @State private var deleteError: String?
    /// How many devices are signed in, for the row (nil until known).
    @State private var devices: Int?

    /// "cloud.example.com" from the server's address.
    private var host: String { URL(string: session.server)?.host() ?? session.server }

    var body: some View {
        List {
            if let user = session.user {
                // Board 15: the picture (tap to change), the name and "username · server" on the page itself.
                Section {
                    VStack(spacing: 6) {
                        ProfilePicture(user: user, size: 96)
                        Text(shownName(user.name)).font(.title2.weight(.bold)).foregroundStyle(Theme.text).multilineTextAlignment(.center)
                            .padding(.top, 6)
                        Text(verbatim: "\(shownName(user.id)) · \(host)").font(.subheadline).foregroundStyle(Theme.textMuted)
                            .multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: .infinity)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 4, trailing: 0))
                }
                Section {
                    LabeledContent("Name") { Text(verbatim: shownName(user.name)) }
                    LabeledContent("Username") { Text(verbatim: shownName(user.id)) }
                    if let email = user.email, !email.isEmpty {
                        LabeledContent("Email") { Text(verbatim: email) }
                    }
                    LabeledContent("Server") { Text(verbatim: session.server).lineLimit(1).truncationMode(.middle) }
                    StorageRow(user: user)
                }
                .cloudyRows()
            }
            Section {
                NavigationLink(value: Route.password) { SettingsLabel("Change Password", icon: "key", color: TileColor.slate) }
                NavigationLink(value: Route.devices) {
                    LabeledContent {
                        if let devices { Text(devices, format: .number) }
                    } label: {
                        SettingsLabel("Signed-in Devices", icon: "iphone", color: TileColor.teal)
                    }
                }
            }
            .cloudyRows()
            Section {
                Button { confirmSignOut = true } label: {
                    Text("Sign Out").frame(maxWidth: .infinity)
                }
                // On the button itself: iOS 26 shows the question as a popover pointing at what it is attached
                // to (on the whole list its arrow pointed at the name at the top).
                .confirmationDialog("Sign out of Cloudy?", isPresented: $confirmSignOut, titleVisibility: .visible) {
                    Button("Sign Out", role: .destructive) { session.signOut() }
                } message: {
                    Text("Files downloaded to this iPhone are removed. Your data stays on the server.")
                }
            }
            .cloudyRows()
            // Same wording and flow as the web and Android.
            Section {
                Button(role: .destructive) { deletePassword = ""; confirmDelete = true } label: {
                    HStack {
                        Text("Delete Account").foregroundStyle(CloudyColor.dangerText)
                        if deleting { ProgressView() }
                    }
                    .frame(maxWidth: .infinity)
                }
                .disabled(deleting)
            } footer: {
                Text("Deletes your files, shares and links on \(host). This can't be undone.").foregroundStyle(Theme.textMuted)
            }
            .cloudyRows()
        }
        .groupedBackground()
        .navigationTitle("Account")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable {
            await session.refresh()
            await countDevices()
        }
        .task { await countDevices() }
        #if DEBUG
        // Simulator testing: CLOUDY_DELETE_TEST=<password> opens the prompt filled in; go:<password> also submits it.
        .task {
            guard let v = ProcessInfo.processInfo.environment["CLOUDY_DELETE_TEST"] else { return }
            try? await Task.sleep(for: .seconds(1.5))
            if v.hasPrefix("go:") { deletePassword = String(v.dropFirst(3)); await deleteAccount() }
            else { deletePassword = v; confirmDelete = true }
        }
        #endif
        .alert("Delete account?", isPresented: $confirmDelete) {
            SecureField("Password", text: $deletePassword)
            Button("Delete account", role: .destructive) { Task { await deleteAccount() } }
                .disabled(deletePassword.isEmpty)
            Button("Cancel", role: .cancel) { deletePassword = "" }
        } message: {
            Text("This permanently deletes your account and everything in it: files (including trash and versions), shares and links, and devices. Files kept offline on this iPhone are removed too. It can’t be undone.")
        }
        .alert("Couldn’t delete your account", isPresented: Binding(get: { deleteError != nil }, set: { if !$0 { deleteError = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(deleteError ?? "")
        }
    }

    private func countDevices() async {
        if let all = try? await API.shared.appPasswords() { devices = all.count }
    }

    private func deleteAccount() async {
        let password = deletePassword
        deletePassword = ""
        deleting = true
        defer { deleting = false }
        do {
            try await API.shared.deleteAccount(password: password)
            Offline.shared.clearAll() // the account's files kept on this iPhone go with it
            Backup.shared.clearAll() // and its photo backup
            session.signOut(.deleted) // the token died with the account
        } catch let e as APIError where e.status == 404 && e.said { // servers before 1.12 have no self-service deletion
            deleteError = String(localized: "This server can’t delete accounts yet. Ask its operator to update Cloudy or to delete your account.")
        } catch {
            deleteError = errorText(error) // also explains offline / unreachable / certificate problems
        }
    }
}

/// Account → Change password: the current one, then the new one twice (8+ characters, as on the web). This iPhone stays
/// signed in (its device token isn't the password); the server signs out the browsers signed in to the account.
struct ChangePasswordView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var current = ""
    @State private var new = ""
    @State private var repeated = ""
    @State private var saving = false
    @State private var currentWrong = false
    @State private var error: String?
    @State private var done = false

    private var tooShort: Bool { !new.isEmpty && new.count < 8 }
    private var mismatch: Bool { !repeated.isEmpty && repeated != new }
    private var canSave: Bool { !current.isEmpty && new.count >= 8 && repeated == new && !saving }

    var body: some View {
        Form {
            // Headers name the fields once they're filled in (the placeholders are gone then).
            Section {
                PasswordField("Current password", text: $current)
            } header: {
                Text("Current password").foregroundStyle(Theme.textMuted)
            } footer: {
                if currentWrong { Text("Current password is wrong").foregroundStyle(CloudyColor.dangerText) }
            }
            .cloudyRows()
            Section {
                PasswordField("New password", text: $new, contentType: .newPassword)
                PasswordField("Repeat new password", text: $repeated, contentType: .newPassword)
            } header: {
                Text("New password").foregroundStyle(Theme.textMuted)
            } footer: {
                if mismatch { Text("The passwords do not match.").foregroundStyle(CloudyColor.dangerText) }
                else { Text("At least 8 characters").foregroundStyle(tooShort ? CloudyColor.dangerText : Theme.textMuted) }
            }
            .cloudyRows()
            Section {
                Button { Task { await save() } } label: {
                    HStack { Text("Change password"); if saving { Spacer(); ProgressView() } }
                }
                .disabled(!canSave)
            } footer: {
                Text("Web browsers and your other devices are signed out. This iPhone stays signed in.").foregroundStyle(Theme.textMuted)
            }
            .cloudyRows()
        }
        .disabled(saving)
        .onSubmit { Task { await save() } }
        .onChange(of: current) { currentWrong = false }
        .groupedBackground()
        .navigationTitle("Change Password")
        .navigationBarTitleDisplayMode(.inline)
        .alert("Password changed", isPresented: $done) {
            Button("OK") { dismiss() }
        }
        .errorAlert($error)
        .sensoryFeedback(.success, trigger: done) { _, isDone in isDone }
        #if DEBUG
        // Simulator testing: CLOUDY_PASSWORD_TEST=[go:]<current>:<new>[:<repeat>] fills in the form; "go:" also submits it.
        .task {
            guard var v = ProcessInfo.processInfo.environment["CLOUDY_PASSWORD_TEST"] else { return }
            let go = v.hasPrefix("go:")
            if go { v.removeFirst(3) }
            let p = v.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
            guard p.count >= 2 else { return }
            current = p[0]; new = p[1]; repeated = p.count > 2 ? p[2] : p[1]
            if go { try? await Task.sleep(for: .seconds(1)); await save() }
        }
        #endif
    }

    private func save() async {
        guard canSave else { return }
        saving = true
        defer { saving = false }
        do {
            try await API.shared.changePassword(current: current, password: new)
            current = ""; new = ""; repeated = ""
            done = true
        } catch let e as APIError where e.status == 403 {
            currentWrong = true
        } catch let e as APIError where e.status == 429 {
            self.error = String(localized: "Too many failed attempts, try again later")
        } catch {
            self.error = errorText(error) // also explains offline / unreachable / certificate problems
        }
    }
}

/// Signed-in devices; revoking one signs that device out.
struct DevicesView: View {
    @State private var items: [AppPassword]?
    @State private var loadError: String?
    @State private var error: String?
    @State private var revoking: AppPassword?
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        List {
            Section {
                ForEach(items ?? []) { p in
                    let layout = typeSize.isAccessibilitySize
                        ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 12))
                    layout {
                    VStack(alignment: .leading, spacing: 3) {
                        // The badge sits next to the name, or under it when the two don't fit (long names, large text).
                        let badge = Text("This device").font(.caption.bold()).padding(.horizontal, 7).padding(.vertical, 2)
                            .background(Capsule().fill(Color.accentColor.opacity(0.15))).foregroundStyle(Color.accentColor)
                        ViewThatFits(in: .horizontal) {
                            HStack { Text(shownName(p.name)).lineLimit(1); if p.current == true { badge } }
                            VStack(alignment: .leading, spacing: 3) { Text(shownName(p.name)); if p.current == true { badge } }
                        }
                        if let d = parseDate(p.lastUsedAt) ?? parseDate(p.createdAt) {
                            Text("Last used \(d.formatted(date: .abbreviated, time: .shortened))").font(.footnote).foregroundStyle(Theme.textMuted)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    // On the row itself, not only behind a swipe.
                    if p.current != true {
                        Button("Revoke") { revoking = p }
                            .foregroundStyle(CloudyColor.dangerText)
                            .buttonStyle(.borderless)
                            .fixedSize()
                            .frame(minHeight: 44)
                            .accessibilityLabel(Text("Revoke \(isolated(p.name))"))
                    }
                    }
                    .padding(.vertical, 2)
                    .swipeActions {
                        if p.current != true {
                            // No destructive role: it only asks first (see TrashView).
                            Button("Revoke") { revoking = p }.tint(.red)
                        }
                    }
                }
            } footer: {
                Text("Devices and apps signed in to your account. Revoke one to sign it out, for example a lost phone.").foregroundStyle(Theme.textMuted)
            }
            .cloudyRows()
        }
        .overlay {
            if let loadError, items == nil { ErrorState(message: loadError) { Task { await load() } } }
            else if items == nil { ProgressView() }
        }
        .animation(.default, value: items?.map(\.id))
        .refreshProblem(items == nil ? nil : loadError)
        .groupedBackground()
        .navigationTitle("Signed-in Devices")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
        .confirmationDialog(Text("Sign out \"\(shownName(revoking?.name ?? ""))\"?"),
                            isPresented: Binding(get: { revoking != nil }, set: { if !$0 { revoking = nil } }), titleVisibility: .visible) {
            Button("Revoke", role: .destructive) {
                if let p = revoking {
                    attempt($error) {
                        try await API.shared.revokeAppPassword(p.id)
                        await load()
                    }
                }
            }
        }
        .errorAlert($error)
    }

    private func load() async {
        do { items = try await API.shared.appPasswords(); loadError = nil } catch is CancellationError {
        } catch let e as URLError where e.code == .cancelled {
        } catch { loadError = errorText(error) }
    }
}
