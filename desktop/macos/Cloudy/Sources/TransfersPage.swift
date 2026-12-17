// Transfers: what goes up and down right now, what waits, what failed (Retry), and what finished today (Clear).
// The engine keeps the list; the page asks for it every second while it is shown.
import SwiftUI

struct TransfersPage: View {
    let model: AppModel
    let account: Account
    @State private var filter = "all"

    var body: some View {
        let a = account
        let x = model.transfers[a.id]
        Page {
            PageHeader(title: "Transfers") {
                Picker("Show", selection: $filter) {
                    Text("All").tag("all")
                    Text(label("Active", x?.active.count)).tag("active")
                    Text(label("Waiting", x?.waiting.count)).tag("waiting")
                    Text(label("Failed", x?.failed.count)).tag("failed")
                    Text("Completed").tag("done")
                }
                .pickerStyle(.segmented).labelsHidden().fixedSize()
                Button { model.send(a.paused ? "resume" : "pause", a.id) } label: {
                    Label(a.paused ? "Resume" : "Pause all", systemImage: a.paused ? "play.fill" : "pause.fill")
                }
            }
            if let x {
                list(a, x)
            } else {
                Card { Text("Loading…").foregroundStyle(Theme.muted) }
            }
        }
        .task(id: a.id) {
            while !Task.isCancelled {
                await model.loadTransfers(a)
                try? await Task.sleep(for: .seconds(1))
            }
        }
    }

    private func label(_ s: String, _ n: Int?) -> String { (n ?? 0) > 0 ? "\(s) \(Fmt.count(n!))" : s }
    private func show(_ k: String) -> Bool { filter == "all" || filter == k }

    @ViewBuilder private func list(_ a: Account, _ x: TransferList) -> some View {
        let empty = !(show("active") && !x.active.isEmpty) && !(show("failed") && !x.failed.isEmpty)
            && !(show("waiting") && x.waiting.count > 0) && !(show("done") && x.done.count > 0)
        if empty {
            Card {
                Text(filter == "failed" ? "Nothing failed." : filter == "waiting" ? "Nothing is waiting."
                     : filter == "done" ? "Nothing was synced today yet."
                     : a.paused ? "Syncing is paused. Transfers start again when you resume."
                     : "Nothing is moving right now. Files going up or down show here.")
                    .foregroundStyle(Theme.muted).frame(maxWidth: .infinity).padding(.vertical, 24)
            }
        } else {
            Card(padding: 0) {
                if show("active") && !x.active.isEmpty {
                    group(icon: "syncing", "Active", "· \(min(x.active.count, x.limit)) of \(x.limit) at a time")
                    ForEach(x.active, id: \.path) { tr in activeRow(a, tr) }
                }
                if show("failed") && !x.failed.isEmpty {
                    group(icon: "failed", "Failed", "· \(Fmt.count(x.failed.count))") {
                        if x.failed.count > 1 { Button("Retry all") { model.send("retryTransfers", a.id) }.buttonStyle(.link) }
                    }
                    ForEach(x.failed, id: \.path) { tr in
                        row(tr, detail: tr.state == "cancelled" ? "Cancelled · waits until you choose Retry"
                            : tr.up ? "Couldn’t upload: \(tr.error ?? "")" : "Couldn’t download: \(tr.error ?? "")",
                            danger: tr.state != "cancelled") {
                            Button { model.send("retryTransfers", a.id, tr.path) } label: { Label("Retry", systemImage: "arrow.counterclockwise") }
                                .controlSize(.small)
                        }
                    }
                }
                if show("waiting") && x.waiting.count > 0 {
                    group(symbol: "clock", "Waiting",
                          "· \(Fmt.plural(x.waiting.count, "{count} file", "{count} files")) · \(Fmt.size(x.waiting.bytes ?? 0))")
                    ForEach(x.waiting.list, id: \.path) { tr in
                        row(tr, detail: "\(Rel.place(tr.path)) · \(Fmt.size(tr.size))") { cancel(a, tr) }
                    }
                    more(x.waiting.count - x.waiting.list.count)
                }
                if show("done") && x.done.count > 0 {
                    group(icon: "synced", "Completed today", "· \(Fmt.count(x.done.count))") {
                        Button("Clear") { model.send("clearCompleted", a.id) }.buttonStyle(.link)
                    }
                    ForEach(x.done.list, id: \.path) { tr in
                        row(tr, detail: "\(Rel.place(tr.path)) · \(Fmt.size(tr.size))") {
                            Text(tr.ended.map { Fmt.clock($0) } ?? "").font(.caption).foregroundStyle(Theme.muted).monospacedDigit()
                                .help(tr.ended.map { Fmt.when($0) } ?? "")
                        }
                    }
                    more(x.done.count - x.done.list.count)
                }
            }
        }
    }

