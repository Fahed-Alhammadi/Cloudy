// Accounts: one card per account (picture, folder, storage, pause, sign out), and "Add account".
import AppKit
import SwiftUI
import UniformTypeIdentifiers

struct AccountsPage: View {
    let model: AppModel

    var body: some View {
        let accounts = model.state?.accounts ?? []
        Page {
            PageHeader(title: "Accounts", subtitle: "Each account syncs its own folder. They can be on the same server or different ones.") {
                Button { model.adding = true } label: { Label("Add account", systemImage: "person.badge.plus") }
                    .buttonStyle(.borderedProminent)
            }
            ForEach(accounts) { a in AccountCard(model: model, account: a, shown: a.id == model.account?.id, many: accounts.count > 1) }
            Label {
                Text("**Signing out stops syncing; the files on this computer stay where they are.** Nothing on the server changes, and this computer is removed from the account’s signed-in devices.")
            } icon: { Image(systemName: "info.circle") }
                .font(.callout).foregroundStyle(Theme.muted)
        }
    }
}

struct AccountCard: View {
    let model: AppModel
    let account: Account
    let shown: Bool
    let many: Bool
    @State private var picture: PendingPicture?

    var body: some View {
        let a = account
        let sum = model.numbers[a.id]?.value?.summary
        Card(padding: 20) {
            HStack(spacing: 14) {
                PictureButton(account: a) { choosePicture() } remove: { Task { await removePicture() } }
                VStack(alignment: .leading, spacing: 2) {
                    Text(a.label).font(.title3.weight(.semibold)).lineLimit(1)
                    Text("\(a.user) · \(a.host)").foregroundStyle(Theme.muted).lineLimit(1)
                }
                Spacer()
                if shown && many { Chip(text: "Shown in this window") }
                chip
            }
            Grid(alignment: .leading, horizontalSpacing: 24, verticalSpacing: 8) {
                GridRow { label("Sync folder"); Text(a.folder.map { model.tilde($0) } ?? "—").font(.callout.monospaced()).lineLimit(1).truncationMode(.middle) }
                GridRow { label("On this computer"); Text(sum.map { "\(Fmt.size($0.bytes)) · \(Fmt.plural($0.files, "{count} file", "{count} files"))" } ?? "—") }
                GridRow {
                    label("Storage on the server")
                    Text(a.storage.map { s in s.quota.map { "\(Fmt.size(s.used)) of \(Fmt.size($0))" } ?? "\(Fmt.size(s.used)) used" } ?? "—")
                }
                GridRow { label("This computer"); Text(model.state?.computer ?? "") }
            }
            .font(.callout)
            .padding(.vertical, 16)
            Divider().padding(.bottom, 12)
            HStack(spacing: 8) {
                if shown || !many {
                    if a.folder != nil { Button { model.send("openFolder", a.id) } label: { Label("Open folder", systemImage: "folder") } }
                } else {
                    Button { model.go(.overview, account: a.id) } label: { Label("Show this account", systemImage: "arrow.left.arrow.right") }
                }
                if a.configured { PauseButton(model: model, account: a) }
                if !a.signedIn { Button("Sign in again") { model.go(.overview, account: a.id) } }
                Spacer()
                Button { model.send("logout", a.id) } label: { Label("Sign out…", systemImage: "rectangle.portrait.and.arrow.right") }
                    .buttonStyle(.borderless).foregroundStyle(Theme.danger)
            }
            .controlSize(.small)
        }
        .task(id: a.id) { if a.configured { await model.loadNumbers(a) } }
        .sheet(item: $picture) { p in PictureSheet(model: model, account: a, picture: p) }
    }

    private func label(_ s: String) -> some View { Text(s).foregroundStyle(Theme.muted) }

    @ViewBuilder private var chip: some View {
        let a = account
        if !a.signedIn { Chip(text: "Signed out", tone: .danger, symbol: "exclamationmark.circle") }
        else if !a.configured { Chip(text: "Not set up yet") }
        else if a.paused { Chip(text: "Paused", symbol: "pause.fill") }
        else {
            switch a.tone {
            case .ok: Chip(text: "Up to date", tone: .success, symbol: "checkmark.circle")
            case .busy: Chip(text: "Syncing", tone: .info, symbol: "arrow.clockwise")
            case .bad: Chip(text: a.statusText, tone: .danger, symbol: "exclamationmark.triangle")
            default: Chip(text: a.statusText, tone: .warning, symbol: "exclamationmark.triangle")
            }
        }
    }

