import SwiftUI

/// The Photos tab (board 05): every picture and video in the account, newest first by the date taken (`GET
/// /api/photos`, server 2.6+), three to a row under a heading per day. These are files on the server: nothing here
/// asks for this iPhone's photo library (that is Camera Backup's switch alone).
struct PhotosTab: View {
    @Binding var path: [Route]

    var body: some View {
        NavigationStack(path: $path) {
            PhotosView().withRoutes()
        }
    }
}

private struct PhotosView: View {
    @Environment(Session.self) private var session
    @State private var items: [PhotoItem]?
    @State private var days: [Day] = []
    @State private var next: String?
    @State private var total: Int?
    @State private var loadError: String?
    /// The server has no `/api/photos` (before 2.6).
    @State private var unsupported = false
    @State private var loadingMore = false
    /// Why the next page did not come.
    @State private var moreError: String?
    @State private var reload: Task<Void, Never>?
    @State private var actions = FileActions()
    private let backup = Backup.shared

    struct Day: Identifiable {
        var id: Date { start }
        let start: Date
        var items: [PhotoItem]
    }

    private let columns = Array(repeating: GridItem(.flexible(), spacing: 4), count: 3)

    /// The days without what was just deleted or moved (`actions.gone`): tiles leave at once, not when every delete is
    /// done.
    private var visibleDays: [Day] {
        days.compactMap { day in
            let left = day.items.filter { !actions.gone.contains($0.node.id) }
            return left.isEmpty ? nil : Day(start: day.start, items: left)
        }
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                summary
                    .padding(.horizontal, 20)
                    .padding(.bottom, 8)
                ForEach(visibleDays) { day in
                    HStack(alignment: .firstTextBaseline) {
                        Text(formatDay(day.start)).font(.title2.bold()).foregroundStyle(Theme.text)
                            .accessibilityAddTraits(.isHeader)
                        Spacer()
                        Text(formatItems(day.items.count)).font(.subheadline).foregroundStyle(Theme.textMuted)
                    }
                    .padding(.horizontal, 20)
                    .padding(.top, 20).padding(.bottom, 12)
                    LazyVGrid(columns: columns, spacing: 4) {
                        ForEach(Array(day.items.enumerated()), id: \.element.id) { i, item in
                            PhotoTile(item: item, actions: actions, corners: corners(i, of: day.items.count))
                        }
                    }
                    .padding(.horizontal, 16)
                }
                if next != nil, let moreError {
                    VStack(spacing: 8) {
                        Text(moreError).font(.subheadline).foregroundStyle(Theme.textMuted).multilineTextAlignment(.center)
                        Button("Try again") { self.moreError = nil } // the spinner comes back and asks again
                    }
                    .frame(maxWidth: .infinity)
                    .padding(24)
                } else if next != nil {
                    ProgressView()
                        .frame(maxWidth: .infinity)
                        .padding(24)
                        .task(id: next) { await loadMore() }
                }
            }
            .padding(.bottom, 12)
        }
        .background { Backdrop() }
        .refreshProblem(items == nil ? nil : loadError)
        .overlay {
            if unsupported {
                ContentUnavailableView("Photos needs a newer server", systemImage: "photo.on.rectangle",
                                       description: Text("Update your Cloudy server to see all your pictures and videos here.").foregroundStyle(Theme.textMuted))
            } else if let loadError, items == nil {
                ErrorState(message: loadError) { Task { await load() } }
            } else if items == nil {
                ProgressView()
            } else if items?.isEmpty == true {
                ContentUnavailableView("No photos yet", systemImage: "photo.on.rectangle",
                                       description: Text("Pictures and videos in your files show up here. Turn on Camera Backup in More to add the ones on this iPhone.").foregroundStyle(Theme.textMuted))
            }
        }
        .navigationTitle("Photos")
        .toolbar {
            if !actions.selecting {
                ToolbarItem(placement: .topBarTrailing) { Button("Select") { actions.startSelecting() }.disabled(items?.isEmpty != false) }
            }
        }
        .refreshable { await load() }
        .task {
            actions.changed = { await load() }
            actions.canModify = { $0.owner == nil || $0.owner == Session.shared.user?.id }
            if items == nil { await load() }
        }
        .onLiveChangeWhileVisible { scheduleReload() }
        .fileActions(actions)
        .selectionMode(actions, items: (items ?? []).map(\.node).filter { !actions.gone.contains($0.id) }, canModify: actions.canModify)
    }

    /// The day's pictures as one rounded block: only the pictures at its corners are cut (a mask over a long day would
    /// be drawn as a whole at every scroll).
    private func corners(_ i: Int, of count: Int) -> RectangleCornerRadii {
        let r = CloudyRadius.panel, lastRow = (count - 1) / 3 * 3
        return RectangleCornerRadii(topLeading: i == 0 ? r : 0, bottomLeading: i == lastRow ? r : 0,
                                    bottomTrailing: i == count - 1 || (i == lastRow - 1 && count % 3 != 0) ? r : 0,
                                    topTrailing: i == min(2, count - 1) ? r : 0)
    }

    /// "1,302 items · Backing up 428 of 892" under the title.
    @ViewBuilder
    private var summary: some View {
        let parts = [total.map(formatItems), backingUp].compactMap { $0 }
        if !parts.isEmpty {
            HStack(spacing: 6) {
                if backingUp != nil {
                    Image(systemName: "arrow.triangle.2.circlepath.circle.fill").foregroundStyle(Color.accentColor)
                        .accessibilityHidden(true)
                }
                Text(parts.joined(separator: " · ")).monospacedDigit()
            }
            .font(.subheadline)
            .foregroundStyle(Theme.textMuted)
            .accessibilityElement(children: .combine)
        }
    }

    private var backingUp: String? {
        guard backup.settings.enabled, backup.running, let p = backup.progress, p.total > 0 else { return nil }
        return String(localized: "Backing up \(p.index) of \(p.total)")
    }

    // MARK: Loading

    private func scheduleReload() {
        reload?.cancel()
        reload = Task {
            try? await Task.sleep(for: .milliseconds(600))
            if !Task.isCancelled { await load() }
        }
    }

    /// The first page again, as long as what is on screen (up to the server's 500): a change elsewhere doesn't cut
    /// the timeline short while it is being looked at.
    private func load() async {
        let me = session.user?.knownId
        let confirmed = actions.confirmed
        do {
            let page = try await API.shared.photos(limit: min(500, max(200, items?.count ?? 0)))
            if let me, me != session.user?.knownId { return } // signed out meanwhile (account not known yet at the start: keep it)
            actions.forget(confirmed)
            show(page.items, next: page.next)
            total = page.months.map { $0.reduce(0) { $0 + $1.count } } ?? total
            loadError = nil
            moreError = nil
            unsupported = false
        } catch is CancellationError {
        } catch let e as URLError where e.code == .cancelled {
        } catch let e as APIError where e.status == 404 && e.said {
            unsupported = true
        } catch {
            loadError = errorText(error)
        }
    }

    private func loadMore() async {
        guard let cursor = next, !loadingMore else { return }
        loadingMore = true
        defer { loadingMore = false }
        do {
            let page = try await API.shared.photos(after: cursor)
            guard cursor == next else { return } // reloaded meanwhile
            let known = Set((items ?? []).map(\.id))
            show((items ?? []) + page.items.filter { !known.contains($0.id) }, next: page.next)
        } catch is CancellationError {
        } catch let e as URLError where e.code == .cancelled { // scrolled away: it asks again when it is back
        } catch {
            moreError = errorText(error)
        }
    }

    private func show(_ list: [PhotoItem], next: String?) {
        items = list
        self.next = next
        let calendar = Calendar.current
        var grouped: [Day] = []
        for item in list where !actions.gone.contains(item.id) {
            let start = calendar.startOfDay(for: item.date ?? .distantPast)
            if grouped.last?.start == start { grouped[grouped.count - 1].items.append(item) }
            else { grouped.append(Day(start: start, items: [item])) }
        }
        days = grouped
    }
}

