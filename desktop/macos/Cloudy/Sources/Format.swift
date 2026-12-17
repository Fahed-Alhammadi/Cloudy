// Sizes, counts and dates the way every Cloudy app writes them (the web app and the desktop window): 1024-based sizes ("84.2 GB"),
// "Today, 11:20", "Yesterday", "Monday 7 December". English only.
import Foundation

enum Fmt {
    static func size(_ bytes: Double?) -> String {
        guard let bytes else { return "" }
        let units = ["B", "KB", "MB", "GB", "TB"]
        var n = bytes
        var i = 0
        while n >= 1024 && i < units.count - 1 { n /= 1024; i += 1 }
        if i == 0 { return "\(Int(n)) B" }
        let digits = (i >= 3 || n < 10) ? 1 : 0
        return String(format: "%.\(digits)f %@", n, units[i])
    }

    static func count<N: BinaryInteger>(_ n: N) -> String {
        let f = NumberFormatter()
        f.numberStyle = .decimal
        f.locale = Locale(identifier: "en")
        return f.string(from: NSNumber(value: Int64(n))) ?? "\(n)"
    }
    static func count(_ n: Double) -> String { count(Int64(n)) }

    /// "1 item" / "3 items": `many` has {count}.
    static func plural<N: BinaryInteger>(_ n: N, _ one: String, _ many: String) -> String {
        (n == 1 ? one : many).replacingOccurrences(of: "{count}", with: count(n))
    }
    static func plural(_ n: Double, _ one: String, _ many: String) -> String { plural(Int64(n), one, many) }

    private static let en = Locale(identifier: "en_GB")
    private static func date(_ ms: Double) -> Date { Date(timeIntervalSince1970: ms / 1000) }

    static func clock(_ ms: Double) -> String {
        let f = DateFormatter()
        f.locale = en
        f.dateFormat = "HH:mm"
        return f.string(from: date(ms))
    }

    /// "Today", "Yesterday", "Monday 7 December" (this week), "7 December", "7 December 2025".
    static func dayLabel(_ ms: Double, now: Date = Date()) -> String {
        let cal = Calendar.current
        let d = date(ms)
        let diff = cal.dateComponents([.day], from: cal.startOfDay(for: d), to: cal.startOfDay(for: now)).day ?? 0
        if diff == 0 { return "Today" }
        if diff == 1 { return "Yesterday" }
        let f = DateFormatter()
        f.locale = en
        if diff > 1 && diff < 7 { f.dateFormat = "EEEE d MMMM" }
        else if cal.component(.year, from: d) == cal.component(.year, from: now) { f.dateFormat = "d MMMM" }
        else { f.dateFormat = "d MMMM yyyy" }
        return f.string(from: d)
    }

    /// "Today, 11:20".
    static func when(_ ms: Double) -> String { "\(dayLabel(ms)), \(clock(ms))" }

    /// The time on today's rows, the day on older ones.
    static func shortWhen(_ ms: Double) -> String {
        Calendar.current.isDateInToday(date(ms)) ? clock(ms) : dayLabel(ms)
    }

    /// "2 min left".
    static func timeLeft(_ s: Double) -> String {
        guard s.isFinite, s > 0 else { return "" }
        if s < 60 { return "\(max(1, Int(s.rounded()))) s left" }
        if s < 3600 { return "\(Int((s / 60).rounded())) min left" }
        return "\(Int(s / 3600)) h \(Int((s.truncatingRemainder(dividingBy: 3600) / 60).rounded())) min left"
    }
}

/// Paths inside a sync folder ("Projects/Archive 2024").
enum Rel {
    static func parent(_ p: String) -> String {
        guard let i = p.lastIndex(of: "/") else { return "" }
        return String(p[..<i])
    }
    static func name(_ p: String) -> String {
        guard let i = p.lastIndex(of: "/") else { return p }
        return String(p[p.index(after: i)...])
    }
    /// "Documents", or "My files" for the top level.
    static func place(_ p: String) -> String {
        let parent = parent(p)
        return parent.isEmpty ? "My files" : parent
    }
    static func inside(_ p: String, _ dir: String) -> Bool {
        p.count > dir.count && p.hasPrefix(dir + "/")
    }
}