    /// Picks a picture and crops it to the middle square (at most 512 pixels, on white, JPEG, no metadata).
    private func choosePicture() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.jpeg, .png, .webP, .gif, .bmp, .heic]
        panel.allowsMultipleSelection = false
        guard panel.runModal() == .OK, let url = panel.url else { return }
        guard let p = PendingPicture.load(url) else {
            showError("This picture can’t be opened. Choose a JPEG, PNG or WebP picture.")
            return
        }
        picture = p
    }

    private func removePicture() async {
        let alert = NSAlert()
        alert.messageText = "Remove your profile picture?"
        alert.informativeText = "Your initials are shown instead, everywhere you use Cloudy."
        alert.addButton(withTitle: "Remove")
        alert.addButton(withTitle: "Cancel")
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        do { if let e = model.errorOf(try await model.call("removeAvatar", account.id)) { showError(e) } } catch { showError(error.localizedDescription) }
    }
}

struct PictureButton: View {
    let account: Account
    let choose: @MainActor () -> Void
    let remove: @MainActor () -> Void
    var body: some View {
        let label = account.avatar != nil ? "Change or remove the profile picture of \(account.label)" : "Add a profile picture for \(account.label)"
        Button {
            // A SwiftUI Menu would flatten the picture into a plain label: a real pop-up menu keeps it.
            let menu = NSMenu()
            menu.addItem(ClosureItem(title: "Choose a new picture…") { choose() })
            if account.avatar != nil { menu.addItem(ClosureItem(title: "Remove picture") { remove() }) }
            menu.popUp(positioning: nil, at: NSEvent.mouseLocation, in: nil)
        } label: {
            ZStack(alignment: .bottomTrailing) {
                Avatar(account: account, size: 56)
                if account.signedIn {
                    Image(systemName: "camera.fill").font(.system(size: 10)).foregroundStyle(.white)
                        .frame(width: 20, height: 20).background(Theme.primaryButton, in: Circle())
                        .overlay(Circle().strokeBorder(Theme.surface, lineWidth: 2))
                }
            }
        }
        .buttonStyle(.plain).fixedSize()
        .disabled(!account.signedIn)
        .help(label)
        .accessibilityLabel(label)
    }
}

struct PendingPicture: Identifiable {
    let id = UUID()
    let image: NSImage
    let jpeg: Data

    static func load(_ url: URL) -> PendingPicture? {
        guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
              // Upright (the picture's own orientation applied), at most 2048 pixels before cropping.
              let full = CGImageSourceCreateThumbnailAtIndex(src, 0, [
                  kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                  kCGImageSourceThumbnailMaxPixelSize: 2048,
              ] as CFDictionary) else { return nil }
        let side = min(full.width, full.height)
        let out = min(512, side)
        guard let crop = full.cropping(to: CGRect(x: (full.width - side) / 2, y: (full.height - side) / 2, width: side, height: side)),
              let ctx = CGContext(data: nil, width: out, height: out, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
        ctx.fill(CGRect(x: 0, y: 0, width: out, height: out))
        ctx.interpolationQuality = .high
        ctx.draw(crop, in: CGRect(x: 0, y: 0, width: out, height: out))
        guard let square = ctx.makeImage() else { return nil }
        let rep = NSBitmapImageRep(cgImage: square)
        guard let data = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.9]), data.count <= 1 << 20 else { return nil }
        return PendingPicture(image: NSImage(cgImage: square, size: NSSize(width: out, height: out)), jpeg: data)
    }
}

struct PictureSheet: View {
    let model: AppModel
    let account: Account
    let picture: PendingPicture
    @Environment(\.dismiss) private var dismiss
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        VStack(spacing: 14) {
            Text("New profile picture").font(.title2.weight(.semibold))
            Image(nsImage: picture.image).resizable().frame(width: 180, height: 180).clipShape(Circle())
                .accessibilityLabel("Preview of the new picture")
            Text("Shown on the web, in the phone apps and to the people you share with.").font(.callout).foregroundStyle(Theme.muted)
            if let error { Text(error).foregroundStyle(Theme.danger) }
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
                Button("Save") { Task { await save() } }.keyboardShortcut(.defaultAction).disabled(busy)
            }
        }
        .padding(24)
        .frame(width: 400)
    }

    private func save() async {
        busy = true
        defer { busy = false }
        do {
            if let e = model.errorOf(try await model.call("setAvatar", account.id, picture.jpeg.base64EncodedString())) { error = e } else { dismiss() }
        } catch { self.error = error.localizedDescription }
    }
}
