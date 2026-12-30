import SwiftUI

/// "1.27.0": the version of this app as people see it in the App Store (no build number).
let appVersion: String = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? ""

/// The website's support page (the GitHub README shows other platforms' store badges, which App Review objects to).
private let helpURL = URL(string: "https://fahed-alhammadi.github.io/Cloudy/support.html")!
private let feedbackURL = URL(string: "https://github.com/Fahed-Alhammadi/Cloudy/issues")!
private let websiteURL = URL(string: "https://fahed-alhammadi.github.io/Cloudy/")!
private let sourceURL = URL(string: "https://github.com/Fahed-Alhammadi/Cloudy")!

/// The widest the page gets on a wide screen (landscape): centred, like the owner's About design asks.
private let readableWidth: CGFloat = 620

/// More → About Cloudy (the owner's About design, 2026-12-14). One bold element: the night-sky panel with the app's
/// icon, name, version (tap to copy) and developer; then Support, Project and Legal; the copyright line at the bottom.
/// Nothing about the account or the server here.
struct AboutView: View {
    var body: some View {
        GeometryReader { geo in
            List {
                Section {
                    NightSkyPanel()
                        .listRowInsets(EdgeInsets())
                        .listRowBackground(Color.clear)
                }
                Section(titled: "Support") {
                    Link(destination: helpURL) { AboutRow("Help and documentation", icon: "questionmark.circle", leaves: true) }
                    Link(destination: feedbackURL) { AboutRow("Send feedback", icon: "bubble.left", leaves: true) }
                    // No "Rate Cloudy" yet: its App Store page answers 404 until the first version is approved (App Review
                    // 2.1). Add it in the first update: https://apps.apple.com/app/id6826676331?action=write-review
                }
                .tint(.primary)
                .cloudyRows()
                Section(titled: "Project") {
                    Link(destination: websiteURL) { AboutRow("Official website", icon: "globe", leaves: true) }
                        .tint(.primary)
                    Link(destination: sourceURL) { AboutRow("Source code", icon: "chevron.left.forwardslash.chevron.right", leaves: true) }
                        .tint(.primary)
                    NavigationLink(value: Route.whatsNew) { AboutRow("What's new", icon: "newspaper") }
                }
                .cloudyRows()
                Section {
                    Link(destination: privacyPolicyURL) { AboutRow("Privacy policy", icon: "hand.raised", leaves: true) }
                        .tint(.primary)
                    NavigationLink(value: Route.license) { AboutRow("Software license", detail: "MIT", icon: "doc.text") }
                } header: {
                    Text("Legal").foregroundStyle(Theme.textMuted)
                } footer: {
                    Text(verbatim: "© \(Calendar.current.component(.year, from: .now)) Fahed Alhammadi")
                        .font(.footnote)
                        .foregroundStyle(Theme.textMuted)
                        .frame(maxWidth: .infinity)
                        .multilineTextAlignment(.center)
                        .padding(.top, 24)
                }
                .cloudyRows()
            }
            .contentMargins(.horizontal, max(16, (geo.size.width - readableWidth) / 2), for: .scrollContent)
        }
        .groupedBackground()
        .navigationTitle("About Cloudy")
        .navigationBarTitleDisplayMode(.inline)
    }
}

extension Color {
    /// The brand's deep navy (blue-950, #172554, under the brand blue #2563EB) and its light blue (#93C5FD), the same
    /// in light and dark mode.
    static let nightSky = Color(red: 0x17 / 255, green: 0x25 / 255, blue: 0x54 / 255)
    static let skyBlue = Color(red: 0x93 / 255, green: 0xC5 / 255, blue: 0xFD / 255)
}

