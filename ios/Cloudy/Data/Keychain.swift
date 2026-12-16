import Foundation
import Security

/// App Group shared by the app and its extensions (settings such as the server address and the app lock).
let appGroup = "group.io.cloudy.app"

/// Minimal generic-password Keychain wrapper (this device only, readable after first unlock).
/// The item lives in the keychain access group both targets list first (`io.cloudy.app`), so the share
/// extension can use the device token without storing it a second time.
enum Keychain {
    private static func query(_ key: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "io.cloudy.app", kSecAttrAccount as String: key]
    }

    /// What a read found. `unavailable` is neither a token nor "signed out": the Keychain could not be read right
    /// now (this iPhone hasn't been unlocked since it started, or the system refused for another reason).
    enum Read: Equatable {
        case value(String)
        case missing
        case unavailable
    }

    /// Every failed read used to count as "no token": a launch before the first unlock looked like a sign-out, and
    /// the app then removed the Files location and its downloaded copies although the token was fine.
    static func read(_ key: String) -> Read {
        var q = query(key)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        switch SecItemCopyMatching(q as CFDictionary, &out) {
        case errSecSuccess:
            guard let data = out as? Data, let s = String(data: data, encoding: .utf8) else { return .missing }
            return .value(s)
        case errSecItemNotFound: return .missing
        default: return .unavailable
        }
    }

    /// The Keychain refused to store the value (`status` is Security's OSStatus).
    struct WriteError: LocalizedError {
        let status: OSStatus
        var errorDescription: String? {
            String(localized: "Cloudy couldn't save your sign-in on this iPhone. Unlock it and try again.")
        }
    }

    /// Stores `value`, replacing what is there in place. It used to delete the item first and ignore the answer of
    /// the add: a failed write then left no sign-in at all while the app went on as signed in until the next launch.
    static func set(_ key: String, _ value: String) throws {
        #if DEBUG
        // Simulator testing: `SIMCTL_CHILD_CLOUDY_KEYCHAIN_FAIL=1` makes every write fail like a locked Keychain.
        if ProcessInfo.processInfo.environment["CLOUDY_KEYCHAIN_FAIL"] == "1" { throw WriteError(status: errSecInteractionNotAllowed) }
        #endif
        let data = Data(value.utf8)
        let attrs: [String: Any] = [kSecValueData as String: data,
                                    kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        var status = SecItemUpdate(query(key) as CFDictionary, attrs as CFDictionary)
        if status == errSecItemNotFound {
            var q = query(key)
            q.merge(attrs) { _, new in new }
            status = SecItemAdd(q as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw WriteError(status: status) }
    }

    static func delete(_ key: String) { SecItemDelete(query(key) as CFDictionary) }
}
