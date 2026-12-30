import SwiftUI
import AVFoundation
import PhotosUI
import VisionKit

/// The round "+" at the bottom of a folder, like Android's floating button, and the "Add to …" sheet it opens (board
/// 08) with everything it starts: the file importer, the photo picker, the document scanner, and the prompts for a
/// new folder or a new text file. The pickers are the system's own: none of them needs a permission first.
struct AddMenu: ViewModifier {
    /// The folder new things go to.
    let folder: Int64
    /// Its name, for the sheet's title ("Add to Files").
    let place: String
    let actions: FileActions
    /// False while the screen can't add (files are being selected, a read-only share): the button shrinks away.
    let shows: Bool
    /// False in a read-only share or offline: the button stays, dimmed (the line above the files says why).
    let enabled: Bool

    @Environment(Uploads.self) private var uploads
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var lift: CGFloat = 0 // how far the "+" still is from its place after the bottom bar came or went
    @State private var bottomInset: CGFloat?
    @State private var newFolder = false
    @State private var newText = false
    @State private var newName = ""
    @State private var openText: FileNode?
    @State private var photoItems: [PhotosPickerItem] = []
    @State private var showPhotos = false
    @State private var importing = false
    @State private var scanning = false
    @State private var scannedPDF: URL? // a scan waiting for its name
    @State private var namingScan = false
    @State private var scanError: Error? // the document camera failed: said once it is gone
    @State private var cameraDenied = false
    @Environment(\.openURL) private var openURL
    @State private var choosing = false
    /// What was picked in the sheet: started once the sheet is gone (a picker can't open while it is still closing).
    @State private var picked: AddChoice?

