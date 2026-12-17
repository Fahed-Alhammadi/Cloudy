//! Small file-system helpers: lstat with the inode and the modification time in whole milliseconds, as Node gives
//! them (`st.ino`, `Math.floor(st.mtimeMs)`).

use std::fs::Metadata;
use std::io;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Copy)]
pub struct Meta {
    pub is_dir: bool,
    pub is_file: bool,
    pub size: u64,
    pub mtime: i64,
    pub ino: u64,
}

pub fn ms_of(t: SystemTime) -> i64 {
    match t.duration_since(UNIX_EPOCH) {
        Ok(d) => d.as_millis() as i64,
        Err(e) => {
            -(e.duration().as_millis() as i64)
                - i64::from(e.duration().subsec_nanos() % 1_000_000 != 0)
        }
    }
}

fn meta_of(path: &Path, m: &Metadata) -> Meta {
    Meta {
        is_dir: m.is_dir(),
        is_file: m.is_file(),
        size: m.len(),
        mtime: m.modified().map(ms_of).unwrap_or(0),
        ino: ino_of(path, m),
    }
}

#[cfg(unix)]
fn ino_of(_path: &Path, m: &Metadata) -> u64 {
    use std::os::unix::fs::MetadataExt;
    m.ino()
}

/// Windows: the file index (what Node reports as `ino`), read through a handle that does not follow links.
#[cfg(windows)]
fn ino_of(path: &Path, _m: &Metadata) -> u64 {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, CreateFileW, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
        GetFileInformationByHandle, OPEN_EXISTING,
    };
    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    unsafe {
        let h = CreateFileW(
            wide.as_ptr(),
            0,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
            std::ptr::null_mut(),
        );
        if h == INVALID_HANDLE_VALUE {
            return 0;
        }
        let mut info: BY_HANDLE_FILE_INFORMATION = std::mem::zeroed();
        let ok = GetFileInformationByHandle(h, &mut info) != 0;
        CloseHandle(h);
        if ok {
            (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow)
        } else {
            0
        }
    }
}

#[cfg(not(any(unix, windows)))]
fn ino_of(_path: &Path, _m: &Metadata) -> u64 {
    0
}

/// lstat: the item itself, a link is not followed.
pub fn lstat(path: &Path) -> io::Result<Meta> {
    let m = std::fs::symlink_metadata(path)?;
    Ok(meta_of(path, &m))
}

/// lstat, None when it is not there (or cannot be read).
pub fn lstat_opt(path: &Path) -> Option<Meta> {
    lstat(path).ok()
}

pub async fn alstat(path: &Path) -> io::Result<Meta> {
    let p = path.to_path_buf();
    tokio::task::spawn_blocking(move || lstat(&p))
        .await
        .unwrap_or_else(|e| Err(io::Error::other(e)))
}

pub async fn alstat_opt(path: &Path) -> Option<Meta> {
    alstat(path).await.ok()
}

/// SHA-256 of a file, hex.
pub async fn hash_file(path: &Path) -> io::Result<String> {
    let p = path.to_path_buf();
    tokio::task::spawn_blocking(move || {
        use sha2::{Digest, Sha256};
        use std::io::Read;
        let mut f = std::fs::File::open(&p)?;
        let mut h = Sha256::new();
        let mut buf = vec![0u8; 1 << 20];
        loop {
            let n = f.read(&mut buf)?;
            if n == 0 {
                break;
            }
            h.update(&buf[..n]);
        }
        Ok(hex::encode(h.finalize()))
    })
    .await
    .unwrap_or_else(|e| Err(io::Error::other(e)))
}

/// Writes `data` to `path` through a temp file in the same folder, flushed and renamed into place (mode 0600).
pub fn write_atomic(path: &Path, data: &[u8]) -> io::Result<()> {
    use std::io::Write;
    let dir = path.parent().unwrap_or(Path::new("."));
    std::fs::create_dir_all(dir)?;
    let mut rnd = [0u8; 6];
    rand::RngCore::fill_bytes(&mut rand::rng(), &mut rnd);
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let tmp = dir.join(format!(".{name}.{}.tmp", hex::encode(rnd)));
    let r = (|| {
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
        let mut f = opts.open(&tmp)?;
        f.write_all(data)?;
        f.sync_all()?;
        drop(f);
        std::fs::rename(&tmp, path)
    })();
    if r.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    r
}

/// Bytes free for this user on the disk holding `path` (None: cannot tell).
pub fn free_space(path: &Path) -> Option<u64> {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        let c = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
        let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
        // SAFETY: `c` is a valid NUL-terminated path and `st` a writable statvfs.
        if unsafe { libc::statvfs(c.as_ptr(), &mut st) } != 0 || st.f_blocks == 0 {
            return None;
        }
        #[allow(clippy::unnecessary_cast)]
        Some(st.f_bavail as u64 * st.f_frsize as u64)
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        let mut free = 0u64;
        // SAFETY: `wide` is NUL-terminated; the other pointers may be null.
        let ok = unsafe {
            windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
                wide.as_ptr(),
                &mut free,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        };
        (ok != 0).then_some(free)
    }
}

/// This computer's network name (for the device name the server shows).
pub fn hostname() -> String {
    #[cfg(unix)]
    {
        let mut buf = [0u8; 256];
        // SAFETY: the buffer is writable and its length is passed.
        if unsafe { libc::gethostname(buf.as_mut_ptr().cast(), buf.len()) } == 0 {
            let n = buf.iter().position(|b| *b == 0).unwrap_or(buf.len());
            return String::from_utf8_lossy(&buf[..n]).to_string();
        }
        String::from("computer")
    }
    #[cfg(windows)]
    {
        std::env::var("COMPUTERNAME").unwrap_or_else(|_| "computer".into())
    }
}
