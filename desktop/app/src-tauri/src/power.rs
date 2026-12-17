//! Waking from sleep: Tauri reports no power events, so a thread notices the wall clock jumping (it sleeps 30 s at a
//! time; more than 90 s passed means the computer was asleep) and asks the core for a full scan (`wake`): nothing the
//! file watcher missed while asleep stays unseen. Electron's `powerMonitor` "resume" did the same.

use std::sync::Weak;
use std::time::{Duration, SystemTime};

use crate::shell::Shell;

const TICK: Duration = Duration::from_secs(30);
const ASLEEP: Duration = Duration::from_secs(90);

pub fn watch(shell: Weak<Shell>) {
    let spawned = std::thread::Builder::new()
        .name("cloudy-wake".into())
        .spawn(move || {
            let mut last = SystemTime::now();
            loop {
                std::thread::sleep(TICK);
                let now = SystemTime::now();
                let gap = now.duration_since(last).unwrap_or_default();
                last = now;
                let Some(shell) = shell.upgrade() else { return };
                if slept(gap) {
                    shell.spawn_call("wake", vec![]);
                }
            }
        });
    if let Err(e) = spawned {
        eprintln!("Cloudy: wake watcher: {e}");
    }
}

/// Whether a 30-second sleep that took `gap` of wall-clock time had the computer asleep in between.
fn slept(gap: Duration) -> bool {
    gap > TICK + ASLEEP
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_long_gap_counts_as_sleep() {
        assert!(!slept(Duration::from_secs(30)));
        assert!(!slept(Duration::from_secs(100)));
        assert!(slept(Duration::from_secs(600)));
    }
}
