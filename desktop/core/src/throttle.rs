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
        self.take_turn(n, cancel).await.map(|_| ())
    }

    /// `take`, returning the turn so that a transfer cancelled after it got its turn can `give_back` the rest.
    pub async fn take_turn(
        &self,
        n: u64,
        cancel: Option<&CancellationToken>,
    ) -> Result<Option<Turn>, Cancelled> {
        let turn = {
            let mut s = self.st.lock().unwrap();
            if s.rate == 0.0 || n == 0 {
                return Ok(None);
            }
            let now = now_ms();
            let start = now.max(s.next);
            s.next = start + (n as f64 / s.rate) * 1000.0;
            Turn {
                start,
                end: s.next,
                epoch: s.epoch,
            }
        };
        if cancel.is_some_and(|c| c.is_cancelled()) {
            self.give_back(&turn);
            return Err(Cancelled);
        }
        loop {
            let wait = turn.start - now_ms();
            if wait <= 0.0 || self.st.lock().unwrap().epoch != turn.epoch {
                return Ok(Some(turn));
            }
            let nap = tokio::time::sleep(Duration::from_millis(wait.min(250.0).ceil() as u64));
            match cancel {
                Some(c) => tokio::select! {
                    _ = nap => {}
                    _ = c.cancelled() => {
                        self.give_back(&turn);
                        return Err(Cancelled);
                    }
                },
                None => nap.await,
            }
        }
    }

    /// A cancelled transfer gives back the time of its turn it did not use, when no later turn was handed out after
    /// it (else a cancelled 90 MB batch at 1 MB/s would hold every later transfer for 90 s).
    pub fn give_back(&self, turn: &Turn) {
        let mut s = self.st.lock().unwrap();
        if s.epoch == turn.epoch && s.next == turn.end {
            s.next = turn.start.max(now_ms()).min(turn.end);
        }
    }
}

/// One transfer's turn on a `Limiter` (ms on the limiter's clock).
#[derive(Debug, Clone, Copy)]
pub struct Turn {
    start: f64,
    end: f64,
    epoch: u64,
}

pub static UPLOAD_LIMIT: Limiter = Limiter::new();
pub static DOWNLOAD_LIMIT: Limiter = Limiter::new();

#[cfg(test)]
mod tests {
    use super::Limiter;
    use std::time::{Duration, Instant};
    use tokio_util::sync::CancellationToken;

    #[tokio::test]
    async fn a_cancelled_turn_gives_its_time_back() {
        let l = Limiter::new();
        l.set(1024.0 * 1024.0); // 1 MiB/s
        // A 90 MiB batch gets the line at once, then is cancelled while it is sent.
        let turn = l.take_turn(90 << 20, None).await.unwrap().unwrap();
        l.give_back(&turn);
        let t0 = Instant::now();
        l.take(1024, None).await.unwrap();
        assert!(t0.elapsed() < Duration::from_millis(200));

        // Cancelled while waiting for its turn: the next one does not wait for it either.
        let _first = l.take_turn(512 << 10, None).await.unwrap(); // the line is busy for 0.5 s
        let cancel = CancellationToken::new();
        cancel.cancel();
        assert!(l.take(90 << 20, Some(&cancel)).await.is_err());
        let t0 = Instant::now();
        l.take(1024, None).await.unwrap();
        assert!(
            t0.elapsed() < Duration::from_millis(900),
            "waited {:?}",
            t0.elapsed()
        );

        // Not the newest turn any more: nothing is given back (the later one keeps its place).
        let a = l.take_turn(1 << 20, None).await.unwrap().unwrap();
        let before = l.st.lock().unwrap().next;
        let _ = tokio::time::timeout(Duration::from_millis(1), l.take(1024, None)).await;
        let after = l.st.lock().unwrap().next;
        assert!(after > before);
        l.give_back(&a);
        assert_eq!(l.st.lock().unwrap().next, after);
    }
}
