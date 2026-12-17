//! Settings, sync state, activity and conflicts as JSON files in the app's data folder (port of src/main/store.ts).
//! Device tokens are not here: they live in the platform's secret store (see `app`).

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::accounts::{Settings, parse_settings};
use crate::sync_types::{Activity, SyncState, pack_state, unpack_state};

/// Files edited in two places whose two copies are both kept, until someone decides (the Conflicts page).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Conflict {
    pub path: String,
    pub copy: String,
    pub time: i64,
}

pub struct Store {
    dir: PathBuf,
    /// Writes to one file run one after the other, in call order: two saves in flight could otherwise finish in the
    /// wrong order and put an older sync state back. The content is taken at call time.
    queues: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
}

fn state_name(id: &str) -> String {
    format!("sync-state-{id}.json")
}
fn activity_name(id: &str) -> String {
    format!("activity-{id}.json")
}
fn conflicts_name(id: &str) -> String {
    format!("conflicts-{id}.json")
}

impl Store {
    pub fn new(dir: impl Into<PathBuf>) -> Arc<Store> {
        Arc::new(Store {
            dir: dir.into(),
            queues: Mutex::default(),
        })
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    fn file(&self, name: &str) -> PathBuf {
        self.dir.join(name)
    }

    fn queue(&self, name: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.queues
            .lock()
            .unwrap()
            .entry(name.to_string())
            .or_default()
            .clone()
    }

    pub fn read_json(&self, name: &str) -> Option<Value> {
        serde_json::from_slice(&std::fs::read(self.file(name)).ok()?).ok()
    }

    /// Atomic and durable (temp file, fsync, rename), mode 0600, in call order per file.
    pub async fn write_json(&self, name: &str, data: &Value) -> io::Result<()> {
        let text = data.to_string().into_bytes();
        let q = self.queue(name);
        let _turn = q.lock().await;
        let path = self.file(name);
        tokio::task::spawn_blocking(move || crate::fsx::write_atomic(&path, &text))
            .await
            .map_err(io::Error::other)?
    }

    /// After any write still in flight, so a late write cannot bring the old file back.
    pub async fn remove(&self, name: &str) {
        let q = self.queue(name);
        let _turn = q.lock().await;
        let _ = tokio::fs::remove_file(self.file(name)).await;
    }

    /// Settings of every account (a one-account file of 1.4 or older is read too).
    pub fn load_settings(&self) -> Settings {
        parse_settings(&self.read_json("settings.json").unwrap_or(Value::Null))
    }

    /// A session-only account's token never reaches the file; tokens in the secret store neither.
    pub async fn save_settings(&self, s: &Settings) -> io::Result<()> {
        let mut s = s.clone();
        for a in &mut s.accounts {
            if a.session_only || a.token_stored {
                a.token = None;
                a.token_encrypted = None;
            }
        }
        self.write_json(
            "settings.json",
            &serde_json::to_value(&s).map_err(io::Error::other)?,
        )
        .await
    }

    pub fn load_state(&self, id: &str) -> Option<SyncState> {
        unpack_state(&self.read_json(&state_name(id))?)
    }
    pub async fn save_state(&self, id: &str, s: &SyncState) -> io::Result<()> {
        self.write_json(&state_name(id), &pack_state(s)).await
    }
    pub async fn clear_state(&self, id: &str) {
        self.remove(&state_name(id)).await
    }

    /// What happened in an account, newest first.
    pub fn load_activity(&self, id: &str) -> Vec<Activity> {
        match self.read_json(&activity_name(id)) {
            Some(Value::Array(list)) => list
                .into_iter()
                .filter_map(|x| serde_json::from_value(x).ok())
                .collect(),
            _ => vec![],
        }
    }
    pub async fn save_activity(&self, id: &str, list: &[Activity]) -> io::Result<()> {
        self.write_json(
            &activity_name(id),
            &serde_json::to_value(list).map_err(io::Error::other)?,
        )
        .await
    }
    pub async fn clear_activity(&self, id: &str) {
        self.remove(&activity_name(id)).await
    }

    /// None: no file yet.
    pub fn load_conflicts(&self, id: &str) -> Option<Vec<Conflict>> {
        match self.read_json(&conflicts_name(id))? {
            Value::Array(list) => Some(
                list.into_iter()
                    .filter_map(|x| serde_json::from_value(x).ok())
                    .collect(),
            ),
            _ => None,
        }
    }
    pub async fn save_conflicts(&self, id: &str, list: &[Conflict]) -> io::Result<()> {
        self.write_json(
            &conflicts_name(id),
            &serde_json::to_value(list).map_err(io::Error::other)?,
        )
        .await
    }
    pub async fn clear_conflicts(&self, id: &str) {
        self.remove(&conflicts_name(id)).await
    }
}
