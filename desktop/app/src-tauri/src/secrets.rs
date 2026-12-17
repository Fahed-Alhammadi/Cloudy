//! The device tokens in the system's secret store: Windows Credential Manager, Linux Secret Service (GNOME Keyring,
//! KWallet), the Mac Keychain for development runs. One entry per account (service = the app's identifier, so a
//! development build has its own). Linux without a running Secret Service: `available()` is false, and the core
//! keeps the sign-in for this session only unless the user ticks "Stay signed in".

use keyring::{Entry, Error};

pub struct Secrets {
    service: String,
    available: bool,
}

impl Secrets {
    /// `weak_test`: development builds can act as a Linux desktop without a keyring (CLOUDY_TEST_WEAK_STORE=1).
    pub fn new(service: &str, weak_test: bool) -> Secrets {
        let available = !weak_test && probe(service);
        if !available {
            eprintln!("Cloudy: no system secret store: sign-ins are kept for this session only");
        }
        Secrets {
            service: service.to_string(),
            available,
        }
    }

    pub fn available(&self) -> bool {
        self.available
    }

    fn entry(&self, key: &str) -> Option<Entry> {
        if !self.available {
            return None;
        }
        Entry::new(&self.service, key).ok()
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
fn probe(service: &str) -> bool {
    if !cfg!(target_os = "linux") {
        return true; // Credential Manager and the Keychain are always there
    }
    matches!(
        Entry::new(service, "cloudy-probe").map(|e| e.get_password()),
        Ok(Ok(_) | Err(Error::NoEntry))
    )
}