    private func group(icon: String? = nil, symbol: String? = nil, _ title: String, _ extra: String,
                       @ViewBuilder trailing: () -> some View = { EmptyView() }) -> some View {
        HStack(spacing: 6) {
            if let icon { SyncIcon(name: icon, size: 14) }
            if let symbol { Image(systemName: symbol).foregroundStyle(Theme.muted) }
            Text(title).fontWeight(.semibold)
            Text(extra).foregroundStyle(Theme.muted)
            Spacer()
            trailing()
        }
        .font(.callout)
        .padding(.horizontal, 16).padding(.top, 14).padding(.bottom, 6)
    }

    private func direction(_ tr: Transfer) -> some View {
        Label(tr.up ? "Upload" : "Download", systemImage: tr.up ? "arrow.up" : "arrow.down")
            .font(.caption).foregroundStyle(Theme.muted).frame(width: 90, alignment: .leading)
    }

    private func row(_ tr: Transfer, detail: String, danger: Bool = false, @ViewBuilder action: () -> some View) -> some View {
        HStack(spacing: 12) {
            FileIcon(name: Rel.name(tr.path), size: 24)
            VStack(alignment: .leading, spacing: 2) {
                Text(Rel.name(tr.path)).fontWeight(.medium).lineLimit(1).truncationMode(.middle).help(tr.path)
                Text(detail).font(.caption).foregroundStyle(danger ? Theme.danger : Theme.muted).lineLimit(1).help(tr.error ?? "")
            }
            Spacer()
            direction(tr)
            action().frame(minWidth: 60, alignment: .trailing)
        }
        .padding(.horizontal, 16).padding(.vertical, 7)
    }

    private func activeRow(_ a: Account, _ tr: Transfer) -> some View {
        let pct = tr.size > 0 ? min(1, tr.done / tr.size) : 0
        let rate = tr.rate ?? 0
        let line = tr.batch == true ? "Sent with other small files"
            : ["\(Fmt.size(tr.done)) of \(Fmt.size(tr.size))", rate > 0 ? "\(Fmt.size(rate))/s" : nil,
               rate > 0 ? Fmt.timeLeft((tr.size - tr.done) / rate) : nil].compactMap { $0 }.joined(separator: " · ")
        return HStack(spacing: 12) {
            FileIcon(name: Rel.name(tr.path), size: 28)
            VStack(alignment: .leading, spacing: 2) {
                Text(Rel.name(tr.path)).fontWeight(.medium).lineLimit(1).truncationMode(.middle).help(tr.path)
                Text(tr.up ? "Uploading to \(Rel.place(tr.path))" : "Downloading to \(Rel.place(tr.path))")
                    .font(.caption).foregroundStyle(Theme.muted).lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            VStack(alignment: .leading, spacing: 4) {
                if tr.batch != true { Bar(value: pct) }
                Text(line).font(.caption).foregroundStyle(Theme.muted).monospacedDigit().lineLimit(1)
            }
            .frame(width: 240)
            cancel(a, tr).frame(minWidth: 60, alignment: .trailing)
        }
        .padding(.horizontal, 16).padding(.vertical, 8)
    }

    @ViewBuilder private func cancel(_ a: Account, _ tr: Transfer) -> some View {
        if tr.batch != true {
            Button { model.send("cancelTransfer", a.id, tr.path) } label: { Image(systemName: "xmark") }
                .buttonStyle(.borderless).help("Cancel")
                .accessibilityLabel("Cancel \(Rel.name(tr.path))")
        }
    }

    @ViewBuilder private func more(_ n: Int) -> some View {
        if n > 0 {
            Text(Fmt.plural(n, "and {count} more", "and {count} more")).font(.caption).foregroundStyle(Theme.muted)
                .padding(.leading, 52).padding(.vertical, 6)
        }
    }
}
