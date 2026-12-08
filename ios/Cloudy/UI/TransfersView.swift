import SwiftUI

/// More → Transfers (board 12), also opened from Home's Transfers tile: what the app is sending and fetching right now,
/// what waits for its turn, what failed, and what finished. Built on what the app really does:
/// - uploads from the app (`Uploads`: files, photos, scans, imports): progress, cancel, and "Try Again" on a failed one
///   whose copy is still here;
/// - downloads when a file is opened or sent to another app (`Transfers`): progress, cancel, "Try Again";
/// - photo backup and "Available offline" while they run (their own screens hold their settings and details).
/// Nothing can be paused: the uploads and downloads have no pause, only cancel. Uploads made by the "Share to Cloudy"
/// extension run in that extension and are not listed.
struct TransfersView: View {
    enum Side: Hashable { case all, uploads, downloads }

    @Environment(Uploads.self) private var uploads
    @State private var side = Side.all
    private let transfers = Transfers.shared
    private let backup = Backup.shared
    private let offline = Offline.shared

    var body: some View {
        List {
            if !active.isEmpty {
                Section { ForEach(active) { $0 } } header: { header("Active · \(active.count)") }
                    .cloudyRows()
            }
            if !waiting.isEmpty {
                Section { ForEach(waiting) { $0 } } header: { header("Waiting · \(waiting.count)") }
                    .cloudyRows()
            }
            if !failed.isEmpty {
                Section { ForEach(failed) { $0 } } header: { header("Failed · \(failed.count)") }
                    .cloudyRows()
            }
            if !completed.isEmpty {
                Section {
                    ForEach(completed) { f in FinishedRow(item: f) }
                } header: { header("Completed") }
                    .cloudyRows()
            }
        }
        .groupedBackground()
        .overlay {
            if active.isEmpty && waiting.isEmpty && failed.isEmpty && completed.isEmpty {
                ContentUnavailableView {
                    Label("No Transfers", systemImage: "arrow.up.arrow.down")
                } description: {
                    Text(emptyText)
                }
            }
        }
        .pinnedBar {
            Picker("Transfers", selection: $side) {
                Text("All").tag(Side.all)
                Text("Uploads").tag(Side.uploads)
                Text("Downloads").tag(Side.downloads)
            }
            .segmentedOrMenu()
            .controlSize(.large)
            .padding(.horizontal, 20).padding(.vertical, 8)
        }
        .navigationTitle("Transfers")
        .toolbar {
            if !completed.isEmpty {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Clear") {
                        withAnimation { transfers.clearFinished(uploads: side == .all ? nil : side == .uploads) }
                    }
                    .accessibilityLabel(Text("Clear completed transfers"))
                }
            }
        }
        .animation(.default, value: uploads.jobs.map(\.id))
        .animation(.default, value: transfers.downloads.map(\.id))
        .animation(.default, value: transfers.finished.map(\.id))
    }

    private var emptyText: LocalizedStringKey {
        switch side {
        case .all: "Uploads and downloads show up here."
        case .uploads: "Files you upload show up here."
        case .downloads: "Files you open or send to other apps show up here."
        }
    }

    private func header(_ text: LocalizedStringKey) -> some View {
        Text(text).textCase(nil).font(.subheadline).foregroundStyle(Theme.textMuted)
    }

    private var showsUploads: Bool { side != .downloads }
    private var showsDownloads: Bool { side != .uploads }

    // MARK: Rows

    private var active: [TransferRow] {
        var rows: [TransferRow] = []
        if showsUploads, backup.running { rows.append(.backup) }
        if showsUploads {
            rows += uploads.jobs.filter { $0.error == nil && !$0.waiting }.map { .upload($0) }
        }
        if showsDownloads {
            rows += transfers.downloads.filter { $0.error == nil }.map { .download($0) }
            if let n = offline.downloading { rows.append(.offline(n)) }
        }
        return rows
    }

    private var waiting: [TransferRow] {
        guard showsUploads else { return [] }
        return uploads.jobs.filter { $0.error == nil && $0.waiting }.map { .upload($0) }
    }

    private var failed: [TransferRow] {
        var rows: [TransferRow] = []
        if showsUploads { rows += uploads.jobs.filter { $0.error != nil }.map { .upload($0) } }
        if showsDownloads { rows += transfers.downloads.filter { $0.error != nil }.map { .download($0) } }
        return rows
    }

    private var completed: [Transfers.Finished] {
        switch side {
        case .all: transfers.finished
        case .uploads: transfers.finished.filter(\.upload)
        case .downloads: transfers.finished.filter { !$0.upload }
        }
    }
}

/// One row of Active, Waiting or Failed.
private enum TransferRow: View, Identifiable {
    case upload(Uploads.Job)
    case download(Transfers.Download)
    case backup
    case offline(FileNode)

    var id: String {
        switch self {
        case .upload(let j): "u-\(j.id)"
        case .download(let d): "d-\(d.id)"
        case .backup: "backup"
        case .offline(let n): "o-\(n.id)"
        }
    }

