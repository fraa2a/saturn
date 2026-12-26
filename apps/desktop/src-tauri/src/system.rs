//! The page's requests that only the system can answer. The contract is `SystemRequests` in src/shared/api.ts.

use std::sync::Arc;

use serde_json::{Value, json, value::to_raw_value};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, FilePath};
use tauri_plugin_opener::OpenerExt;
use tauri_winrt_notification::Toast;

use crate::{engine::Engine, focus_window};

/// Answers a request, or returns None when it is the engine's.
pub fn answer(window: &WebviewWindow, name: &str, args: &[Value]) -> Option<Result<Value, String>> {
    let app = window.app_handle();
    let text = |index: usize| args.get(index).and_then(Value::as_str).unwrap_or_default();
    Some(match name {
        "trashConversation" => done(trash::delete(text(0))),
        "chooseFolder" => {
            let chosen = app
                .dialog()
                .file()
                .set_parent(window)
                .blocking_pick_folder();
            Ok(json!(chosen.map(|path| path.to_string())))
        }
        "chooseFiles" => {
            let files = app
                .dialog()
                .file()
                .set_parent(window)
                .set_directory(text(0));
            let chosen = files.blocking_pick_files().unwrap_or_default();
            Ok(json!(
                chosen.iter().map(FilePath::to_string).collect::<Vec<_>>()
            ))
        }
        "copiedFiles" => Ok(json!(copied_files())),
        "openPath" => done(app.opener().open_path(text(0), None::<&str>)),
        "showInFolder" => done(app.opener().reveal_item_in_dir(text(0))),
        "openLink" => {
            open_link(app, text(0));
            Ok(Value::Null)
        }
        "notify" => {
            if window.is_focused().unwrap_or(false) {
                return Some(Ok(Value::Null));
            }
            done(notify(app, text(0), text(1), text(2)))
        }
        _ => return None,
    })
}

/// Addresses come from models and web pages: only the web's own are opened.
pub fn open_link(app: &AppHandle, url: &str) {
    if ["https:", "http:", "mailto:"]
        .iter()
        .any(|scheme| url.starts_with(scheme))
    {
        let _ = app.opener().open_url(url, None::<&str>);
    }
}

fn done(result: Result<(), impl ToString>) -> Result<Value, String> {
    result
        .map(|()| Value::Null)
        .map_err(|error| error.to_string())
}

/// Paths of the files on the clipboard. A picture copied from a page or a program has none.
fn copied_files() -> Vec<String> {
    let files = arboard::Clipboard::new().and_then(|mut clipboard| clipboard.get().file_list());
    let files = files.unwrap_or_default();
    files
        .iter()
        .map(|path| path.to_string_lossy().into_owned())
        .collect()
}

fn notify(
    app: &AppHandle,
    title: &str,
    body: &str,
    conversation: &str,
) -> tauri_winrt_notification::Result<()> {
    // Windows shows notifications of known apps only, and Saturn becomes one with its installer.
    let sender = if tauri::is_dev() {
        Toast::POWERSHELL_APP_ID
    } else {
        &app.config().identifier
    };
    let open = to_raw_value(&json!({ "kind": "open_conversation", "path": conversation }));
    let app = app.clone();
    Toast::new(sender)
        .title(title)
        .text1(body)
        .on_activated(move |_| {
            focus_window(&app);
            if let Ok(open) = &open {
                app.state::<Arc<Engine>>().push(open);
            }
            Ok(())
        })
        .show()
}