    func body(content: Content) -> some View {
        content
            // The button shrinks away while files are being selected, and the last rows scroll clear of it.
            .contentMargins(.bottom, shows ? 72 : 0, for: .scrollContent)
            .overlay(alignment: .bottomTrailing) {
                ZStack {
                    if shows {
                        button.padding(.horizontal, 20).padding(.bottom, 16)
                            .transition(reduceMotion ? .opacity : .scale(scale: 0.3).combined(with: .opacity))
                    }
                }
                .offset(y: lift)
                .animation(.snappy(duration: 0.25), value: shows)
            }
            // The tab bar returns in one step after coming back from the text editor (which hides it), and the "+" above it
            // jumped along. It now starts where it was and glides to its new place.
            .onGeometryChange(for: CGFloat.self) { $0.safeAreaInsets.bottom } action: { new in
                defer { bottomInset = new }
                // Only steps the size of the tab bar: the keyboard changes this inset too, and that move is already animated.
                guard let old = bottomInset, abs(new - old) > 1, abs(new - old) < 100, !reduceMotion else { return }
                lift = new - old
                DispatchQueue.main.async { withAnimation(.snappy(duration: 0.3)) { lift = 0 } }
            }
            .sheet(isPresented: $choosing, onDismiss: startPicked) {
                AddSheet(place: place) { choice in
                    picked = choice
                    choosing = false
                }
            }
            .onChange(of: actions.wantsAdd) { if shows && enabled { choosing = true } }
            #if DEBUG
            .onReceive(NotificationCenter.default.publisher(for: .tour)) { note in
                if case .add = note.object as? Screenshots.Step { choosing = true }
            }
            #endif
            .textPrompt("New folder", isPresented: $newFolder, text: $newName, action: "Create") { name in
                actions.run { _ = try await API.shared.mkdir(folder, name) }
            }
            .textPrompt("New text file", isPresented: $newText, text: $newName, action: "Create") { name in
                // Same rule as the web and Android: an extension is 1 to 10 characters after the last dot, no spaces.
                var base = name
                while base.hasSuffix(".") { base.removeLast() }
                let file = base.range(of: #"\.[^.\s]{1,10}$"#, options: .regularExpression) != nil ? base : base + ".txt"
                actions.run { openText = try await API.shared.createTextFile(folder, file) }
            }
            .navigationDestination(item: $openText) { TextFileView(node: $0) }
            .photosPicker(isPresented: $showPhotos, selection: $photoItems, matching: .any(of: [.images, .videos]))
            .onChange(of: photoItems) { _, items in
                guard !items.isEmpty else { return }
                photoItems = []
                let owner = uploads.owner
                Task { await uploadPhotos(items, owner) }
            }
            .fileImporter(isPresented: $importing, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
                switch result {
                case .success(let urls): uploadFiles(urls)
                case .failure(let error): actions.error = errorText(error)
                }
            }
            .fullScreenCover(isPresented: $scanning, onDismiss: {
                // Ask for a name once the camera is gone (an alert can't show while the cover is dismissing).
                if let failure = scanError {
                    scanError = nil
                    if noCamera { cameraDenied = true } else { actions.error = errorText(failure) }
                }
                guard scannedPDF != nil else { return }
                newName = String(localized: "Scan \(scanStamp.string(from: Date()))")
                namingScan = true
            }) {
                DocumentScanner { result in
                    switch result {
                    case .pdf(let url): scannedPDF = url
                    case .failed(let error): scanError = error
                    case .cancelled: break
                    }
                    scanning = false
                }
                .ignoresSafeArea()
            }
            .textPrompt("Save scan as PDF", isPresented: $namingScan, text: $newName, action: "Upload") { name in
                guard let pdf = scannedPDF else { return }
                scannedPDF = nil
                uploads.start(pdf, name: name.lowercased().hasSuffix(".pdf") ? name : name + ".pdf", parentId: folder)
            }
            .alert("Cloudy can't use the camera", isPresented: $cameraDenied) {
                Button("Open Settings") { if let u = URL(string: UIApplication.openSettingsURLString) { openURL(u) } }
                Button("OK", role: .cancel) {}
            } message: {
                Text("Turn on Camera for Cloudy in the Settings app to scan documents. Photos & Videos can add pictures you already took.")
            }
            .onChange(of: namingScan) { _, open in
                // Cancelled: drop the scan (Upload clears scannedPDF before the alert closes).
                if !open, let pdf = scannedPDF { try? FileManager.default.removeItem(at: pdf.deletingLastPathComponent()); scannedPDF = nil }
            }
    }

    private func startPicked() {
        guard let choice = picked else { return }
        picked = nil
        switch choice {
        case .files: importing = true
        case .photos: showPhotos = true
        case .scan: if noCamera { cameraDenied = true } else { scanning = true }
        case .folder: newName = ""; newFolder = true
        case .text: newName = ""; newText = true
        }
    }

    /// The person said no to the camera (or this iPhone doesn't allow it). Before iOS has asked this is false: the
    /// document camera itself brings up the question.
    private var noCamera: Bool { [.denied, .restricted].contains(AVCaptureDevice.authorizationStatus(for: .video)) }

    private var button: some View {
        Button { choosing = true } label: {
            Image(systemName: "plus")
                .font(.system(size: 24, weight: .semibold))
                .foregroundStyle(.white)
                .frame(width: 58, height: 58)
                .background {
                    Circle().fill(enabled ? AnyShapeStyle(buttonBlue) : AnyShapeStyle(Color(.systemGray)))
                        .overlay { Circle().strokeBorder(LinearGradient(colors: [.white.opacity(0.36), .clear], startPoint: .top, endPoint: .center), lineWidth: 1) }
                }
                .shadow(color: .black.opacity(enabled ? 0.22 : 0), radius: 8, y: 4)
                .contentShape(Circle())
        }
        .buttonStyle(PressDip())
        .disabled(!enabled)
        .accessibilityLabel(Text("Add"))
    }

    /// A photo that comes from iCloud first takes a while: also when Cloudy is left meanwhile, for as long as iOS allows.
    private func uploadPhotos(_ items: [PhotosPickerItem], _ owner: Uploads.Owner?) async {
        await BackgroundTime.hold("pick") { await readPhotos(items, owner) }
    }

    private func readPhotos(_ items: [PhotosPickerItem], _ owner: Uploads.Owner?) async {
        let stamp = fileStamp.string(from: Date())
        var unread = 0
        for (i, item) in items.enumerated() {
            do {
                guard let picked = try await item.loadTransferable(type: PickedFile.self) else { unread += 1; continue }
                let ext = picked.url.pathExtension.isEmpty ? (item.supportedContentTypes.first?.preferredFilenameExtension ?? "jpg") : picked.url.pathExtension
                // The photo's own name, as Camera Backup and Android keep it. A temporary or unnamed copy (an id as its
                // name) gets the date instead; a name taken in the folder becomes "name (2)" on the server.
                let own = picked.url.deletingPathExtension().lastPathComponent
                let anonymous = own.isEmpty || UUID(uuidString: own) != nil || own.hasPrefix(".")
                let name = anonymous ? "IMG_\(stamp)" + (items.count > 1 ? "_\(i + 1)" : "") + ".\(ext.lowercased())" : picked.url.lastPathComponent
                uploads.start(picked.url, name: name, parentId: folder, owner: owner)
            } catch {
                actions.error = errorText(error)
            }
        }
        if unread > 0 {
            actions.error = unread == 1 ? String(localized: "1 item couldn't be read and was not uploaded.")
                : String(localized: "\(unread) items couldn't be read and were not uploaded.")
        }
    }

    /// Copies each picked file into tmp first (the picked URL is only readable for a while), off the main thread:
    /// copying a large video from iCloud Drive or a USB drive takes seconds and froze the screen.
    private func uploadFiles(_ urls: [URL]) {
        let folder = folder, owner = uploads.owner
        Task {
            await BackgroundTime.hold("pick") { await copyFiles(urls, to: folder, owner) }
        }
    }

    private func copyFiles(_ urls: [URL], to folder: Int64, _ owner: Uploads.Owner?) async {
        for url in urls {
            do {
                let copy = try await Task.detached(priority: .userInitiated) { () throws -> URL in
                    let scoped = url.startAccessingSecurityScopedResource()
                    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                    let copy = FileCache.uploadCopyURL(url.lastPathComponent)
                    try FileManager.default.copyItem(at: url, to: copy)
                    return copy
                }.value
                uploads.start(copy, name: url.lastPathComponent, parentId: folder, owner: owner)
            } catch {
                actions.error = errorText(error)
            }
        }
    }
}

extension View {
    /// The round "+" and its add flows for `folder`; see `AddMenu`.
    func addMenu(to folder: Int64, place: String, actions: FileActions, shows: Bool, enabled: Bool) -> some View {
        modifier(AddMenu(folder: folder, place: place, actions: actions, shows: shows, enabled: enabled))
    }
}

enum AddChoice { case files, photos, scan, folder, text }

/// "Add to Files" (board 08): what can be added, as two groups of rows with tinted icons. Sized to its rows; when
/// they don't fit (accessibility text sizes) the rows scroll and the sheet can be pulled up to full height.
struct AddSheet: View {
    /// The row tiles grow with the text size (HIG: Dynamic Type).
    @ScaledMetric(relativeTo: .body) private var tile: CGFloat = 36
    let place: String
    let pick: (AddChoice) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var height: CGFloat = 460

