import SwiftUI
import PhotosUI
import VisionKit

/// The round "+" at the bottom of a folder (and of Home, for the top folder), like Android's floating button, with
/// everything it starts: the photo picker, the file importer, the document scanner, and the prompts for a new folder
/// or a new text file. One place, so a folder's screen and Home add things in exactly the same way.
struct AddMenu: ViewModifier {
    /// The folder new things go to.
    let folder: Int64
    let actions: FileActions
    /// False while the screen can't add (files are being selected, a read-only share): the button shrinks away.
    let shows: Bool
    /// Home opens a folder it has just made (through its own navigation path); a folder's own screen shows the new
    /// one in its list.
    var onNewFolder: ((FileNode) -> Void)? = nil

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
            .textPrompt("New folder", isPresented: $newFolder, text: $newName, action: "Create") { name in
                actions.run {
                    let made = try await API.shared.mkdir(folder, name)
                    onNewFolder?(made)
                }
            }
            .textPrompt("New text file", isPresented: $newText, text: $newName, action: "Create") { name in
                let file = name.contains(".") ? name : name + ".txt"
                actions.run { openText = try await API.shared.createTextFile(folder, file) }
            }
            .navigationDestination(item: $openText) { TextFileView(node: $0) }
            .photosPicker(isPresented: $showPhotos, selection: $photoItems, matching: .any(of: [.images, .videos]))
            .onChange(of: photoItems) { _, items in
                guard !items.isEmpty else { return }
                photoItems = []
                Task { await uploadPhotos(items) }
            }
            .fileImporter(isPresented: $importing, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
                if case .success(let urls) = result { uploadFiles(urls) }
            }
            .fullScreenCover(isPresented: $scanning, onDismiss: {
                // Ask for a name once the camera is gone (an alert can't show while the cover is dismissing).
                guard scannedPDF != nil else { return }
                newName = String(localized: "Scan \(scanStamp.string(from: Date()))")
                namingScan = true
            }) {
                DocumentScanner { pdf in
                    scannedPDF = pdf
                    scanning = false
                }
                .ignoresSafeArea()
            }
            .textPrompt("Save scan as PDF", isPresented: $namingScan, text: $newName, action: "Upload") { name in
                guard let pdf = scannedPDF else { return }
                scannedPDF = nil
                uploads.start(pdf, name: name.lowercased().hasSuffix(".pdf") ? name : name + ".pdf", parentId: folder)
            }
            .onChange(of: namingScan) { _, open in
                // Cancelled: drop the scan (Upload clears scannedPDF before the alert closes).
                if !open, let pdf = scannedPDF { try? FileManager.default.removeItem(at: pdf); scannedPDF = nil }
            }
    }

    private var button: some View {
        Menu {
            Button { showPhotos = true } label: { Label("Upload photos or videos", systemImage: "photo.on.rectangle") }
            Button { importing = true } label: { Label("Upload files", systemImage: "doc.badge.plus") }
            if VNDocumentCameraViewController.isSupported {
                Button { scanning = true } label: { Label("Scan document", systemImage: "doc.viewfinder") }
            }
            Divider()
            Button { newName = ""; newFolder = true } label: { Label("New folder", systemImage: "folder.badge.plus") }
            Button { newName = ""; newText = true } label: { Label("New text file", systemImage: "doc.plaintext") }
        } label: {
            Image(systemName: "plus")
                .font(.system(size: 24, weight: .semibold))
                .foregroundStyle(.white)
                .frame(width: 58, height: 58)
                .background(Circle().fill(Color.solidAccent))
                .shadow(color: .black.opacity(0.22), radius: 8, y: 4)
                .contentShape(Circle())
        }
        .buttonStyle(PressDip())
        .accessibilityLabel(Text("Add"))
    }

    private func uploadPhotos(_ items: [PhotosPickerItem]) async {
        let stamp = fileStamp.string(from: Date())
        for (i, item) in items.enumerated() {
            do {
                guard let picked = try await item.loadTransferable(type: PickedFile.self) else { continue }
                let ext = picked.url.pathExtension.isEmpty ? (item.supportedContentTypes.first?.preferredFilenameExtension ?? "jpg") : picked.url.pathExtension
                let name = "IMG_\(stamp)" + (items.count > 1 ? "_\(i + 1)" : "") + ".\(ext.lowercased())"
                uploads.start(picked.url, name: name, parentId: folder)
            } catch {
                actions.error = errorText(error)
            }
        }
    }

    /// Copies each picked file into tmp first (the picked URL is only readable for a while), off the main thread:
    /// copying a large video from iCloud Drive or a USB drive takes seconds and froze the screen.
    private func uploadFiles(_ urls: [URL]) {
        let folder = folder
        Task {
            for url in urls {
                do {
                    let copy = try await Task.detached(priority: .userInitiated) { () throws -> URL in
                        let scoped = url.startAccessingSecurityScopedResource()
                        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                        let copy = FileCache.tempURL(url.lastPathComponent)
                        try FileManager.default.copyItem(at: url, to: copy)
                        return copy
                    }.value
                    uploads.start(copy, name: url.lastPathComponent, parentId: folder)
                } catch {
                    actions.error = errorText(error)
                }
            }
        }
    }
}

extension View {
    /// The round "+" and its add flows for `folder`; see `AddMenu`.
    func addMenu(to folder: Int64, actions: FileActions, shows: Bool, onNewFolder: ((FileNode) -> Void)? = nil) -> some View {
        modifier(AddMenu(folder: folder, actions: actions, shows: shows, onNewFolder: onNewFolder))
    }
}

/// An upload on its way: its name, a progress bar or the error, and ✕ to stop it or clear it from the list.
struct UploadRow: View {
    let job: Uploads.Job
    @Environment(Uploads.self) private var uploads

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: job.error == nil ? "arrow.up.circle" : "exclamationmark.circle")
                .font(.title2).foregroundStyle(job.error == nil ? Color.accentColor : .red).frame(width: 32)
            VStack(alignment: .leading, spacing: 4) {
                Text(job.name).lineLimit(1)
                if let error = job.error {
                    Text(error).font(.caption).foregroundStyle(.red)
                } else {
                    // Progress arrives a chunk at a time; gliding between the steps reads as steady progress.
                    ProgressView(value: job.fraction).animation(.linear(duration: 0.3), value: job.fraction)
                }
            }
            // Stops a running upload, or clears a failed one from the list.
            Button { uploads.dismiss(job.id) } label: {
                Image(systemName: "xmark").foregroundStyle(.secondary).frame(width: 44, height: 44).contentShape(Rectangle())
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
            .scaleEffect(configuration.isPressed ? 0.92 : 1)
            .brightness(configuration.isPressed ? -0.06 : 0)
            .animation(.snappy(duration: 0.18), value: configuration.isPressed)
    }
}