/// The brand panel: a card in the night-sky navy with a few fixed stars, the app's icon on its tile, the name, the
/// version (a button that copies it) and who made it. Its height follows the text, so it grows with larger text.
private struct NightSkyPanel: View {
    /// A few fixed stars (fractions of the panel), so the panel reads as the website's night sky; no animation.
    private let stars: [(x: CGFloat, y: CGFloat, r: CGFloat, o: Double)] = [
        (0.09, 0.18, 1.5, 0.55), (0.22, 0.62, 1, 0.35), (0.31, 0.11, 1, 0.4), (0.72, 0.14, 1.5, 0.5),
        (0.86, 0.44, 1, 0.35), (0.93, 0.12, 1, 0.45), (0.80, 0.78, 1.5, 0.3), (0.14, 0.86, 1, 0.3),
    ]
    /// The icon grows a little with the text size, up to a third more (HIG: Dynamic Type).
    @ScaledMetric(relativeTo: .title) private var scale: CGFloat = 1
    private var icon: CGFloat { 60 * min(scale, 1.35) }
    /// The capsule says "Copied" for a moment after a tap.
    @State private var copied = false
    @State private var reset: Task<Void, Never>?

    var body: some View {
        VStack(spacing: 0) {
            Image("Logo")
                .resizable().frame(width: icon, height: icon)
                .clipShape(RoundedRectangle(cornerRadius: icon * 0.225, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: icon * 0.225, style: .continuous).stroke(.white.opacity(0.18), lineWidth: 1))
                .shadow(color: .black.opacity(0.35), radius: 10, y: 6)
                .accessibilityHidden(true)
            Text(verbatim: "Cloudy")
                .font(.title.bold()).foregroundStyle(.white)
                .padding(.top, 10)
                .accessibilityAddTraits(.isHeader)
            versionButton
                .padding(.top, 2)
            Text("Developed by Fahed Alhammadi")
                .font(.footnote).foregroundStyle(.white.opacity(0.75))
                .multilineTextAlignment(.center)
                .padding(.top, 2)
        }
        .padding(.horizontal, 20)
        .padding(.top, 22).padding(.bottom, 20)
        .frame(maxWidth: .infinity)
        .background {
            GeometryReader { geo in
                ForEach(stars.indices, id: \.self) { i in
                    let s = stars[i]
                    Circle().fill(.white.opacity(s.o)).frame(width: s.r * 2, height: s.r * 2)
                        .position(x: geo.size.width * s.x, y: geo.size.height * s.y)
                }
            }
            .accessibilityHidden(true)
        }
        .background(Color.nightSky)
        .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
        .sensoryFeedback(.success, trigger: copied) { _, new in new }
    }

    /// `Version 1.27.0` in a small capsule; a tap copies "1.27.0" and the capsule says "Copied" for 1.5 s. The visible
    /// capsule is small; the button around it is 44 pt tall (HIG: touch targets).
    private var versionButton: some View {
        Button {
            UIPasteboard.general.string = appVersion
            withAnimation(.motion(.easeInOut(duration: 0.2))) { copied = true }
            announce(String(localized: "Version copied"))
            reset?.cancel()
            reset = Task {
                try? await Task.sleep(for: .seconds(1.5))
                guard !Task.isCancelled else { return }
                withAnimation(.motion(.easeInOut(duration: 0.2))) { copied = false }
            }
        } label: {
            Group {
                if copied {
                    Label("Copied", systemImage: "checkmark").labelStyle(.titleAndIcon)
                } else {
                    Text("Version \(appVersion)")
                }
            }
            .font(.footnote.weight(.medium).monospacedDigit())
            .foregroundStyle(Color.skyBlue)
            .padding(.horizontal, 12).padding(.vertical, 5)
            .background(Capsule().fill(.white.opacity(0.09)))
            .contentTransition(.opacity)
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text("Version \(appVersion)"))
        .accessibilityHint(Text("Copy"))
        .onDisappear { reset?.cancel() }
    }
}

/// An About row: the symbol in the accent colour, the name, an optional grey detail ("MIT") and, for a link that
/// leaves the app, the ↗ arrow (a screen inside the app gets the list's own chevron).
private struct AboutRow: View {
    let title: LocalizedStringKey
    var detail: String?
    let icon: String
    var leaves = false
    @ScaledMetric(relativeTo: .body) private var iconWidth: CGFloat = 26

