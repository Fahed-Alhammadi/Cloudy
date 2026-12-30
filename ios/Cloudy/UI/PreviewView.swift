import SwiftUI
import QuickLook
import UniformTypeIdentifiers

/// The file viewer (board 09): Quick Look shows the file (pictures, video, audio, PDF, office documents) under
/// Cloudy's own bar: back, the name with its date, and ⋯ for the file's actions sheet. Sharing and sending open on top
/// of the viewer; rename, move, copy and delete close it first and happen on the screen underneath.
struct PreviewView: View {
    let preview: FileActions.Preview
    let actions: FileActions
    @Environment(\.dismiss) private var dismiss
    @State private var showActions = false
    /// What the actions sheet asked for, started once it is gone.
    @State private var next: FileActionsSheet.Choice?
    @State private var sharing: FileNode?
    @State private var sending: ShareItem?
    @State private var favorite: Bool

    init(preview: FileActions.Preview, actions: FileActions) {
        self.preview = preview
        self.actions = actions
        _favorite = State(initialValue: preview.node.isFavorite)
    }

    private var node: FileNode { preview.node }

    var body: some View {
        NavigationStack {
            QuickLookView(url: preview.url)
                .ignoresSafeArea(edges: .bottom)
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    if isTextType(node) && !isText(node) {
                        Text("Text files over 2 MB can only be viewed here, not edited.")
                            .font(.footnote).foregroundStyle(Theme.textMuted).multilineTextAlignment(.center)
                            .frame(maxWidth: .infinity).padding(8).background(.bar)
                    }
                }
                // Quick Look's own ground (white / black), so the bar and the file sit on one colour.
                .background(Color(uiColor: .systemBackground).ignoresSafeArea())
                // A swipe down from the top edge of the file closes the viewer, like a sheet. Only this strip and the
                // title take it: on the file itself the drag scrolls a PDF or moves a zoomed picture.
                .overlay(alignment: .top) {
                    Color.clear.frame(height: 28).contentShape(Rectangle()).gesture(closeSwipe)
                }
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        Button { dismiss() } label: { Image(systemName: "chevron.backward").fontWeight(.semibold) }
                            .accessibilityLabel(Text("Back"))
                    }
                    ToolbarItem(placement: .principal) {
                        VStack(spacing: 1) {
                            Text(shownName(node.name)).font(.headline).foregroundStyle(Theme.text).lineLimit(1).truncationMode(.middle)
                            if let d = node.modified {
                                Text(formatDate(d)).font(.caption).foregroundStyle(Theme.textMuted)
                            }
                        }
                        .accessibilityElement(children: .combine)
                        .contentShape(Rectangle())
                        .gesture(closeSwipe)
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Button { showActions = true } label: { Image(systemName: "ellipsis") }
                            .accessibilityLabel(Text("Actions for \(isolated(node.name))"))
                    }
                }
        }
        .accessibilityAction(.escape) { dismiss() } // VoiceOver's two-finger scrub
        .sheet(isPresented: $showActions, onDismiss: startNext) {
            FileActionsSheet(node: node, actions: actions, favorite: favorite) { choice in
                next = choice
                showActions = false
            }
        }
        // Not while closing: then the message is the screen's underneath (`FileActionsModifier`), and only one may show it.
        .errorAlert(Binding(get: { actions.previewing?.id == preview.id ? actions.error : nil }, set: { actions.error = $0 }))
        .sheet(item: $sharing) { ShareSheetView(node: $0) }
        .sheet(item: $sending) { ActivityView(items: $0.items).presentationDetents([.medium, .large]) }
        #if DEBUG
        .onReceive(NotificationCenter.default.publisher(for: .tour)) { note in
            if case .actions = note.object as? Screenshots.Step { showActions = true }
        }
        #endif
    }

    private var closeSwipe: some Gesture {
        DragGesture(minimumDistance: 20).onEnded { drag in
            if drag.translation.height > 80, abs(drag.translation.width) < drag.translation.height { dismiss() }
        }
    }

    private func startNext() {
        guard let choice = next else { return }
        next = nil
        switch choice {
        case .share: sharing = node
        case .send: sending = ShareItem(items: [preview.url])
        case .offline(let on): actions.setOffline(node, on)
        case .favorite(let on):
            favorite = on
            actions.setFavorite(node, on) { favorite = !on }
        case .rename:
            leave { actions.renameText = node.name; actions.renaming = node }
        case .move(let copy):
            leave { actions.transferring = FileActions.Transfer(nodes: [node], copy: copy) }
        case .leaveShare:
            leave { actions.leaving = node }
        case .delete:
            leave { actions.trash([node]) }
        }
    }

    /// Closes the viewer, then runs `then` on the screen underneath (its sheets and alerts can't open over the viewer).
    private func leave(_ then: @escaping () -> Void) {
        actions.afterPreview = then
        dismiss()
    }
}

