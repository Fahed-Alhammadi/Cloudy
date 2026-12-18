// Device tokens in the login Keychain: one generic password per account (service from Info.plist
// `CloudyKeychainService`: io.cloudy.desktop, or io.cloudy.desktop.dev for development builds, so a test run never
// reads or changes the installed Cloudy's items).
import Foundation
import Security

protocol SecretStore: Sendable {
    func get(_ key: String) -> String?
    func set(_ key: String, _ value: String) -> Bool
    func delete(_ key: String)
}

struct Keychain: SecretStore {
    let service: String

    private func query(_ key: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: key]
    }

    /// nil both when there is no item and when the Keychain cannot be read now (locked at login,
    /// errSecInteractionNotAllowed): the core asks again for a few minutes for an account whose token it stored,
    /// so a Keychain that is not ready yet does not sign anyone out.
    func get(_ key: String) -> String? {
        var q = query(key)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &out)
        if status != errSecSuccess && status != errSecItemNotFound {
            NSLog("Cloudy: the Keychain could not be read now (status %d)", status)
        }
        guard status == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    func set(_ key: String, _ value: String) -> Bool {
        let data = Data(value.utf8)
        let update = SecItemUpdate(query(key) as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if update == errSecSuccess { return true }
        guard update == errSecItemNotFound else { return false }
        var add = query(key)
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        add[kSecAttrLabel as String] = "Cloudy (\(key))"
        return SecItemAdd(add as CFDictionary, nil) == errSecSuccess
    }

    func delete(_ key: String) {
        SecItemDelete(query(key) as CFDictionary)
    }
}

#if DEBUG
/// Development only (`CLOUDY_TEST_SECRETS=file`): tokens in a 0600 file in the development data folder. An ad hoc
/// signed build changes its signature with every build, and the Keychain then asks for permission at each start.
final class FileSecrets: SecretStore, @unchecked Sendable {
    private let url: URL
    private let lock = NSLock()
    init(folder: URL) { url = folder.appendingPathComponent("test-secrets.json") }

    private func load() -> [String: String] {
        (try? JSONDecoder().decode([String: String].self, from: Data(contentsOf: url))) ?? [:]
    }
    private func save(_ all: [String: String]) -> Bool {
        guard let data = try? JSONEncoder().encode(all) else { return false }
        do {
            try data.write(to: url, options: .atomic)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
            return true
        } catch { return false }
    }
    func get(_ key: String) -> String? { lock.withLock { load()[key] } }
    func set(_ key: String, _ value: String) -> Bool { lock.withLock { var all = load(); all[key] = value; return save(all) } }
    func delete(_ key: String) { lock.withLock { var all = load(); all[key] = nil; _ = save(all) } }
}
#endif
