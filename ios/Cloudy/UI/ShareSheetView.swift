import SwiftUI

/// Cloudy's sharing sheet for one file or folder (board 10): the item, the people and groups it is shared with (Can
/// view / Can edit, Remove), and its public link (on/off, address, password, expiry date, uploads for folders, Copy
/// Link). The administrator's link rules (`/api/me.sharing`, server 2.6+) are asked for up front; the server checks
/// them anyway, and what it refuses is shown with the fields it needs.
struct ShareSheetView: View {
    /// Icon tiles grow with the text size, like the avatars next to them (HIG: Dynamic Type).
    @ScaledMetric(relativeTo: .body) private var tileScaled: CGFloat = 36
    private var tile: CGFloat { min(tileScaled, 36 * 1.4) } // the avatars beside them stop at 1.4×
    let node: FileNode
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.dismiss) private var dismiss
    @State private var shares: [Share]?
    @State private var rules: SharingRules?
    /// The rules were asked for and have arrived (or can't be had): only then is a new link offered.
    @State private var rulesKnown = false
    @State private var error: String?
    @State private var loadError: String?
    @State private var copied: Int64?
    @State private var addingPeople = false
    /// A new link waiting for what the rules need (or what the server asked for): password, expiry, uploads.
    @State private var draft: LinkDraft?
    @State private var creating = false
    /// "Public Link" switched off: asks before the links are deleted.
    @State private var confirmOff = false
    /// The link whose password is being set (alert).
    @State private var passwordFor: Share?
    @State private var newPassword = ""

    struct LinkDraft: Equatable {
        var password = ""
        var expires = false
        var expiry = Calendar.current.date(byAdding: .day, value: 7, to: Date())!
        var uploads = false
        /// What the server said when it refused the link (shown under the fields).
        var problem: String?
    }

    private var links: [Share] { (shares ?? []).filter(\.isLink) }
    private var people: [Share] { (shares ?? []).filter { !$0.isLink } }
    private var linksAllowed: Bool { rules?.publicLinks ?? true }
    /// The latest day a link may run to (nil: no limit).
    private var lastDay: Date? {
        guard let days = rules?.maxExpiryDays, days > 0 else { return nil }
        return Calendar.current.date(byAdding: .day, value: days, to: Date())
    }

    var body: some View {
        NavigationStack {
            Form {
                Section { itemCard }.cloudyRows()
                peopleSection
                linkSections
                if let first = links.first, let url = API.shared.publicURL(first) {
                    Section {
                        Button {
                            UIPasteboard.general.url = url
                            announce(String(localized: "Link copied"))
                            withAnimation { copied = first.id }
                        } label: {
                            HStack(spacing: 8) {
                                Image(systemName: copied == first.id ? "checkmark" : "doc.on.doc")
                                    .contentTransition(.symbolEffect(.replace))
                                Text(copied == first.id ? "Copied" : "Copy Link")
                            }
                            .font(.body.weight(.semibold))
                            .frame(maxWidth: .infinity)
                        }
                        .primaryButton()
                        .listRowInsets(EdgeInsets())
                        .listRowBackground(Color.clear)
                    }
                }
                if !links.isEmpty {
                    Section {
                        if draft == nil {
                            Button { startLink() } label: { Label("Add Another Link", systemImage: "link.badge.plus") }
                                .disabled(creating || !rulesKnown || !linksAllowed)
                        } else {
                            draftRows
                        }
                    } footer: {
                        if draft != nil, let ruleText { Text(ruleText).foregroundStyle(Theme.textMuted) }
                    }
                    .cloudyRows()
                }
            }
            .groupedBackground()
            .navigationTitle("Share")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { Image(systemName: "xmark") }.accessibilityLabel(Text("Close"))
                }
            }
            .navigationDestination(isPresented: $addingPeople) {
                AddPeopleView(node: node, already: Set(people.compactMap(\.shareWith))) { await load() }
            }
            .animation(.default, value: shares?.map(\.id))
            .animation(.default, value: draft)
            .sensoryFeedback(.success, trigger: copied) { _, new in new != nil }
            // "Copied" goes back to "Copy Link" after a moment.
            .task(id: copied) {
                guard copied != nil else { return }
                try? await Task.sleep(for: .seconds(2))
                if !Task.isCancelled { withAnimation { copied = nil } }
            }
            .task {
                await load()
            }
            .confirmationDialog(links.count > 1 ? Text("Delete all \(links.count) links?") : Text("Delete the link?"),
                                isPresented: $confirmOff, titleVisibility: .visible) {
                Button(links.count > 1 ? "Delete Links" : "Delete Link", role: .destructive) { remove(links.map(\.id)) }
            } message: {
                Text("The address stops working. You can make a new link at any time.")
            }
            .alert("Link password", isPresented: Binding(get: { passwordFor != nil }, set: { if !$0 { passwordFor = nil } })) {
                SecureField("Password", text: $newPassword)
                Button("Cancel", role: .cancel) { newPassword = "" }
                if passwordFor?.hasPassword == true && rules?.requirePassword != true {
                    Button("Remove Password", role: .destructive) {
                        if let s = passwordFor { setPassword(s, "") }
                        newPassword = ""
                    }
                }
                // An empty field never removes the password: that is only "Remove Password".
                Button("Save") {
                    if let s = passwordFor, !newPassword.isEmpty { setPassword(s, newPassword) }
                    newPassword = ""
                }
                .disabled(newPassword.isEmpty)
            } message: {
                Text(rules?.requirePassword == true ? "People need it to open the link. At least 4 characters. Links on this server need a password, so it can be changed but not removed."
                     : "People need it to open the link. At least 4 characters.")
            }
            .errorAlert($error)
        }
        .solidSurface()
    }

    // MARK: the item

    private var itemCard: some View {
        HStack(spacing: 14) {
            TypeTile(node: node, size: 44)
            VStack(alignment: .leading, spacing: 3) {
                Text(shownName(node.name)).foregroundStyle(Theme.text).lineLimit(2)
                let detail = [node.isDir ? node.items.map(formatItems) : formatSize(node.bytes), formatDate(node.modified)]
                    .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
                if !detail.isEmpty { Text(detail).font(.subheadline).foregroundStyle(Theme.textMuted) }
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }

    // MARK: people and groups

    private var peopleSection: some View {
        Section(titled: "People") {
            Button { addingPeople = true } label: {
                HStack(spacing: 12) {
                    Image(systemName: "person.badge.plus").font(.body.weight(.semibold))
                        .foregroundStyle(Color.accentColor)
                        .frame(width: tile, height: tile)
                        .background(Circle().fill(CloudyColor.selected))
                    Text("Add People or Groups").foregroundStyle(Color.accentColor)
                }
            }
            ForEach(people) { s in personRow(s) }
                .onDelete { offsets in remove(offsets.map { people[$0].id }) }
        }
        .cloudyRows()
    }

    private func personRow(_ s: Share) -> some View {
        // At the accessibility text sizes the access goes under the name: beside it both broke into single letters.
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 12))
        return layout {
            HStack(spacing: 12) {
            if s.type == "group" {
                Image(systemName: "person.2.fill").font(.subheadline.weight(.semibold)).foregroundStyle(.white)
                    .frame(width: tile, height: tile).background(Circle().fill(Color(uiColor: .rgb(TileColor.slate))))
                    .accessibilityHidden(true) // the row says "Group"
            } else {
                Avatar(name: s.who, size: 36, userId: s.shareWith, version: s.shareWithAvatar)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(shownName(s.type == "group" ? (s.shareWith ?? "") : s.who)).foregroundStyle(Theme.text).lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
                Text(s.type == "group" ? String(localized: "Group") : shownName(s.shareWith ?? ""))
                    .font(.subheadline).foregroundStyle(Theme.textMuted).lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
            }
            Spacer(minLength: 8)
            }
            Menu {
                Picker("Access", selection: Binding(get: { s.canEdit == true }, set: { setCanEdit(s, $0) })) {
                    Text("Can edit").tag(true)
                    Text("Can view").tag(false)
                }
                Divider()
                Button(role: .destructive) { remove([s.id]) } label: { Label("Remove", systemImage: "person.badge.minus") }
            } label: {
                HStack(spacing: 4) {
                    Text(s.canEdit == true ? "Can edit" : "Can view")
                    Image(systemName: "chevron.up.chevron.down").font(.caption.weight(.semibold))
                }
                .foregroundStyle(Color.accentColor)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .accessibilityLabel(Text("Access for \(isolated(s.who))"))
        }
    }

    // MARK: links

    @ViewBuilder
    private var linkSections: some View {
        Section {
            Toggle("Public Link", isOn: Binding(get: { !links.isEmpty || draft != nil }, set: { switchLink($0) }))
                .tint(Color.solidAccent)
                .disabled(shares == nil || !rulesKnown || creating || (!linksAllowed && links.isEmpty))
            if let first = links.first { linkRows(first) }
            if links.isEmpty, draft != nil { draftRows }
            if shares == nil, loadError != nil { Button("Try again") { Task { await load() } } }
        } header: {
            Text("Link").foregroundStyle(Theme.textMuted)
        } footer: {
            if !linksAllowed {
                Text(links.isEmpty ? "Public links are turned off on this server."
                     : "Public links are turned off on this server, so this link doesn't work right now.").foregroundStyle(Theme.textMuted)
            } else if shares == nil, let loadError {
                Text(loadError).foregroundStyle(Theme.textMuted)
            } else if let first = links.first {
                linkFooter(first)
            } else if draft != nil, let rule = ruleText {
                Text(rule).foregroundStyle(Theme.textMuted)
            } else {
                Text("Anyone with the link can open it, no account needed.").foregroundStyle(Theme.textMuted)
            }
        }
        .cloudyRows()
        // Links made earlier or on the web: one link per item is the usual case, but the server allows several.
        ForEach(links.dropFirst()) { s in
            Section {
                linkRows(s)
                Button("Delete This Link", role: .destructive) { remove([s.id]) }
            } footer: {
                if linksAllowed { linkFooter(s) } else { Text("Public links are turned off on this server, so this link doesn't work right now.").foregroundStyle(Theme.textMuted) }
            }
            .cloudyRows()
        }
    }

    /// One link: its address (tap to copy, share button), password, expiry and, for a folder, uploads.
    @ViewBuilder
    private func linkRows(_ s: Share) -> some View {
        let url = API.shared.publicURL(s)
        HStack(spacing: 12) {
            Button {
                UIPasteboard.general.url = url
                announce(String(localized: "Link copied"))
                withAnimation { copied = s.id }
            } label: {
                HStack(spacing: 12) {
                    Image(systemName: copied == s.id ? "checkmark" : "link").foregroundStyle(Theme.textMuted)
                        .contentTransition(.symbolEffect(.replace)).frame(width: 22)
                    Text(url.map(shortAddress) ?? "").foregroundStyle(Theme.textMuted).lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(copied == s.id ? Text("Copied") : Text("Copy link"))
            .accessibilityValue(Text(verbatim: url?.absoluteString ?? ""))
            if let url {
                ShareLink(item: url) {
                    Image(systemName: "square.and.arrow.up").frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(Text("Share link"))
                .padding(.vertical, -6)
            }
        }
        Button {
            newPassword = ""
            passwordFor = s
        } label: {
            LabeledContent("Password") {
                HStack(spacing: 6) {
                    Text(s.hasPassword == true ? "Set" : "None")
                    Image(systemName: "chevron.forward").font(.footnote.weight(.semibold)).foregroundStyle(Theme.textSubtle)
                }
            }
            .foregroundStyle(Theme.text)
        }
        .disabled(!linksAllowed) // the server changes no link while links are off; deleting one works
        expiryRow(s).disabled(!linksAllowed)
        if node.isDir {
            uploadsToggle(Binding(get: { s.canEdit == true }, set: { setCanEdit(s, $0) })).disabled(!linksAllowed)
        }
    }

    /// "Allow Uploads" on a folder's link; dimmed with the reason when the administrator turned upload links off (one
    /// that is on can still be turned off).
    private func uploadsToggle(_ on: Binding<Bool>) -> some View {
        let allowed = rules?.uploadLinks ?? true
        return Toggle(isOn: on) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Allow Uploads")
                if !allowed {
                    Text("Turned off on this server").font(.footnote).foregroundStyle(Theme.textMuted)
                }
            }
        }
        .tint(Color.solidAccent)
        .disabled(!allowed && !on.wrappedValue)
    }

    /// "Expires  [Dec 12, 2026] ⊗", or "Never ›" to give the link a last day.
    @ViewBuilder
    private func expiryRow(_ s: Share) -> some View {
        if let date = s.expiry {
            HStack {
                // The range always holds the link's own day (an expired link, or one past a newer rule), so the
                // picker never moves it by itself; only a day the user picks is sent.
                DatePicker("Expires", selection: Binding(get: { date }, set: { day in
                    if !Calendar.current.isDate(day, inSameDayAs: date) { setExpiry(s, day) }
                }), in: expiryRange(holding: date), displayedComponents: .date)
                if lastDay == nil {
                    Button { setExpiry(s, nil) } label: {
                        Image(systemName: "xmark.circle.fill").font(.body).foregroundStyle(Theme.textSubtle)
                            .frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel(Text("Remove expiry date"))
                }
            }
        } else {
            Button { setExpiry(s, defaultExpiry) } label: {
                LabeledContent("Expires") {
                    HStack(spacing: 6) {
                        Text("Never")
                        Image(systemName: "chevron.forward").font(.footnote.weight(.semibold)).foregroundStyle(Theme.textSubtle)
                    }
                }
                .foregroundStyle(Theme.text)
            }
        }
    }

    /// The fields of a new link (shown when the rules ask for them or the server refused one without them).
    @ViewBuilder
    private var draftRows: some View {
        if let d = draft {
            let need = needs
            PasswordField(need.password ? "Password" : "Password (optional)", text: Binding(get: { d.password }, set: { draft?.password = $0 }), contentType: nil)
            if !d.password.isEmpty && d.password.utf16.count < 4 {
                Text("At least 4 characters").font(.footnote).foregroundStyle(CloudyColor.dangerText)
            }
            if !need.expiry {
                Toggle("Expires", isOn: Binding(get: { d.expires }, set: { on in withAnimation { draft?.expires = on } }))
                    .tint(Color.solidAccent)
            }
            if d.expires || need.expiry {
                DatePicker(need.expiry ? "Expires" : "Last day", selection: Binding(get: { d.expiry }, set: { draft?.expiry = $0 }),
                           in: Calendar.current.startOfDay(for: Date())...(lastDay ?? .distantFuture), displayedComponents: .date)
            }
            if node.isDir {
                uploadsToggle(Binding(get: { d.uploads }, set: { draft?.uploads = $0 }))
            }
            if let problem = d.problem {
                Text(problem).font(.footnote).foregroundStyle(CloudyColor.dangerText)
            }
            HStack {
                Button("Cancel") { withAnimation { draft = nil } }.buttonStyle(.borderless)
                Spacer()
                Button { createLink() } label: {
                    if creating { ProgressView() } else { Text("Create Link").fontWeight(.semibold) }
                }
                .buttonStyle(.borderless)
                .disabled(creating || (need.password && d.password.isEmpty) || (!d.password.isEmpty && d.password.utf16.count < 4))
            }
        }
    }

    /// The administrator's rules, said under a new link's fields.
    private var ruleText: LocalizedStringKey? {
        let password = rules?.requirePassword == true
        let days = rules?.maxExpiryDays ?? 0
        switch (password, days > 0) {
        case (true, true): return "Links on this server need a password and expire within \(days) days."
        case (true, false): return "Links on this server need a password."
        case (false, true): return "Links on this server expire within \(days) days."
        default: return nil
        }
    }

    /// Who can open the link, and the administrator's rules: they are why "Remove Password" or the ⊗ next to the date is
    /// not there.
    private func linkFooter(_ s: Share) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(summary(s))
            if let ruleText { Text(ruleText) }
        }
        .foregroundStyle(Theme.textMuted)
    }

    /// What a new link must have: from the rules, or from what the server refused last time.
    private var needs: (password: Bool, expiry: Bool) {
        let said = draft?.problem ?? ""
        return (rules?.requirePassword == true || said.localizedCaseInsensitiveContains("password"),
                lastDay != nil || said.localizedCaseInsensitiveContains("expir"))
    }

    /// Today up to the rule's last day, widened to hold `date`.
    private func expiryRange(holding date: Date) -> ClosedRange<Date> {
        let today = Calendar.current.startOfDay(for: Date())
        return min(today, date)...max(lastDay ?? .distantFuture, date)
    }

    private var defaultExpiry: Date {
        let week = Calendar.current.date(byAdding: .day, value: 7, to: Date())!
        return min(week, lastDay ?? week)
    }

    /// "Anyone with the link and the password can view until Dec 12."
    private func summary(_ s: Share) -> String {
        let upload = node.isDir && s.canEdit == true
        let pw = s.hasPassword == true
        let what: String
        switch (pw, upload) {
        case (true, true): what = String(localized: "Anyone with the link and the password can view and upload")
        case (true, false): what = String(localized: "Anyone with the link and the password can view")
        case (false, true): what = String(localized: "Anyone with the link can view and upload")
        case (false, false): what = String(localized: "Anyone with the link can view")
        }
        if let d = s.expiry, d < Date() {
            return String(localized: "This link expired on \(d.formatted(.dateTime.month(.abbreviated).day())). Pick a new date to open it again.")
        }
        if let d = s.expiry {
            return what + " " + String(localized: "until \(d.formatted(.dateTime.month(.abbreviated).day())).")
        }
        return what + "."
    }

    /// "cloud.example.com/s/q7Lr2xKp": the address without its scheme.
    private func shortAddress(_ url: URL) -> String {
        url.absoluteString.replacingOccurrences(of: "https://", with: "").replacingOccurrences(of: "http://", with: "")
    }

    // MARK: actions

    private func load() async {
        async let me = rulesKnown ? nil : try? API.shared.me() // the rules come with the first load that works
        do {
            let fresh = try await API.shared.shares(node.id)
            if !rulesKnown {
                rules = await me?.sharing
                rulesKnown = true
            }
            shares = fresh
            loadError = nil
        } catch {
            let text = actionErrorText(error)
            // Nothing loaded yet: said in the sheet, with "Try again"; an alert would leave dimmed switches behind.
            if shares == nil { loadError = text } else { self.error = text }
        }
    }

    private func switchLink(_ on: Bool) {
        if on {
            startLink()
        } else if draft != nil && links.isEmpty {
            withAnimation { draft = nil }
        } else if !links.isEmpty {
            confirmOff = true
        }
    }

    /// The fields of a new link (password, expiry, uploads on folders); only "Create Link" makes and copies it.
    private func startLink() {
        var d = LinkDraft()
        d.expires = lastDay != nil
        d.expiry = defaultExpiry
        withAnimation { draft = d }
    }

    private func createLink() {
        guard let d = draft else { return }
        let need = needs
        creating = true
        Task {
            do {
                let s = try await API.shared.createLink(node.id, password: d.password.isEmpty ? nil : d.password,
                                                        expires: d.expires || need.expiry ? d.expiry : nil,
                                                        canEdit: node.isDir && d.uploads)
                withAnimation { draft = nil }
                await load()
                if let url = API.shared.publicURL(s) { UIPasteboard.general.url = url; announce(String(localized: "Link copied")); withAnimation { copied = s.id } }
            } catch let e as APIError where e.status == 400 {
                // A rule this sheet didn't know about (an older server, or changed meanwhile): the fields it asks for.
                var next = d
                next.problem = errorText(e)
                if next.problem?.localizedCaseInsensitiveContains("expir") == true { next.expires = true }
                withAnimation { draft = next }
                if let fresh = try? await API.shared.me().sharing { rules = fresh } // the footer says the current rules
            } catch {
                self.error = actionErrorText(error)
                // Refused outright: the administrator may have turned links off meanwhile.
                if (error as? APIError)?.status == 403, let fresh = try? await API.shared.me().sharing { rules = fresh }
            }
            creating = false
        }
    }

    private func setCanEdit(_ s: Share, _ on: Bool) {
        update(s.id) { try await API.shared.updateShare(s.id, canEdit: on) }
    }

    private func setPassword(_ s: Share, _ password: String) {
        if !password.isEmpty && password.utf16.count < 4 { error = String(localized: "At least 4 characters"); return }
        update(s.id) { try await API.shared.updateShare(s.id, password: password) }
    }

    private func setExpiry(_ s: Share, _ day: Date?) {
        update(s.id) { try await API.shared.updateShare(s.id, expires: .some(day)) }
    }

    /// Changes one share and puts the server's answer in its place (reloads on failure: the server's state counts).
    private func update(_ id: Int64, _ work: @escaping () async throws -> Share) {
        Task {
            do {
                let fresh = try await work()
                if let i = shares?.firstIndex(where: { $0.id == id }) { shares?[i] = fresh }
            } catch {
                self.error = actionErrorText(error)
                await load()
            }
        }
    }

    private func remove(_ ids: [Int64]) {
        withAnimation { shares?.removeAll { ids.contains($0.id) } }
        Task {
            do {
                for id in ids { try await API.shared.deleteShare(id) }
            } catch {
                self.error = actionErrorText(error)
            }
            await load()
        }
    }
}

