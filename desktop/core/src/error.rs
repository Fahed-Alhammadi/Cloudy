//! The core's error type. The variants follow what the TypeScript engine told apart: an answer from the server
//! (`Api`), no answer at all (`Network`), work stopped on purpose (`Cancelled`), the local disk (`Io`) and the
//! problems that stop a whole cycle (`Sync`).

use std::fmt;
use std::io;

use serde_json::Value;

#[derive(Debug, Clone)]
pub enum Error {
    /// The server answered with an error status; `message` is its `{error}` text (or "HTTP <status>").
    Api {
        status: u16,
        message: String,
        body: Value,
    },
    /// No answer at all (connection refused or dropped, DNS, TLS, our own timeouts).
    Network(String),
    /// Aborted on purpose (stop, pause, a cancelled transfer).
    Cancelled(String),
    /// The local file system.
    Io {
        kind: io::ErrorKind,
        busy: bool,
        message: String,
    },
    /// A problem that stops the whole cycle: `missing-folder` or `remote-missing`.
    Sync {
        code: &'static str,
        message: String,
    },
    Other(String),
}

pub type Result<T, E = Error> = std::result::Result<T, E>;

impl Error {
    pub fn api(status: u16, message: impl Into<String>) -> Error {
        Error::Api {
            status,
            message: message.into(),
            body: Value::Null,
        }
    }

    pub fn status(&self) -> Option<u16> {
        match self {
            Error::Api { status, .. } => Some(*status),
            _ => None,
        }
    }

    /// No answer at all from the server (`isNetworkError`).
    pub fn is_network(&self) -> bool {
        matches!(self, Error::Network(_))
    }

    /// Signed out, no answer, or the server is restarting or unreachable behind its proxy (502/503/504): stops every
    /// worker of the cycle instead of failing file by file. A redirect too: something else answers at that address.
    pub fn is_fatal(&self) -> bool {
        matches!(self.status(), Some(401 | 502..=504)) || self.is_redirect() || self.is_network()
    }

    /// The address answers with "go somewhere else", which is never followed (see `api::redirected`).
    pub fn is_redirect(&self) -> bool {
        matches!(self.status(), Some(300..=399))
    }

    /// Any other 5xx answered for one file's own request; "storage full" (507) is about one upload.
    pub fn is_server_error(&self) -> bool {
        matches!(self.status(), Some(s) if s >= 500 && s != 507)
    }

    /// The file is in use by another program (EBUSY, EPERM).
    pub fn is_locked(&self) -> bool {
        match self {
            Error::Io { kind, busy, .. } => *busy || *kind == io::ErrorKind::PermissionDenied,
            _ => false,
        }
    }

    pub fn sync_code(&self) -> Option<&'static str> {
        match self {
            Error::Sync { code, .. } => Some(code),
            _ => None,
        }
    }

    pub fn message(&self) -> String {
        self.to_string()
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Api { message, .. }
            | Error::Network(message)
            | Error::Cancelled(message)
            | Error::Io { message, .. }
            | Error::Sync { message, .. }
            | Error::Other(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for Error {}

impl From<io::Error> for Error {
    fn from(e: io::Error) -> Self {
        // EBUSY (16 on Linux and macOS) and Windows' sharing violation (32) count as "in use".
        let busy = e.kind() == io::ErrorKind::ResourceBusy
            || matches!(e.raw_os_error(), Some(16) if cfg!(unix))
            || matches!(e.raw_os_error(), Some(32 | 33) if cfg!(windows));
        Error::Io {
            kind: e.kind(),
            busy,
            message: e.to_string(),
        }
    }
}

impl From<reqwest::Error> for Error {
    fn from(e: reqwest::Error) -> Self {
        if e.is_decode() {
            return Error::Other(format!("Unexpected answer from the server: {e}"));
        }
        Error::Network(network_message(&e))
    }
}

fn network_message(e: &reqwest::Error) -> String {
    use std::error::Error as _;
    let mut msg = e.to_string();
    let mut src = e.source();
    while let Some(s) = src {
        msg = format!("{msg}: {s}");
        src = s.source();
    }
    msg
}

impl From<serde_json::Error> for Error {
    fn from(e: serde_json::Error) -> Self {
        Error::Other(e.to_string())
    }
}
