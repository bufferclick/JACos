#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")

mod memory;

use std::{thread, time::Duration};
use tauri::{webview::PageLoadEvent, Manager};

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let main_window = app.get_webview_window("main");
            let splash_window = app.get_webview_window("splashscreen");

            if let Some(main_window) = main_window {
                let splash_on_load = splash_window.clone();
                main_window.on_page_load(move |window, payload| {
                    if matches!(payload.event(), PageLoadEvent::Finished) {
                        let _ = window.show();
                        let _ = window.set_focus();
                        if let Some(splash) = &splash_on_load {
                            let _ = splash.close();
                        }
                    }
                });

                // If WebView2 never reports a completed navigation, do not leave
                // the startup card covering the app forever. The bundled shell
                // is local, so this is only a last-resort failure path.
                if let Some(splash) = splash_window {
                    let main_timeout = main_window.clone();
                    thread::spawn(move || {
                        thread::sleep(Duration::from_secs(15));
                        let _ = main_timeout.show();
                        let _ = splash.close();
                    });
                } else {
                    let _ = main_window.show();
                }
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![memory::get_memory_usage])
        .run(tauri::generate_context!())
        .expect("failed to run JACos");
}
