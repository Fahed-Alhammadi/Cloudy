//! Cloudy desktop core: the sync engine, the server API, accounts and the app logic of the Tauri app (macOS, Windows,
//! Linux). No UI and no platform code: the shell gives the core a [`app::Platform`].

pub mod accounts;
pub mod api;
pub mod app;
pub mod error;
pub mod finder;
pub mod fsx;
pub mod ignore;
pub mod store;
pub mod sync;
pub mod sync_types;
pub mod throttle;
