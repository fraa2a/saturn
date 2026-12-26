//! The app's shell: the window, what only the system can do, and the link to the engine.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod engine;
mod system;

use std::sync::Arc;

use engine::Engine;
use serde_json::{Value, value::RawValue};
use tauri::{
    AppHandle, Manager, State, Url, WebviewWindow, WebviewWindowBuilder,
    ipc::Channel,
    webview::{NewWindowResponse, PageLoadEvent},
};

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            focus_window(app)
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            app.manage(Arc::new(Engine::new(app.handle())?));
            create_window(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![connect, request])
        .run(tauri::generate_context!())
        .expect("failed to run Saturn");
}

/// Called once by each page that loads. The news of the engine go to the last one.
#[tauri::command]
fn connect(engine: State<'_, Arc<Engine>>, news: Channel<Box<RawValue>>) {
    engine.connect(news);
}

/// The page's requests: the system's are done here, the others by the engine.
#[tauri::command]
async fn request(
    window: WebviewWindow,
    engine: State<'_, Arc<Engine>>,
    name: String,
    args: Vec<Value>,
) -> Result<Box<RawValue>, String> {
    match system::answer(&window, &name, &args) {
        Some(result) => {
            serde_json::value::to_raw_value(&result?).map_err(|error| error.to_string())
        }
        None => engine.request(&name, &args).await,
    }
}

fn create_window(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let config = app.config();
    let origin = if tauri::is_dev() {
        config.build.dev_url.clone().ok_or("Missing devUrl")?
    } else {
        Url::parse("http://tauri.localhost")?
    };
    let handle = app.handle().clone();
    WebviewWindowBuilder::from_config(app, &config.app.windows[0])?
        // Links open in the browser: the page itself never goes anywhere.
        .on_navigation(move |url| {
            let is_own = url.origin() == origin.origin();
            if !is_own {
                system::open_link(&handle, url.as_str());
            }
            is_own
        })
        .on_new_window({
            let handle = app.handle().clone();
            move |url, _| {
                system::open_link(&handle, url.as_str());
                NewWindowResponse::Deny
            }
        })
        .on_page_load(|window, load| {
            if load.event() == PageLoadEvent::Finished {
                let _ = window.show();
            }
        })
        .build()?;
    Ok(())
}

pub fn focus_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}