    var body: some View {
        switch self {
        case .upload(let job): UploadTransferRow(job: job)
        case .download(let d): DownloadTransferRow(download: d)
        case .backup: BackupTransferRow()
        case .offline(let n): OfflineTransferRow(node: n)
        }
    }
}

/// The parts every transfer row has: the file's icon, its name, a state line, an optional bar and a line under it,
/// and a round button at the end.
private struct TransferLayout<Icon: View, Trailing: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let name: String
    let state: Text
    var stateColor: Color = Theme.textMuted
    var fraction: Double?
    /// A bar without a known end (a folder's ZIP, the library being looked at).
    var busy = false
    var detail: Text?
    @ViewBuilder let icon: Icon
    @ViewBuilder let trailing: Trailing

    var body: some View {
        HStack(spacing: 14) {
            icon
            VStack(alignment: .leading, spacing: 3) {
                Text(name).foregroundStyle(Theme.text).lineLimit(typeSize.isAccessibilitySize ? 3 : 1).truncationMode(.middle)
                state.font(.subheadline).foregroundStyle(stateColor).lineLimit(3)
                if let fraction {
                    ProgressView(value: fraction)
                        .tint(CloudyColor.primary)
                        .animation(.linear(duration: 0.3), value: fraction)
                        .padding(.vertical, 3)
                } else if busy {
                    ProgressView(value: 0).tint(CloudyColor.primary).overlay { IndeterminateBar() }
                        .padding(.vertical, 3)
                }
                if let detail { detail.font(.subheadline).monospacedDigit().foregroundStyle(Theme.textMuted) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            trailing
        }
        .padding(.vertical, 4)
    }
}

/// A sliver that runs along the track while the end is unknown.
private struct IndeterminateBar: View {
    @State private var moving = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        GeometryReader { geo in
            Capsule().fill(CloudyColor.primary)
                .frame(width: geo.size.width * 0.3)
                .offset(x: moving ? geo.size.width * 0.7 : 0)
                .opacity(reduceMotion ? 0.5 : 1)
        }
        .clipShape(Capsule())
        .onAppear {
            guard !reduceMotion else { return }
            withAnimation(.easeInOut(duration: 1).repeatForever(autoreverses: true)) { moving = true }
        }
        .accessibilityHidden(true)
    }
}

/// The round button at a row's end (board 12): ✕ to stop or clear, ↻ to try again.
private struct RoundButton: View {
    let symbol: String
    let label: LocalizedStringKey
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.footnote.weight(.bold))
                .foregroundStyle(CloudyColor.primary)
                .frame(width: 32, height: 32)
                .background(Theme.fill, in: Circle())
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .accessibilityLabel(Text(label))
    }
}

private func fileIcon(_ name: String, mime: String? = nil) -> some View {
    TypeTile(node: FileNode(id: 0, name: name, isDir: false, mime: mime ?? Transfers.mime(for: name)), thumbnail: false)
}

private struct UploadTransferRow: View {
    let job: Uploads.Job
    @Environment(Uploads.self) private var uploads

    var body: some View {
        if let error = job.error {
            TransferLayout(name: job.name, state: Text(error), stateColor: CloudyColor.dangerText,
                           detail: job.size > 0 ? Text(formatSize(job.size)) : nil) {
                fileIcon(job.name)
            } trailing: {
                HStack(spacing: 0) {
                    if job.canRetry { RoundButton(symbol: "arrow.clockwise", label: "Try Again") { uploads.retry(job.id) } }
                    RoundButton(symbol: "xmark", label: "Dismiss") { uploads.dismiss(job.id) }
                }
            }
        } else if job.waiting {
            TransferLayout(name: job.name, state: Text("Waiting"),
                           detail: job.size > 0 ? Text(formatSize(job.size)) : nil) {
                fileIcon(job.name)
            } trailing: {
                RoundButton(symbol: "xmark", label: "Cancel upload") { uploads.dismiss(job.id) }
            }
        } else {
            let total = job.total > 0 ? job.total : job.size
            TransferLayout(name: job.name, state: Text("Uploading · \(percent(job.fraction))"), fraction: job.fraction,
                           detail: total > 0 ? Text("\(formatSize(job.sent)) of \(formatSize(total))") : nil) {
                fileIcon(job.name)
            } trailing: {
                RoundButton(symbol: "xmark", label: "Cancel upload") { uploads.dismiss(job.id) }
            }
        }
    }
}

private struct DownloadTransferRow: View {
    let download: Transfers.Download

