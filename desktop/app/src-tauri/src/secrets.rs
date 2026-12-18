//! The device tokens in the system's secret store: Windows Credential Manager, Linux Secret Service (GNOME Keyring,
//! KWallet), the Mac Keychain for development runs. One entry per account (service = the app's identifier, so a
//! development build has its own). Linux without a running Secret Service: `available()` is false, and the core
//! keeps the sign-in for this session only unless the user ticks "Stay signed in".
//!
//! keyring 4 (keyring-core + the store crates) finds the entries keyring 3 wrote (Cloudy 3.0.0): the Windows
//! store's default naming is keyring 3's "<user>.<service>", and the Linux store searches by service + username,
//! which keyring 3's items carry (with target "default" and application "rust-keyring" next to them).

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use keyring_core::{CredentialStore, Entry, Error};

/// How often a store that did not answer is looked for again (at login the Secret Service may start after Cloudy).
const PROBE_AGAIN: Duration = Duration::from_secs(5);

pub struct Secrets {
    service: String,
    weak_test: bool,
    /// The store once it answered; until then, when it was last looked for.
    store: Mutex<(Option<Arc<CredentialStore>>, Instant)>,
}

/// The system's store, or None when there is none (Linux without a session bus).
fn system_store() -> Option<Arc<CredentialStore>> {
    #[cfg(windows)]
    let store = windows_native_keyring_store::Store::new().map(|s| s as Arc<CredentialStore>);
    #[cfg(target_os = "linux")]
    let store = dbus_secret_service_keyring_store::Store::new().map(|s| s as Arc<CredentialStore>);
    #[cfg(target_os = "macos")]
    let store =
        apple_native_keyring_store::keychain::Store::new().map(|s| s as Arc<CredentialStore>);
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    let store: Result<Arc<CredentialStore>, Error> = Err(Error::NoDefaultStore);
    match store {
        Ok(s) => Some(s),
        Err(e) => {
            eprintln!("Cloudy: secret store: {e}");
            None
        }
    }
}

impl Secrets {
    /// `weak_test`: development builds can act as a Linux desktop without a keyring (CLOUDY_TEST_WEAK_STORE=1).
    pub fn new(service: &str, weak_test: bool) -> Secrets {
        let store = if weak_test { None } else { system_store() }.filter(|s| probe(s, service));
        if store.is_none() {
            eprintln!(
                "Cloudy: no system secret store yet: looked for again when a sign-in is read or kept"
            );
        }
        Secrets {
            service: service.to_string(),
            weak_test,
            store: Mutex::new((store, Instant::now())),
        }
    }

    /// The store; one that did not answer yet is looked for again (at most every 5 s), so a keyring that starts
    /// after Cloudy at login is found instead of every account looking signed out for the whole run.
    fn store(&self) -> Option<Arc<CredentialStore>> {
        let mut s = self.store.lock().unwrap();
        if s.0.is_none() && !self.weak_test && s.1.elapsed() >= PROBE_AGAIN {
            s.1 = Instant::now();
            s.0 = system_store().filter(|st| probe(st, &self.service));
        }
        s.0.clone()
    }

    pub fn available(&self) -> bool {
        self.store().is_some()
    }

    fn entry(&self, key: &str) -> Option<Entry> {
        Entry::new_in_store(&self.store()?, &self.service, key).ok()
    }

    pub fn get(&self, key: &str) -> Option<String> {
        match self.entry(key)?.get_password() {
            Ok(v) => Some(v),
            Err(Error::NoEntry) => None,
            Err(e) => {
                eprintln!("Cloudy: secret store: {e}");
                None
            }
        }
    }

    pub fn set(&self, key: &str, value: &str) -> bool {
        match self.entry(key).map(|e| e.set_password(value)) {
            Some(Ok(())) => true,
            Some(Err(e)) => {
                eprintln!("Cloudy: secret store: {e}");
                false
            }
            None => false,
        }
    }

    pub fn delete(&self, key: &str) {
        if let Some(e) = self.entry(key) {
            match e.delete_credential() {
                Ok(()) | Err(Error::NoEntry) => {}
                Err(e) => eprintln!("Cloudy: secret store: {e}"),
            }
        }
    }
}

/// Whether the store answers: reading an entry that does not exist says "no entry" when it works.
fn probe(store: &Arc<CredentialStore>, service: &str) -> bool {
    if !cfg!(target_os = "linux") {
        return true; // Credential Manager and the Keychain are always there
    }
    matches!(
        Entry::new_in_store(store, service, "cloudy-probe").map(|e| e.get_password()),
        Ok(Ok(_) | Err(Error::NoEntry))
    )
}

#[cfg(test)]
mod tests {
    use super::Secrets;

    /// A sign-in that keyring 3 stored (Cloudy 3.0.0) is read, replaced and deleted by the keyring 4 code.
    /// Needs a working store; CI sets CLOUDY_TEST_KEYRING=1 on Windows and on Linux (gnome-keyring), where a missing
    /// store fails the test instead of skipping it.
    #[test]
    fn reads_what_keyring_3_stored() {
        let service = format!("io.cloudy.desktop.test-{}", std::process::id());
        let key = "account-1";
        let secrets = Secrets::new(&service, false);
        if !secrets.available() {
            assert!(
                std::env::var("CLOUDY_TEST_KEYRING").is_err(),
                "no secret store on this machine"
            );
            eprintln!("skipped: no secret store");
            return;
        }
        let old = keyring::Entry::new(&service, key).unwrap();
        old.set_password("token-from-3.0").unwrap();

        assert_eq!(secrets.get(key).as_deref(), Some("token-from-3.0"));
        assert!(secrets.set(key, "token-from-3.1"));
        assert_eq!(secrets.get(key).as_deref(), Some("token-from-3.1"));
        // still one item: keyring 3 now reads the replaced value
        assert_eq!(old.get_password().unwrap(), "token-from-3.1");

        secrets.delete(key);
        assert_eq!(secrets.get(key), None);
        assert!(matches!(old.get_password(), Err(keyring::Error::NoEntry)));
        secrets.delete(key); // deleting what is gone is fine
    }
}
