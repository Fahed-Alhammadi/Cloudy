import SwiftUI

/// Search filters, the same as Android's TypeFilter.
enum TypeFilter: CaseIterable, Hashable {
    case all, folders, images, videos, audio, documents

    var label: LocalizedStringKey {
        switch self {
        case .all: "All"
        case .folders: "Folders"
        case .images: "Images"
        case .videos: "Videos"
        case .audio: "Audio"
        case .documents: "Docs" // "Documents" is cut short ("Docu…") as the sixth segment of an iPhone's filter bar
        }
    }

    func matches(_ n: FileNode) -> Bool {
        let mime = n.mime ?? ""
        switch self {
        case .all: return true
        case .folders: return n.isDir
        case .images: return mime.hasPrefix("image/")
        case .videos: return mime.hasPrefix("video/")
        case .audio: return mime.hasPrefix("audio/")
        case .documents:
            return !n.isDir && mime.range(of: "pdf|^text/|json|xml|msword|officedocument|opendocument|rtf|presentation|spreadsheet",
                                          options: .regularExpression) != nil
        }
    }
}

extension View {
    /// The search field under the screen's title, always shown, with its type filters (All, Folders, Images…) while
    /// it is in use. It searches all files, not one folder (Home and the Files tab's top folder carry it).
    func searchField(_ query: Binding<String>, filter: Binding<TypeFilter>, prompt: LocalizedStringKey) -> some View {
        searchable(text: query, placement: .navigationBarDrawer(displayMode: .always), prompt: Text(prompt))
            .searchScopes(filter, activation: .onSearchPresentation) {
                ForEach(TypeFilter.allCases, id: \.self) { Text($0.label).tag($0) }
            }
    }
}

/// What a search found: a list with each file's folder under its name, and the same actions and multi-select as
/// every other list. Shown over Home and over the Files tab's top folder while their search field has text.
struct SearchResults: View {
    let query: String
    let filter: TypeFilter
    @State private var results: [FileNode]?
    @State private var searchError: String?
    /// What is being searched for now. `actions.changed` is set once and keeps the view as it was then, with the
    /// text of that moment; state is read fresh, so it asks again for the right text.
    @State private var asked = ""
    @State private var actions = FileActions()

    var body: some View {
        List(shown, selection: actions.ticked) { node in
            FileRow(node: node, actions: actions, subtitle: place(node))
        }
        .environment(\.editMode, .constant(actions.selecting ? .active : .inactive))
        .overlay {
            if text.isEmpty {
                ContentUnavailableView("Search all files", systemImage: "magnifyingglass",
                                       description: Text("Find files and folders by name, in your own files and in what is shared with you.").foregroundStyle(Theme.textMuted))
            } else if results == nil {
                ProgressView()
            } else if let searchError, shown.isEmpty {
                ErrorState(message: searchError) { Task { await search(text, debounce: false) } }
            } else if shown.isEmpty {
                ContentUnavailableView.search(text: query).foregroundStyle(Theme.text, Theme.textMuted)
            }
        }
        .groupedBackground()
        .task(id: query) {
            asked = text
            await search(text)
        }
        .task {
            // A rename or a move changes what was found: ask again.
            actions.changed = { await search(asked, debounce: false) }
            actions.canModify = { $0.owner == Session.shared.user?.id } // others' files: their folder isn't ours to change
        }
        .fileActions(actions)
        .selectionMode(actions, items: shown, canModify: actions.canModify)
    }

    private var text: String { query.trimmingCharacters(in: .whitespaces) }

    /// The folder a result is in, as on Android: "Travel/Tickets", or "Files" for the top folder.
    private func place(_ node: FileNode) -> String {
        let path = (node.path ?? "").trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        return path.isEmpty ? String(localized: "Files") : shownName(path)
    }

    /// Files moved to the trash leave at once (`actions.gone`), before the server answers.
    private var shown: [FileNode] {
        guard !text.isEmpty else { return [] } // the field was cleared: the old results go at once
        return (results ?? []).filter { filter.matches($0) && !actions.gone.contains($0.id) }
    }

    private func search(_ q: String, debounce: Bool = true) async {
        guard !q.isEmpty else { results = nil; searchError = nil; return }
        if debounce { try? await Task.sleep(nanoseconds: 300_000_000) } // debounce typing
        guard !Task.isCancelled else { return }
        let confirmed = actions.confirmed
        do {
            let found = try await API.shared.search(q)
            // A newer text is being searched for (typed on, or a file was renamed while typing): its answer counts.
            guard !Task.isCancelled, q == asked else { return }
            actions.forget(confirmed)
            withAnimation(results == nil ? nil : .default) { results = found }
            searchError = nil
        } catch {
            // Typing on cancels the previous request: that is not "no results".
            if Task.isCancelled || (error as? URLError)?.code == .cancelled || q != asked { return }
            results = []
            searchError = errorText(error)
        }
    }
}
