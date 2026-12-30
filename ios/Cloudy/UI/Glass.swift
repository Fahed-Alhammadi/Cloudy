import SwiftUI

// The glass look (approved 2026-12-29): a soft field of colour that stays still, clear panels on it, coloured icon
// tiles and pill buttons. Nothing here blurs: the only things that blur what scrolls behind them are the system's own
// bars. Also in the share and Files extensions, so nothing here may use the app's own types.

/// Whether a screen lies on the coloured ground (glass) or opens over content (a sheet: solid, nothing shows through).
enum Surface { case glass, solid }

private struct SurfaceKey: EnvironmentKey { static let defaultValue = Surface.glass }

extension EnvironmentValues {
    var surface: Surface {
        get { self[SurfaceKey.self] }
        set { self[SurfaceKey.self] = newValue }
    }
}

/// Behind every screen: four soft lights on a pale (dark: night) blue. Opaque, does not move with what scrolls over it.
struct Ground: View {
    var body: some View { GroundPicture().ignoresSafeArea() }
}

/// The ground's picture in the size it is given.
private struct GroundPicture: View {
    private struct Light {
        let color: Color
        let x, y, w, h, end: CGFloat
        init(_ light: UInt32, _ dark: UInt32, _ alpha: (Double, Double), at x: CGFloat, _ y: CGFloat, size w: CGFloat, _ h: CGFloat, end: CGFloat) {
            color = Color(light: light, dark: dark, alpha: alpha)
            (self.x, self.y, self.w, self.h, self.end) = (x, y, w, h, end)
        }
    }

    private static let base = Color(light: 0xE8F0FC, dark: 0x090E1C) // also the launch screen's colour (LaunchBackground)
    private static let lights = [
        Light(0x38BDF8, 0x0EA5E9, (0.30, 0.24), at: 0.12, 0.08, size: 0.62, 0.52, end: 0.65),
        Light(0x818CF8, 0x6366F1, (0.27, 0.26), at: 0.88, 0.11, size: 0.55, 0.49, end: 0.62),
        Light(0x2DD4BF, 0x14B8A6, (0.20, 0.18), at: 0.74, 0.92, size: 0.51, 0.45, end: 0.65),
        Light(0x3B82F6, 0x2563EB, (0.20, 0.22), at: 0.17, 0.88, size: 0.45, 0.41, end: 0.65),
    ]

    var body: some View {
        GeometryReader { geo in
            let w = geo.size.width, h = geo.size.height
            ZStack {
                Self.base
                ForEach(Self.lights.indices, id: \.self) { i in
                    let l = Self.lights[i]
                    EllipticalGradient(colors: [l.color, l.color.opacity(0)], center: .center, startRadiusFraction: 0, endRadiusFraction: 0.5)
                        .frame(width: w * l.w * l.end * 2, height: h * l.h * l.end * 2)
                        .position(x: w * l.x, y: h * l.y)
                }
            }
            .clipped()
        }
        .accessibilityHidden(true)
    }
}

/// The top of a screen's background once more, over the rows that scroll there: behind a control pinned under the title
/// before iOS 26. It goes up to the screen's edge and is as opaque as the background, so at rest nothing of it is seen.
struct TopBackdrop: View {
    @Environment(\.surface) private var surface

    var body: some View {
        GeometryReader { geo in
            if surface == .glass {
                GroundPicture()
                    .frame(width: geo.size.width, height: UIScreen.main.bounds.height)
                    .frame(height: geo.size.height, alignment: .top)
                    .clipped()
            } else { CloudyColor.sheet }
        }
        .ignoresSafeArea(edges: [.top, .horizontal])
        .accessibilityHidden(true)
    }
}

/// A screen's background: the ground, or a sheet's solid colour.
struct Backdrop: View {
    @Environment(\.surface) private var surface

    var body: some View {
        if surface == .glass { Ground() } else { CloudyColor.sheet.ignoresSafeArea() }
    }
}

/// What a panel or a list row is filled with: clear on the ground; solid in sheets, with Reduce Transparency and with
/// Increase Contrast. `selected`: a ticked row, `row`: one of a list.
struct PanelFill: View {
    var selected = false
    var row = false
    @Environment(\.surface) private var surface
    @Environment(\.accessibilityReduceTransparency) private var solid
    @Environment(\.colorSchemeContrast) private var contrast

    var body: some View {
        ZStack {
            if surface == .solid { CloudyColor.sheetCell }
            else if solid || contrast == .increased { CloudyColor.panelSolid }
            else if row { CloudyColor.row }
            else { CloudyColor.panel }
            if selected { CloudyColor.selection }
        }
    }
}

/// A free-standing panel: the fill, a bright upper edge and one soft shadow under it (cut out where the panel is, or it
/// would show through).
private struct PanelBackground: View {
    let radius: CGFloat
    let shadow: Bool
    @Environment(\.surface) private var surface

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        PanelFill()
            .clipShape(shape)
            .background {
                if shadow && surface == .glass {
                    shape.fill(Color(light: 0x143890, dark: 0x000000, alpha: (0.30, 0.55)))
                        .padding(.horizontal, 10)
                        .offset(y: 5)
                        .blur(radius: 5)
                        .mask {
                            Rectangle().padding(-40)
                                .overlay { shape.blendMode(.destinationOut) }
                                .compositingGroup()
                        }
                }
            }
            .overlay { shape.strokeBorder(CloudyColor.edge, lineWidth: 1) }
            .overlay {
                if surface == .glass {
                    shape.strokeBorder(LinearGradient(colors: [CloudyColor.rim, .clear], startPoint: .top, endPoint: .center), lineWidth: 1)
                }
            }
            .accessibilityHidden(true)
    }
}

