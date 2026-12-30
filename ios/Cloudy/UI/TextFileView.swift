import SwiftUI

/// Views and edits a text file; Save uploads the new content (the server keeps the old one as a version).
struct TextFileView: View {
    let node: FileNode
    /// False in a read-only share: the file is shown, not edited (Save would get a 403).
    var canEdit = true
    /// What the server says about saving, once it has answered: a file opened from a folder that was showing its saved
    /// copy came with `canEdit: false` and stayed "read-only" after the connection was back.
    @State private var allowed: Bool?
    private var editable: Bool { allowed ?? canEdit }
    /// Whether the file may be renamed, moved or deleted: the owner, or someone with edit access to its folder. (Access to
    /// the file alone lets its text be saved, not this.) Known once the server has answered.
    @State private var changeable = false
    @Environment(\.dismiss) private var dismiss
    @State private var notedOpen = false
    @State private var text = ""
    @State private var saved: String?
    @State private var loadError: String?
    @State private var error: String?
    @State private var saving = false
    @State private var confirmDiscard = false
    /// Not UTF-8 (e.g. an old Windows file): shown read-only, since saving would change every special character.
    @State private var readOnly = false
    @State private var actions = FileActions()
    @State private var saves = 0 // haptic when a save went through
    /// The version the text was read from: sent with Save, so a newer save by someone else is not replaced unseen.
    @State private var etag: String?
    @State private var changedElsewhere = false
    /// The server can't be reached and the file is kept offline: the saved copy is shown, read-only.
    @State private var offlineCopy = false

    private var dirty: Bool { saved != nil && text != saved }

    var body: some View {
        Group {
            if saved != nil && (readOnly || !editable || offlineCopy) {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        Group {
                            if offlineCopy {
                                Label("Offline: showing the saved copy", systemImage: "wifi.slash")
                            } else if !editable {
                                Label("Shared with you as read-only", systemImage: "lock")
                            } else {
                                Label("This file isn't UTF-8 text, so it can only be viewed here.", systemImage: "lock")
                            }
                        }
                        .font(.footnote).foregroundStyle(Theme.textMuted)
                        Text(text).font(.system(.body, design: .monospaced)).textSelection(.enabled)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding()
                    .glassPanel(shadow: false)
                    .padding(12)
                }
            } else if saved != nil {
                TextEditor(text: $text)
                    .font(.system(.body, design: .monospaced))
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .scrollContentBackground(.hidden)
                    .padding(.horizontal, 8)
                    .clipShape(RoundedRectangle(cornerRadius: CloudyRadius.panel, style: .continuous))
                    .glassPanel(shadow: false)
                    .padding([.horizontal, .bottom], 12)
            } else if let loadError {
                ErrorState(message: loadError) { Task { await load() } }
            } else {
                ProgressView()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background { Backdrop() }
        .navigationTitle(shownName(node.name))
        .navigationBarTitleDisplayMode(.inline)
        // A focus screen: the tab bar steps aside for the text and the keyboard.
        .toolbar(.hidden, for: .tabBar)
        // With unsaved changes Back (and the swipe back) gives way to Cancel, which asks before discarding.
        .navigationBarBackButtonHidden(dirty)
        .toolbar {
            if dirty {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { confirmDiscard = true }
                }
            }
            // Save is the screen's confirming action (drawn prominent since iOS 26); the file's menu is a plain button.
            if saving {
                ToolbarItem(placement: .confirmationAction) { ProgressView() }
            } else if dirty {
                ToolbarItem(placement: .confirmationAction) { Button("Save") { save() }.bold() }
            } else {
                ToolbarItem(placement: .primaryAction) {
                    Menu { actions.menu(for: node, inEditor: true) } label: { Label("Actions", systemImage: "ellipsis") }
                }
            }
        }
        .confirmationDialog("Discard changes?", isPresented: $confirmDiscard, titleVisibility: .visible) {
            Button("Discard", role: .destructive) { dismiss() }
        }
        .alert("This file was changed", isPresented: $changedElsewhere) {
            Button("Overwrite", role: .destructive) { save(overwrite: true) }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Someone else saved “\(isolated(node.name))” after you opened it. Overwriting replaces their changes; the server keeps their version as an older version.")
        }
        .task {
            // No rename, move or delete in a read-only share, nor while the saved copy is showing (set again when
            // this screen comes back from one of its sheets).
            let modify = changeable && !offlineCopy
            actions.canModify = { _ in modify }
            actions.offline = offlineCopy
            // Deleted from its own menu: the file is in the trash now, so leave the editor.
            actions.changed = { if actions.gone.contains(node.id) { dismiss() } }
            // Once per opening (this task runs again after each sheet): the file goes to the top of Recent.
            if !notedOpen { notedOpen = true; API.shared.noteOpened(node.id) }
            await load()
        }
        .fileActions(actions)
        #if DEBUG
        .onReceive(NotificationCenter.default.publisher(for: .tour)) { note in
            guard case .type(let s) = note.object as? Screenshots.Step else { return }
            Task { for ch in s { text.append(ch); try? await Task.sleep(nanoseconds: 40_000_000) } }
        }
        #endif
        .errorAlert($error)
        .sensoryFeedback(.success, trigger: saves)
    }

    private func load() async {
        // Loaded once; the saved copy shown for want of a connection gives way to the server's when it answers.
        guard saved == nil || offlineCopy else { return }
        do {
            // Read before the text (the listing this screen came from may be old): if the file changes between the
            // two requests, Save asks; the other order would overwrite that change.
            let listing = try? await API.shared.node(node.id)
            let current = listing?.node.etag
            let (t, utf8) = try await API.shared.downloadText(node.id)
            etag = current ?? node.etag
            text = t
            saved = t
            readOnly = !utf8
            offlineCopy = false
            if let listing { allowed = listing.canEdit }
            actions.offline = false
            loadError = nil
            var modify = listing?.perm == "owner"
            if let listing, !modify, listing.canEdit, let folder = listing.node.parentId {
                modify = (try? await API.shared.node(folder))?.canEdit == true
            }
            changeable = modify
            actions.canModify = { _ in modify }
        } catch {
            // No connection: a file kept offline opens from its saved copy, to read.
            if offlineCopy { return } // still no connection: the saved copy stays
            if serverUnreachable(error), let kept = await Offline.shared.savedText(node.id) {
                text = kept.text
                saved = kept.text
                readOnly = !kept.utf8
                offlineCopy = true
                actions.canModify = { _ in false } // nor while the saved copy is showing
                actions.offline = true
                loadError = nil
            } else {
                loadError = actionErrorText(error) // a file deleted meanwhile: says so, and the list it came from reloads
            }
        }
    }

    private func save(overwrite: Bool = false) {
        saving = true
        let content = text
        Task {
            do {
                let stored = try await API.shared.saveText(node.id, content, etag: overwrite ? nil : etag)
                etag = stored.etag
                saved = content
                // A file kept offline gets the saved text at once (without a connection it used to open the version
                // before this edit until the next sync).
                Task.detached { await Offline.shared.savedEdit(stored, Data(content.utf8)) }
                saves += 1
            } catch let e as APIError where e.status == 412 {
                changedElsewhere = true
            } catch {
                self.error = errorText(error)
            }
            saving = false
        }
    }
}
