mod remote;
mod speech;

use remote::{start_remote_server, RemoteInfo, RemoteServerState, RemoteSyncState};
use std::sync::Arc;
use tauri::{AppHandle, Manager, State, Window};

#[tauri::command]
fn set_stealth_mode(window: Window, enabled: bool) -> Result<(), String> {
    window
        .set_content_protected(enabled)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn set_always_on_top(window: Window, enabled: bool) -> Result<(), String> {
    window
        .set_always_on_top(enabled)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn set_click_through(window: Window, enabled: bool) -> Result<(), String> {
    window
        .set_ignore_cursor_events(enabled)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_remote_info(remote: State<'_, Arc<RemoteServerState>>) -> RemoteInfo {
    remote.info()
}

#[tauri::command]
fn sync_remote_state(remote: State<'_, Arc<RemoteServerState>>, state: RemoteSyncState) {
    remote.update_state(state);
}

#[tauri::command]
fn is_speech_supported() -> bool {
    speech::is_speech_supported()
}

#[tauri::command]
fn start_speech_recognition(app: AppHandle, locale: Option<String>) -> Result<(), String> {
    speech::start_speech(app, locale.unwrap_or_else(|| "zh-CN".to_string()))
}

#[tauri::command]
fn stop_speech_recognition() {
    speech::stop_speech();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            let remote_state = start_remote_server(app.handle().clone());
            app.manage(remote_state);

            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_content_protected(false);
                let _ = window.set_always_on_top(false);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            set_stealth_mode,
            set_always_on_top,
            set_click_through,
            get_remote_info,
            sync_remote_state,
            is_speech_supported,
            start_speech_recognition,
            stop_speech_recognition
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