    var body: some View {
        ScrollView {
            content
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .background(Theme.sheet.ignoresSafeArea())
        .presentationDetents(typeSize.isAccessibilitySize ? [.height(height), .large] : [.height(height)])
        .presentationDragIndicator(.visible)
    }

    private var content: some View {
        VStack(spacing: 16) {
            ZStack {
                Text("Add to \(isolated(place))").font(.headline).foregroundStyle(Theme.text).lineLimit(1).padding(.horizontal, 56)
                HStack {
                    Button { dismiss() } label: {
                        Image(systemName: "xmark").font(.body.weight(.semibold)).foregroundStyle(Theme.text)
                            .frame(width: 44, height: 44)
                            .background(Circle().fill(Theme.cell))
                    }
                    .accessibilityLabel(Text("Close"))
                    Spacer()
                }
            }
            card {
                row(.files, "Upload Files", "square.and.arrow.up", detail: "From Files, iCloud Drive or other apps")
                line
                row(.photos, "Photos & Videos", "photo.on.rectangle")
                line
                let canScan = VNDocumentCameraViewController.isSupported
                row(.scan, "Scan Document", "doc.viewfinder", detail: canScan ? nil : "This device can't scan documents")
                    .disabled(!canScan)
            }
            card {
                row(.folder, "New Folder", "folder.badge.plus")
                line
                row(.text, "New Text File", "doc.badge.plus")
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 16)
        .padding(.bottom, 8)
    }

    private func card<Rows: View>(@ViewBuilder _ rows: () -> Rows) -> some View {
        VStack(spacing: 0) { rows() }
            .background(Theme.cell, in: RoundedRectangle(cornerRadius: CloudyRadius.panel, style: .continuous))
    }

    private var line: some View {
        Rectangle().fill(Theme.separator).frame(height: 0.5).padding(.leading, 68)
    }

    private func row(_ choice: AddChoice, _ title: LocalizedStringKey, _ symbol: String, detail: LocalizedStringKey? = nil) -> some View {
        Button { pick(choice) } label: {
            HStack(spacing: 16) {
                Image(systemName: symbol).font(.body.weight(.medium)).foregroundStyle(Color.accentColor)
                    .frame(width: tile, height: tile)
                    .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(CloudyColor.selected))
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).foregroundStyle(Theme.text)
                    if let detail { Text(detail).font(.subheadline).foregroundStyle(Theme.textMuted) }
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 16)
            .frame(minHeight: 60)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// An upload on its way: its name, a progress bar or the error, and ✕ to stop it or clear it from the list.
struct UploadRow: View {
    let job: Uploads.Job
    @Environment(Uploads.self) private var uploads
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: job.error == nil ? "arrow.up.circle" : "exclamationmark.circle")
                .font(.title2).foregroundStyle(job.error == nil ? Color.accentColor : CloudyColor.dangerText).frame(width: 32)
                .accessibilityHidden(true)
            // Name and state are read as one ("Report.pdf, Uploading, 45 percent"), the ✕ stays its own button.
            VStack(alignment: .leading, spacing: 4) {
                Text(shownName(job.name)).lineLimit(typeSize.isAccessibilitySize ? 3 : 1).truncationMode(.middle) // keeps the extension
                if let error = job.error {
                    Text(error).font(.caption).foregroundStyle(CloudyColor.dangerText)
                } else {
                    // Progress arrives a chunk at a time; gliding between the steps reads as steady progress.
                    ProgressView(value: job.fraction).animation(.linear(duration: 0.3), value: job.fraction)
                        .accessibilityLabel(Text("Uploading"))
                }
            }
            .accessibilityElement(children: .combine)
            // Stops a running upload, or clears a failed one from the list.
            Button { uploads.dismiss(job.id) } label: {
                Image(systemName: "xmark").foregroundStyle(Theme.textMuted).frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(job.error == nil ? Text("Cancel upload") : Text("Dismiss"))
        }
    }
}

/// Pressed look for the round "+" button: it dips a little under the finger.
struct PressDip: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed && !UIAccessibility.isReduceMotionEnabled ? 0.92 : 1)
            .brightness(configuration.isPressed ? -0.06 : 0)
            .animation(.snappy(duration: 0.18), value: configuration.isPressed)
    }
}
