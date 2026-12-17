//! Speed limits (Settings → Sync), one for uploads and one for downloads, shared by every account and every
//! transfer: together they send (or read) no faster than the limit.

use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;

static START: LazyLock<Instant> = LazyLock::new(Instant::now);

fn now_ms() -> f64 {
    START.elapsed().as_secs_f64() * 1000.0
}

#[derive(Default)]
struct State {
    rate: f64,  // bytes per second, 0 = no limit
    next: f64,  // when the line is free again (ms)
    epoch: u64, // bumped by every change: callers waiting under an old limit stop waiting
}

/// The wait was cancelled.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Cancelled;

#[derive(Default)]
pub struct Limiter {
    st: Mutex<State>,
}

impl Limiter {
    pub const fn new() -> Limiter {
        Limiter {
            st: Mutex::new(State {
                rate: 0.0,
                next: 0.0,
                epoch: 0,
            }),
        }
    }

    /// Bytes per second; 0 (or less) = no limit. Applies at once, also to transfers already running.
    pub fn set(&self, rate: f64) {
        let r = if rate > 0.0 { rate } else { 0.0 };
        let mut s = self.st.lock().unwrap();
        if r == s.rate {
            return;
        }
        s.rate = r;
        s.next = 0.0;
        s.epoch += 1;
    }

    pub fn limit(&self) -> f64 {
        self.st.lock().unwrap().rate
    }

    /// How much to send in one request under the limit: about a second's worth (at least 256 KiB, at most `max`).
    pub fn piece(&self, max: u64) -> u64 {
        let rate = self.limit();
        if rate > 0.0 {
            max.min(256 * 1024).max(max.min(rate.floor() as u64))
        } else {
            max
        }
    }

    /// Waits for its turn to move `n` bytes. Turns are handed out in order, each as long as `n` takes at the limit.
    pub async fn take(&self, n: u64, cancel: Option<&CancellationToken>) -> Result<(), Cancelled> {
        let (start, epoch) = {
            let mut s = self.st.lock().unwrap();
            if s.rate == 0.0 || n == 0 {
                return Ok(());
            }
            let now = now_ms();
            let start = now.max(s.next);
            s.next = start + (n as f64 / s.rate) * 1000.0;
            (start, s.epoch)
        };
        if cancel.is_some_and(|c| c.is_cancelled()) {
            return Err(Cancelled);
        }
        loop {
            let wait = start - now_ms();
            if wait <= 0.0 || self.st.lock().unwrap().epoch != epoch {
                return Ok(());
            }
            let nap = tokio::time::sleep(Duration::from_millis(wait.min(250.0).ceil() as u64));
            match cancel {
                Some(c) => tokio::select! {
                    _ = nap => {}
                    _ = c.cancelled() => return Err(Cancelled),
                },
                None => nap.await,
            }
        }
    }
}

pub static UPLOAD_LIMIT: Limiter = Limiter::new();
pub static DOWNLOAD_LIMIT: Limiter = Limiter::new();
