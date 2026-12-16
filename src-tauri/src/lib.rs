mod library;
mod remote;
mod speech;
mod tts;

use library::LibraryScriptItem;
use remote::{start_remote_server, RemoteInfo, RemoteServerState, RemoteSyncState};
use std::sync::Arc;
use tauri::{AppHandle, Manager, RunEvent, State, Window};
use tts::{TtsManager, TtsPluginStatus, TtsSynthesizeResult, VoiceProfile, VoiceSample};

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

#[tauri::command]
async fn tts_get_status(tts_mgr: State<'_, Arc<TtsManager>>) -> Result<TtsPluginStatus, String> {
    Ok(tts_mgr.get_status().await)
}

#[tauri::command]
async fn tts_install_plugin(
    app: AppHandle,
    tts_mgr: State<'_, Arc<TtsManager>>,
    use_mirror: Option<bool>,
    model_id: Option<String>,
) -> Result<(), String> {
    let mgr = Arc::clone(&tts_mgr);
    mgr.install_plugin(app, use_mirror.unwrap_or(true), model_id)
        .await
}

#[tauri::command]
fn tts_uninstall_plugin(
    tts_mgr: State<'_, Arc<TtsManager>>,
    remove_voice_profile: Option<bool>,
) -> Result<(), String> {
    tts_mgr.uninstall_plugin(remove_voice_profile.unwrap_or(false))
}

#[tauri::command]
async fn tts_start_service(tts_mgr: State<'_, Arc<TtsManager>>) -> Result<u16, String> {
    tts_mgr.ensure_service_running().await
}

#[tauri::command]
fn tts_stop_service(tts_mgr: State<'_, Arc<TtsManager>>) {
    tts_mgr.stop_service();
}

#[tauri::command]
async fn tts_synthesize(
    tts_mgr: State<'_, Arc<TtsManager>>,
    text: String,
    speed: Option<f32>,
) -> Result<TtsSynthesizeResult, String> {
    tts_mgr.synthesize(text, speed.unwrap_or(1.0)).await
}

#[tauri::command]
fn voice_start_native_recording(
    app: AppHandle,
    tts_mgr: State<'_, Arc<TtsManager>>,
) -> Result<(), String> {
    let path = tts_mgr.pending_wav_path();
    tts::start_native_recording(app, &path)
}

#[tauri::command]
fn voice_stop_native_recording() {
    tts::stop_native_recording();
}

#[tauri::command]
fn voice_cancel_native_recording() {
    tts::cancel_native_recording();
}

#[tauri::command]
fn voice_commit_native_recording(
    tts_mgr: State<'_, Arc<TtsManager>>,
    preset_id: String,
    ref_text: String,
    duration_sec: f64,
) -> Result<VoiceProfile, String> {
    tts_mgr.commit_native_recording(preset_id, ref_text, duration_sec)
}

#[tauri::command]
fn voice_save_wav_base64(
    tts_mgr: State<'_, Arc<TtsManager>>,
    wav_base64: String,
    preset_id: String,
    ref_text: String,
    duration_sec: f64,
) -> Result<VoiceProfile, String> {
    tts_mgr.save_wav_base64(wav_base64, preset_id, ref_text, duration_sec)
}

#[tauri::command]
fn voice_get_sample_audio(
    tts_mgr: State<'_, Arc<TtsManager>>,
    pending: Option<bool>,
) -> Result<String, String> {
    tts_mgr.read_sample_audio_base64(pending.unwrap_or(false))
}

#[tauri::command]
fn voice_delete_profile(tts_mgr: State<'_, Arc<TtsManager>>) -> Result<(), String> {
    tts_mgr.delete_profile()
}

#[tauri::command]
fn speech_reset_capture() {
    speech::reset_capture_buffer();
}

#[tauri::command]
fn voice_capture_daily_sample(
    tts_mgr: State<'_, Arc<TtsManager>>,
    ref_text: String,
) -> Result<Option<VoiceSample>, String> {
    tts_mgr.capture_daily_sample(ref_text)
}

#[tauri::command]
fn voice_get_daily_sample_audio(
    tts_mgr: State<'_, Arc<TtsManager>>,
    sample_id: String,
) -> Result<String, String> {
    tts_mgr.read_daily_sample_audio_base64(&sample_id)
}

#[tauri::command]
fn voice_activate_daily_sample(
    tts_mgr: State<'_, Arc<TtsManager>>,
    sample_id: String,
) -> Result<VoiceProfile, String> {
    tts_mgr.activate_daily_sample(&sample_id)
}

#[tauri::command]
fn voice_delete_daily_sample(
    tts_mgr: State<'_, Arc<TtsManager>>,
    sample_id: String,
) -> Result<(), String> {
    tts_mgr.delete_daily_sample(&sample_id)
}

#[tauri::command]
fn read_clipboard_text() -> Result<String, String> {
    library::read_clipboard_text()
}

#[tauri::command]
fn pick_library_folder() -> Result<Option<String>, String> {
    library::pick_library_folder()
}

#[tauri::command]
fn scan_script_library(root_dir: String) -> Result<Vec<LibraryScriptItem>, String> {
    library::scan_script_library(&root_dir)
}

#[tauri::command]
fn read_library_script(root_dir: String, rel_path: String) -> Result<String, String> {
    library::read_library_script(&root_dir, &rel_path)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            let remote_state = start_remote_server(app.handle().clone());
            app.manage(remote_state);

            let tts_manager = Arc::new(TtsManager::new(app.handle()));
            app.manage(tts_manager);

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
            stop_speech_recognition,
            tts_get_status,
            tts_install_plugin,
            tts_uninstall_plugin,
            tts_start_service,
            tts_stop_service,
            tts_synthesize,
            voice_start_native_recording,
            voice_stop_native_recording,
            voice_cancel_native_recording,
            voice_commit_native_recording,
            voice_save_wav_base64,
            voice_get_sample_audio,
            voice_delete_profile,
            speech_reset_capture,
            voice_capture_daily_sample,
            voice_get_daily_sample_audio,
            voice_activate_daily_sample,
            voice_delete_daily_sample,
            read_clipboard_text,
            pick_library_folder,
            scan_script_library,
            read_library_script
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            if let Some(tts_mgr) = app_handle.try_state::<Arc<TtsManager>>() {
                tts_mgr.stop_service();
            }
        }
    });
}
