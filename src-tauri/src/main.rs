#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod memory;

use std::{thread, time::Duration};
use tauri::{AppHandle, Manager, WebviewWindow};

/// Show the desktop window only after React has committed its first themed UI.
#[tauri::command]
fn app_ready(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Only the main JACos window can finish startup.".to_string());
    }

    window.show().map_err(|error| error.to_string())?;
    let _ = window.set_focus();
    if let Some(splash) = app.get_webview_window("splashscreen") {
        let _ = splash.close();
    }
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            if let Some(main_window) = app.get_webview_window("main") {
                let splash_on_timeout = app.get_webview_window("splashscreen");
                let main_timeout = main_window.clone();
                thread::spawn(move || {
                    // A broken or stale frontend must not leave the splash up
                    // forever. Normal startup calls app_ready as soon as the
                    // first React tree is committed, well before this fallback.
                    thread::sleep(Duration::from_secs(15));
                    if !main_timeout.is_visible().unwrap_or(false) {
                        let _ = main_timeout.show();
                        let _ = main_timeout.set_focus();
                    }
                    if let Some(splash) = splash_on_timeout {
                        let _ = splash.close();
                    }
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![memory::get_memory_usage, app_ready])
        .run(tauri::generate_context!())
        .expect("failed to run JACos");
}