extension View {
    /// Puts the view on a panel of its own. Without `shadow` for tall ones (a long grid, a text).
    func glassPanel(radius: CGFloat = CloudyRadius.panel, shadow: Bool = true) -> some View {
        background { PanelBackground(radius: radius, shadow: shadow) }
    }

    /// A bar that floats over what scrolls (the actions while selecting, in the tab bar's place): the system's glass like
    /// the tab bar's, its material before iOS 26.
    @ViewBuilder
    func floatingBar(radius: CGFloat) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        if #available(iOS 26, *) {
            glassEffect(.regular, in: shape)
        } else {
            background { shape.fill(.regularMaterial).shadow(color: .black.opacity(0.10), radius: 16, y: 4) }
                .overlay { shape.strokeBorder(CloudyColor.edge, lineWidth: 1) }
        }
    }

    /// A list or form on the screen's ground; its rows get their panel with `.cloudyRows()`.
    func groupedBackground() -> some View {
        scrollContentBackground(.hidden).background { Backdrop() }.labeledContentStyle(MutedValue())
    }

    /// Rows on a panel. Works on a row, a `ForEach` or a `Section`.
    func cloudyRows(selected: Bool = false) -> some View {
        listRowBackground(PanelFill(selected: selected, row: true)).listRowSeparatorTint(CloudyColor.line)
    }

    /// The root of a sheet: solid from here on.
    func solidSurface() -> some View { environment(\.surface, .solid) }
}

/// A row's value in the muted colour (iOS's own grey has 3:1 on the glass).
private struct MutedValue: LabeledContentStyle {
    func makeBody(configuration: Configuration) -> some View {
        LabeledContent { configuration.content.foregroundStyle(CloudyColor.textMuted) } label: { configuration.label }
    }
}

extension Section where Parent == Text, Content: View, Footer == EmptyView {
    /// A section with its name above it, dark enough for the coloured ground (iOS's own grey has 3:1 there).
    init(titled title: LocalizedStringKey, @ViewBuilder content: () -> Content) {
        self.init(content: content, header: { Text(title).foregroundStyle(CloudyColor.textMuted) })
    }
}

/// A white symbol on a coloured, slightly glossy tile, the same colours in light and dark. One meaning, one colour, as
/// in the web, desktop and Android apps (`TileColor`).
struct IconTile<Symbol: View>: View {
    let color: UInt32
    let side: CGFloat
    @ViewBuilder let symbol: Symbol

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: side * 0.3, style: .continuous)
        symbol
            .font(.system(size: side * 0.5, weight: .medium))
            .foregroundStyle(.white)
            .frame(width: side, height: side)
            .background {
                shape.fill(LinearGradient(stops: [.init(color: Self.lighter(color), location: 0), .init(color: Color(uiColor: .rgb(color)), location: 0.85)],
                                          startPoint: .top, endPoint: .bottom))
            }
            .overlay { shape.strokeBorder(LinearGradient(colors: [.white.opacity(0.4), .clear], startPoint: .top, endPoint: .center), lineWidth: 1) }
            .accessibilityHidden(true)
    }

    /// 78 % of the colour, the rest white.
    private static func lighter(_ hex: UInt32) -> Color {
        func part(_ shift: UInt32) -> Double { (Double((hex >> shift) & 0xFF) * 0.78 + 255 * 0.22) / 255 }
        return Color(.sRGB, red: part(16), green: part(8), blue: part(0))
    }
}

enum TileColor {
    static let blue: UInt32 = 0x2563EB // Camera Backup
    static let sky: UInt32 = 0x0284C7 // files, offline
    static let indigo: UInt32 = 0x4F46E5 // Transfers
    static let teal: UInt32 = 0x0F8A7E // people, accounts, App Lock
    static let green: UInt32 = 0x15803D // the server
    static let amber: UInt32 = 0xB85F06 // Appearance (darker than the stars: the white symbol needs 3:1)
    static let slate: UInt32 = 0x64748B // Deleted Files, About, everything else
}

/// The blue of filled buttons: lighter at the top.
let buttonBlue = LinearGradient(stops: [.init(color: Color(uiColor: .rgb(0x3B7BF6)), location: 0), .init(color: Color(uiColor: .rgb(0x2563EB)), location: 0.75)],
                                startPoint: .top, endPoint: .bottom)

/// The app's main button: a full-width blue pill. `quiet`: the second choice beside it, a clear pill.
struct PillButton: ButtonStyle {
    var quiet = false
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .fontWeight(.semibold)
            .foregroundStyle(quiet ? AnyShapeStyle(enabled ? Color.accentColor : CloudyColor.textMuted)
                             : AnyShapeStyle(enabled ? Color.white : CloudyColor.textMuted))
            .padding(.horizontal, 20).padding(.vertical, 12)
            .frame(minHeight: 50)
            .background {
                if quiet || !enabled {
                    Capsule().fill(.clear).background { PanelFill().clipShape(Capsule()) }
                        .overlay { Capsule().strokeBorder(enabled ? CloudyColor.controlBorder : CloudyColor.edge, lineWidth: 1) }
                } else {
                    Capsule().fill(buttonBlue)
                        .overlay { Capsule().strokeBorder(LinearGradient(colors: [.white.opacity(0.36), .clear], startPoint: .top, endPoint: .center), lineWidth: 1) }
                }
            }
            .contentShape(Capsule())
            .brightness(configuration.isPressed ? -0.06 : 0)
            .opacity(configuration.isPressed ? 0.85 : 1)
    }
}