    init(_ title: LocalizedStringKey, detail: String? = nil, icon: String, leaves: Bool = false) {
        self.title = title
        self.detail = detail
        self.icon = icon
        self.leaves = leaves
    }

    var body: some View {
        HStack(spacing: 14) {
            Image(systemName: icon).font(.body.weight(.medium)).foregroundStyle(Color.accentColor)
                .frame(width: min(iconWidth, 44))
                .accessibilityHidden(true)
            Text(title).foregroundStyle(Theme.text)
            Spacer(minLength: 8)
            if let detail { Text(verbatim: detail).foregroundStyle(Theme.textMuted) }
            if leaves {
                Image(systemName: "arrow.up.forward").font(.footnote.weight(.semibold)).foregroundStyle(Theme.textSubtle)
                    .accessibilityHidden(true)
            }
        }
        .frame(minHeight: 44)
    }
}

// MARK: - What's new and the license

/// About → What's new: the release notes of the installed version, read from the App Store notes bundled with the app
/// (`ios/whatsnew/en-US.txt`, the same file TestFlight and the App Store get), so the text is never written twice.
struct WhatsNewView: View {
    private let lines: [String] = {
        guard let url = Bundle.main.url(forResource: "en-US", withExtension: "txt", subdirectory: "whatsnew"),
              let text = try? String(contentsOf: url, encoding: .utf8) else { return [] }
        return text.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }()

    var body: some View {
        Group {
            if lines.isEmpty {
                ContentUnavailableView("No release notes", systemImage: "newspaper")
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        Text("Version \(appVersion)")
                            .font(.subheadline).foregroundStyle(Theme.textMuted)
                        ForEach(lines.indices, id: \.self) { i in
                            bullet(lines[i])
                        }
                    }
                    .frame(maxWidth: readableWidth, alignment: .leading)
                    .frame(maxWidth: .infinity)
                    .padding(20)
                    .glassPanel()
                    .padding(16)
                    .textSelection(.enabled)
                }
            }
        }
        .groupedBackground()
        .navigationTitle("What's new")
        .navigationBarTitleDisplayMode(.inline)
    }

    /// "• text" with the text indented after the bullet, so wrapped lines line up.
    @ViewBuilder
    private func bullet(_ line: String) -> some View {
        if line.hasPrefix("•") {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Text(verbatim: "•").foregroundStyle(Theme.textMuted).accessibilityHidden(true)
                Text(verbatim: line.dropFirst().trimmingCharacters(in: .whitespaces))
                    .fixedSize(horizontal: false, vertical: true)
            }
            .foregroundStyle(Theme.text)
        } else {
            Text(verbatim: line).foregroundStyle(Theme.text).fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// About → Software license: the repository's own LICENSE file (bundled), readable offline. Its hard line breaks are
/// joined within each paragraph so the text wraps to the screen.
struct LicenseView: View {
    private let paragraphs: [String] = {
        guard let url = Bundle.main.url(forResource: "LICENSE", withExtension: nil),
              let text = try? String(contentsOf: url, encoding: .utf8) else { return [] }
        return text.components(separatedBy: "\n\n")
            .map { $0.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.joined(separator: " ") }
            .filter { !$0.isEmpty }
    }()

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                ForEach(paragraphs.indices, id: \.self) { i in
                    Text(verbatim: paragraphs[i])
                        .font(i == 0 ? .headline : .callout)
                        .foregroundStyle(Theme.text)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(i == 0 ? .isHeader : [])
                }
            }
            .frame(maxWidth: readableWidth, alignment: .leading)
            .frame(maxWidth: .infinity)
            .padding(20)
            .glassPanel()
            .padding(16)
            .textSelection(.enabled)
        }
        .groupedBackground()
        .navigationTitle("Software license")
        .navigationBarTitleDisplayMode(.inline)
    }
}