    var body: some View {
        let d = download
        let name = d.node.isDir ? d.node.name + ".zip" : d.node.name
        if let error = d.error {
            TransferLayout(name: name, state: Text(error), stateColor: CloudyColor.dangerText) {
                TypeTile(node: d.node)
            } trailing: {
                HStack(spacing: 0) {
                    RoundButton(symbol: "arrow.clockwise", label: "Try Again") { Transfers.shared.retry(d.id) }
                    RoundButton(symbol: "xmark", label: "Dismiss") { Transfers.shared.cancel(d.id) }
                }
            }
        } else {
            // The request's counters are read twice a second while the row shows (they are not observable).
            TimelineView(.periodic(from: .now, by: 0.5)) { _ in
                let fraction = d.fraction
                TransferLayout(name: name,
                               state: fraction.map { Text("Downloading · \(percent($0))") } ?? Text("Downloading"),
                               fraction: fraction, busy: fraction == nil,
                               detail: d.expected > 0 ? Text("\(formatSize(d.received)) of \(formatSize(d.expected))")
                                   : d.received > 0 ? Text(formatSize(d.received)) : nil) {
                    TypeTile(node: d.node)
                } trailing: {
                    RoundButton(symbol: "xmark", label: "Cancel download") { Transfers.shared.cancel(d.id) }
                }
            }
        }
    }
}

/// Photo backup while it runs: how far it is, and the way to its screen (switching it off lives there).
private struct BackupTransferRow: View {
    private let backup = Backup.shared

    var body: some View {
        NavigationLink(value: Route.backup) {
            let p = backup.progress
            let fraction = p.flatMap { $0.total > 0 ? Double($0.index - 1) / Double($0.total) : nil }
            TransferLayout(name: String(localized: "Camera Backup"),
                           state: p.map { Text("Uploading \($0.index) of \($0.total)") } ?? Text("Looking for new photos"),
                           fraction: fraction, busy: fraction == nil) {
                SymbolTile(symbol: "camera.fill", color: Theme.TileColor.blue)
            } trailing: {
                EmptyView()
            }
        }
    }
}

/// "Available offline" fetching a new version of a kept file.
private struct OfflineTransferRow: View {
    let node: FileNode

    var body: some View {
        TimelineView(.periodic(from: .now, by: 0.5)) { _ in
            let task = Offline.shared.downloadingTask
            let received = task?.countOfBytesReceived ?? 0
            let expected = max(task?.countOfBytesExpectedToReceive ?? 0, node.bytes)
            let fraction = expected > 0 ? min(1, Double(received) / Double(expected)) : nil
            NavigationLink(value: Route.offline) {
                TransferLayout(name: node.name, state: Text("Saving for offline use"), fraction: fraction, busy: fraction == nil,
                               detail: expected > 0 ? Text("\(formatSize(received)) of \(formatSize(expected))") : nil) {
                    TypeTile(node: node)
                } trailing: {
                    EmptyView()
                }
            }
        }
    }
}

private struct FinishedRow: View {
    let item: Transfers.Finished

    /// Today only the time ("10:24 AM": "Today, 10:24 AM" took a second line), else the day ("Yesterday", "Jan 12").
    private func when(_ d: Date) -> String {
        Calendar.current.isDateInToday(d) ? d.formatted(date: .omitted, time: .shortened) : formatDay(d)
    }

    var body: some View {
        TransferLayout(name: item.name,
                       state: Text(verbatim: [formatSize(item.bytes),
                                              item.upload ? String(localized: "Uploaded") : String(localized: "Downloaded"),
                                              when(item.at)].joined(separator: " · "))) {
            TypeTile(node: item.node, thumbnail: item.nodeId != nil)
        } trailing: {
            Image(systemName: "checkmark.circle")
                .font(.title2)
                .foregroundStyle(CloudyColor.successText)
                .frame(width: 44, height: 44)
                .accessibilityLabel(Text("Done"))
        }
    }
}

/// A white symbol on a coloured rounded square, the size of a file icon (Camera Backup's row).
private struct SymbolTile: View {
    let symbol: String
    let color: Color
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

    var body: some View {
        let side = 40 * min(scale, 1.4)
        Image(systemName: symbol)
            .font(.system(size: side * 0.45, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: side, height: side)
            .background(color, in: RoundedRectangle(cornerRadius: side * 0.22, style: .continuous))
            .accessibilityHidden(true)
    }
}

private func percent(_ f: Double) -> String {
    (max(0, min(1, f))).formatted(.percent.precision(.fractionLength(0)))
}

// MARK: - Summary

/// Transfers in a few words, with how many are under way (Home's tile, More's row).
enum TransferSummary {
    @MainActor static func current() -> StatusLine {
        let up = Uploads.shared.jobs
        let downs = Transfers.shared.downloads
        let running = up.filter { $0.error == nil }.count + downs.filter { $0.error == nil }.count
            + (Backup.shared.running ? 1 : 0) + (Offline.shared.downloading != nil ? 1 : 0)
        if running > 0 { return StatusLine(text: String(localized: "\(running) active")) }
        let failed = up.filter { $0.error != nil }.count + downs.filter { $0.error != nil }.count
        if failed > 0 { return StatusLine(text: String(localized: "\(failed) failed"), tone: .warning) }
        return StatusLine(text: String(localized: "None active"))
    }
}
