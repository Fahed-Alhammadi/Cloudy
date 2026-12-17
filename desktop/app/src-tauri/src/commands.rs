//! The pages' one command: `cloudy(name, args)`, the call names and positional arguments of the Electron `cloudy`
//! IPC channel (ui/bridge.js keeps `window.cloudy.call(name, ...args)`). The window may make every core call; the
//! Windows tray panel only its own three (`flyout`, `flyoutHeight`, `flyoutDo`), as in Electron.

use std::sync::Arc;

use serde_json::Value;
use tauri::{State, WebviewWindow};

use crate::shell::{MAIN, Shell};
use crate::{dialogs, flyout};

#[tauri::command]
pub async fn cloudy(
    window: WebviewWindow,
    shell: State<'_, Arc<Shell>>,
    name: String,
    args: Vec<Value>,
) -> Result<Value, String> {
    let shell = shell.inner().clone();
    if args.len() > 16 || name.len() > 64 {
        return Err("bad argument".into());
    }
    match window.label() {
        flyout::LABEL => match name.as_str() {
            "flyout" => shell.core().await.call("flyout", args).await,
            "flyoutHeight" => {
                flyout::height(&shell, args.first().and_then(Value::as_f64));
                Ok(Value::Null)
            }
            "flyoutDo" => flyout::act(&shell, args).await,
            _ => Err("not allowed here".into()),
        },
        MAIN => match name.as_str() {
            // The page's questions and notes (ui/bridge.js `ask`, `tell`): native dialogs on the window.
            "ask" | "tell" => {
                let s = |i: usize| args.get(i).and_then(Value::as_str).map(str::to_string);
                let text = s(0).unwrap_or_default();
                let asking = name == "ask";
                let ok = s(1).unwrap_or_else(|| "OK".into());
                let cancel = asking.then(|| s(2).unwrap_or_else(|| "Cancel".into()));
                let yes = dialogs::ask(&shell.app, text, ok, cancel, asking)
                    .await
                    .unwrap_or(false);
                Ok(Value::Bool(yes))
            }
            _ => shell.core().await.call(&name, args).await,
        },
        _ => Err("not allowed here".into()),
    }
}