/// "Add People or Groups": search the server's people and groups, pick Can view or Can edit, tap to share.
struct AddPeopleView: View {
    @ScaledMetric(relativeTo: .body) private var tileScaled: CGFloat = 36
    private var tile: CGFloat { min(tileScaled, 36 * 1.4) } // the avatars beside them stop at 1.4×
    let node: FileNode
    /// Who already has it (left out of the results).
    let already: Set<String>
    let added: () async -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var sharees = Sharees()
    /// The text the results on screen are for: "No one found" only once the server has answered.
    @State private var answered = ""
    @State private var searchError: String?
    @State private var again = 0
    @State private var canEdit = false
    @State private var busy = false
    @State private var error: String?
    @FocusState private var focused: Bool

    var body: some View {
        Form {
            Section {
                TextField("Name, username or group", text: $query)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .focused($focused)
                Picker("Access", selection: $canEdit) {
                    Text("Can view").tag(false)
                    Text("Can edit").tag(true)
                }
                .segmentedOrMenu()
            }
            .cloudyRows()
            let users = (sharees.users ?? []).filter { !already.contains($0.id) }
            let groups = (sharees.groups ?? []).filter { !already.contains($0.id) }
            if !users.isEmpty || !groups.isEmpty {
                Section {
                    ForEach(users, id: \.id) { u in
                        let name = (u.displayName ?? "").isEmpty ? u.id : u.displayName!
                        Button { share(u.id, group: false) } label: {
                            HStack(spacing: 12) {
                                Avatar(name: name, size: 36, userId: u.id, version: u.avatar)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(shownName(name)).foregroundStyle(Theme.text)
                                    if name != u.id { Text(shownName(u.id)).font(.subheadline).foregroundStyle(Theme.textMuted) }
                                }
                            }
                        }
                    }
                    ForEach(groups, id: \.id) { g in
                        Button { share(g.id, group: true) } label: {
                            HStack(spacing: 12) {
                                Image(systemName: "person.2.fill").font(.subheadline.weight(.semibold)).foregroundStyle(.white)
                                    .frame(width: tile, height: tile).background(Circle().fill(Color(uiColor: .rgb(TileColor.slate))))
                                    .accessibilityHidden(true) // the row says "Group"
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(shownName(g.id)).foregroundStyle(Theme.text)
                                    Text("Group").font(.subheadline).foregroundStyle(Theme.textMuted)
                                }
                            }
                        }
                    }
                }
                .cloudyRows()
                .disabled(busy)
            } else if let searchError {
                Section {
                    Text(searchError).foregroundStyle(CloudyColor.dangerText)
                    Button("Try again") { again += 1 }
                }
                .cloudyRows()
            } else if !answered.isEmpty {
                Section {
                    Text((sharees.users ?? []).isEmpty && (sharees.groups ?? []).isEmpty
                         ? "No one found. Only people and groups on this server can be added." : "Everyone found already has access.")
                        .foregroundStyle(Theme.textMuted)
                }
                .cloudyRows()
            }
        }
        .groupedBackground()
        .navigationTitle("Add People")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { focused = true }
        .task(id: "\(again)|\(query)") {
            let q = query.trimmingCharacters(in: .whitespaces)
            searchError = nil
            answered = "" // "No one found" is only for the text on screen
            guard !q.isEmpty else { sharees = Sharees(); return }
            try? await Task.sleep(nanoseconds: 250_000_000)
            guard !Task.isCancelled else { return }
            do {
                sharees = try await API.shared.sharees(q)
                answered = q
            } catch {
                if Task.isCancelled { return }
                sharees = Sharees()
                searchError = errorText(error)
            }
        }
        .animation(.default, value: sharees.users?.map(\.id))
        .errorAlert($error)
    }

    private func share(_ target: String, group: Bool) {
        busy = true
        Task {
            do {
                try await API.shared.shareWith(node.id, target: target, group: group, canEdit: canEdit)
                await added()
                dismiss()
            } catch {
                self.error = actionErrorText(error)
            }
            busy = false
        }
    }
}