/// One square of the timeline: the server's thumbnail (pictures), else the type's icon; a video's length when known.
private struct PhotoTile: View {
    let item: PhotoItem
    let actions: FileActions
    let corners: RectangleCornerRadii
    @State private var image: UIImage?
    private var serverThumbs: Bool { Session.shared.user?.thumbnails == true }

    var body: some View {
        let node = item.node
        let selected = actions.selection.contains(node.id)
        Button {
            if actions.selecting {
                if selected { actions.selection.remove(node.id) } else { actions.selection.insert(node.id) }
            } else {
                actions.open(node)
            }
        } label: {
            Theme.fill
                .aspectRatio(1, contentMode: .fit)
                .overlay {
                    if let image {
                        Image(uiImage: image).resizable().scaledToFill().transition(.opacity)
                    } else {
                        Image(fileKind(node).asset).resizable().scaledToFit().frame(width: 40, height: 40)
                    }
                }
                .clipShape(UnevenRoundedRectangle(cornerRadii: corners, style: .continuous))
                .overlay(alignment: .bottomTrailing) {
                    if let length = videoLength {
                        Text(length)
                            .font(.caption.weight(.semibold).monospacedDigit())
                            .foregroundStyle(.white)
                            .shadow(color: .black.opacity(0.6), radius: 2)
                            .padding(6)
                    }
                }
                .overlay(alignment: .topTrailing) {
                    if actions.selecting {
                        Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                            .font(.title3)
                            .foregroundStyle(Color.white, selected ? Color.solidAccent : Color.black.opacity(0.25))
                            .padding(6)
                    }
                }
                .opacity(actions.selecting && !selected ? 0.75 : 1)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .contextMenu { if !actions.selecting { actions.menu(for: node) } }
        .accessibilityLabel(Text(shownName(node.name)))
        .accessibilityValue(videoLength.map { Text("Video, \($0)") } ?? Text(verbatim: ""))
        .accessibilityAddTraits(selected ? .isSelected : [])
        .task(id: "\(node.id)|\(node.etag ?? "")|\(serverThumbs)") {
            guard Thumbnails.supports(node, server: serverThumbs) else { return }
            let loaded = await Thumbnails.shared.image(for: node, server: serverThumbs)
            withAnimation(.easeOut(duration: 0.2)) { image = loaded }
        }
    }

    /// "0:42", "1:05:10": only when the server read the video's length.
    private var videoLength: String? {
        guard (item.node.mime ?? "").hasPrefix("video/"), let d = item.duration, d > 0 else { return nil }
        let s = Int(d.rounded())
        return s >= 3600 ? String(format: "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60) : String(format: "%d:%02d", s / 60, s % 60)
    }
}
