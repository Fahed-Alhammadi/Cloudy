//! Cloudy desktop core: the sync engine, the server API, accounts and the app logic shared by the native Mac app
//! (through `cloudy-core-ffi`) and the Tauri app for Windows and Linux. No UI and no platform code: the shells give
//! the core a [`app::Platform`].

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
