// The Finder extension (CloudyFinder.appex in Contents/PlugIns): turned on or off with pluginkit, like System Settings
// → Login Items & Extensions does. The badges themselves come from the core's loopback server (finder.json).
import Foundation

enum FinderExtension {
    static var id: String { (Bundle.main.bundleIdentifier ?? "io.cloudy.desktop") + ".finder" }

    private static func pluginkit(_ args: [String]) -> String {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/pluginkit")
        p.arguments = args
        let out = Pipe()
        p.standardOutput = out
        p.standardError = FileHandle.nullDevice
        do { try p.run() } catch { return "" }
        let data = out.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        return String(decoding: data, as: UTF8.self)
    }

    /// "on", "off", "unset" (never chosen) or "missing" (not registered).
    static func state() -> String {
        // "+    io.cloudy.desktop.finder(3.0.0)": the first column is the user's choice (+ on, - off, blank never chosen).
        guard let line = pluginkit(["-m", "-A", "-i", id]).split(separator: "\n").first(where: { $0.contains(id) }) else {
            return "missing"
        }
        if line.first == "+" { return "on" }
        if line.first == "-" { return "off" }
        return "unset"
    }

    /// At start: registers this copy's extension and turns it on unless the user turned it off.
    static func start() -> String {
        let appex = Bundle.main.builtInPlugInsURL?.appendingPathComponent("CloudyFinder.appex")
        if let appex, FileManager.default.fileExists(atPath: appex.path) { _ = pluginkit(["-a", appex.path]) }
        var s = state()
        if s == "unset" {
            _ = pluginkit(["-e", "use", "-i", id])
            s = state()
        }
        return s
    }

    static func set(_ on: Bool) -> String {
        _ = pluginkit(["-e", on ? "use" : "ignore", "-i", id])
        return state()
    }
}