/// The file's actions as a sheet (board 09): the file at the top (picture or icon, name, "JPEG image · 4.8 MB"), then
/// Share Link, Manage Access and Send a Copy; Download (keep on this iPhone) and Add to Favorites; Rename, Move, Copy;
/// Leave Share and Delete. Share Link and Manage Access say how it is shared now. What the person may not do with this
/// file stays listed, dimmed, with the reason under it.
struct FileActionsSheet: View {
    /// The row icons grow with the text size (HIG: Dynamic Type).
    @ScaledMetric(relativeTo: .title3) private var iconWidth: CGFloat = 26
    enum Choice { case share, send, offline(Bool), favorite(Bool), rename, move(copy: Bool), leaveShare, delete }

    let node: FileNode
    let actions: FileActions
    let favorite: Bool
    let pick: (Choice) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var shares: [Share]?

    var body: some View {
        let owner = actions.isOwner(node)
        let modify = actions.canModify(node)
        let why: LocalizedStringKey? = modify ? nil : actions.cannotModify(node)
        ScrollView {
            VStack(spacing: 16) {
                header
                group {
                    row(.share, "Share Link", "link", detail: owner ? linkDetail : "Only the owner can share this", enabled: owner)
                    line
                    row(.share, "Manage Access", "person.badge.plus", detail: owner ? accessDetail : "Only the owner can share this", enabled: owner)
                    line
                    row(.send, "Send a Copy", "square.and.arrow.up")
                }
                group {
                    let pinned = Offline.shared.isPinned(node.id)
                    row(.offline(!pinned), pinned ? "Remove Offline Copy" : "Make Available Offline",
                        pinned ? "xmark.circle" : "arrow.down.circle",
                        detail: pinned ? "Kept on this iPhone" : "Keep a copy on this iPhone")
                    line
                    row(.favorite(!favorite), favorite ? "Remove from Favorites" : "Add to Favorites", favorite ? "star.slash" : "star")
                }
                group {
                    row(.rename, "Rename", "pencil", detail: why, enabled: modify)
                    line
                    row(.move(copy: false), "Move", "folder", detail: why, enabled: modify)
                    line
                    row(.move(copy: true), "Copy", "doc.on.doc")
                }
                group {
                    if node.shareId != nil {
                        let own = node.shareType == "user"
                        row(.leaveShare, "Leave Share", "rectangle.portrait.and.arrow.right",
                            detail: own ? nil : "Shared with a group you're in", tint: CloudyColor.dangerText, enabled: own)
                        line
                    }
                    row(.delete, "Delete", "trash", detail: why, tint: CloudyColor.dangerText, enabled: modify)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 20)
            .padding(.bottom, 16)
        }
        .background(Theme.sheet.ignoresSafeArea())
        .solidSurface()
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .task {
            guard owner else { return }
            shares = try? await API.shared.shares(node.id)
        }
    }

    private var header: some View {
        HStack(spacing: 14) {
            TypeTile(node: node, size: 48)
            VStack(alignment: .leading, spacing: 2) {
                Text(shownName(node.name)).font(.headline).foregroundStyle(Theme.text).lineLimit(2)
                Text(kindAndSize).font(.subheadline).foregroundStyle(Theme.textMuted)
            }
            Spacer(minLength: 8)
            Button { dismiss() } label: {
                Image(systemName: "xmark").font(.body.weight(.semibold)).foregroundStyle(Theme.text)
                    .frame(width: 44, height: 44)
                    .background(Circle().fill(Theme.cell))
            }
            .accessibilityLabel(Text("Close"))
        }
        .padding(.horizontal, 4)
    }

    /// "JPEG image · 4.8 MB".
    private var kindAndSize: String {
        let kind = UTType(filenameExtension: node.ext)?.localizedDescription ?? node.ext.uppercased()
        return [kind, formatSize(node.bytes)].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    private var linkDetail: LocalizedStringKey? {
        guard let shares else { return nil }
        let links = shares.filter(\.isLink)
        if links.isEmpty { return "No link yet" }
        return links.contains { $0.hasPassword == true } ? "Anyone with the link and password" : "Anyone with the link"
    }

    private var accessDetail: LocalizedStringKey? {
        guard let shares else { return nil }
        let people = shares.filter { !$0.isLink }
        guard let first = people.first else { return "Only you" }
        let name = first.type == "group" ? (first.shareWith ?? "") : first.who
        return people.count == 1 ? "Shared with \(isolated(name))" : "Shared with \(isolated(name)) and \(people.count - 1) more"
    }

    private func group<Rows: View>(@ViewBuilder _ rows: () -> Rows) -> some View {
        VStack(spacing: 0) { rows() }
            .background(Theme.cell, in: RoundedRectangle(cornerRadius: CloudyRadius.panel, style: .continuous))
    }

    private var line: some View {
        Rectangle().fill(Theme.separator).frame(height: 0.5).padding(.leading, 56)
    }

    private func row(_ choice: Choice, _ title: LocalizedStringKey, _ symbol: String, detail: LocalizedStringKey? = nil,
                     tint: Color = Color.accentColor, enabled: Bool = true) -> some View {
        Button { pick(choice) } label: {
            HStack(spacing: 14) {
                Image(systemName: symbol).font(.title3).foregroundStyle(tint).frame(width: iconWidth)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).foregroundStyle(tint == Color.accentColor ? Theme.text : tint)
                    if let detail { Text(detail).font(.subheadline).foregroundStyle(Theme.textMuted).lineLimit(typeSize.isAccessibilitySize ? nil : 2) }
                }
                Spacer(minLength: 8)
                Image(systemName: "chevron.forward").font(.footnote.weight(.semibold)).foregroundStyle(Theme.textSubtle)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .frame(minHeight: 56)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!enabled) // the plain style dims it
    }
}

/// Quick Look inside a SwiftUI screen: just the file, without Quick Look's own bars (Cloudy's bar is above it).
struct QuickLookView: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context: Context) -> QLPreviewController {
        let controller = QLPreviewController()
        controller.dataSource = context.coordinator
        return controller
    }

    func updateUIViewController(_ controller: QLPreviewController, context: Context) {
        if context.coordinator.url != url {
            context.coordinator.url = url
            controller.reloadData()
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(url: url) }

    final class Coordinator: NSObject, QLPreviewControllerDataSource {
        var url: URL
        init(url: URL) { self.url = url }
        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
        func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem { Item(url) }
    }

    /// Quick Look writes the title on its own page for a file it can't show: by itself it takes the file's name as it is.
    private final class Item: NSObject, QLPreviewItem {
        let previewItemURL: URL?
        let previewItemTitle: String?
        init(_ url: URL) {
            previewItemURL = url
            previewItemTitle = shownName(url.lastPathComponent)
        }
    }
}
