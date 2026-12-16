use serde::Serialize;
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechTranscriptEvent {
    pub text: String,
    pub is_final: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechStatusEvent {
    pub state: String,
    pub message: String,
}

#[cfg(target_os = "macos")]
mod platform {
    use super::*;
    use std::ffi::{CStr, CString};
    use std::os::raw::c_char;
    use std::sync::{Mutex, OnceLock};

    type SpeechResultCallback = extern "C" fn(*const c_char, bool);
    type SpeechStatusCallback = extern "C" fn(*const c_char, *const c_char);

    extern "C" {
        fn speech_start(
            locale_ptr: *const c_char,
            on_result: SpeechResultCallback,
            on_status: SpeechStatusCallback,
        );
        fn speech_stop();
        fn speech_is_available() -> bool;
        fn speech_reset_capture_buffer();
        fn speech_export_capture_wav(
            output_path_ptr: *const c_char,
            min_duration_sec: f64,
            out_duration_ptr: *mut f64,
            out_quality_ptr: *mut u8,
        ) -> bool;
    }

    static APP_HANDLE: OnceLock<Mutex<Option<AppHandle>>> = OnceLock::new();

    fn app_slot() -> &'static Mutex<Option<AppHandle>> {
        APP_HANDLE.get_or_init(|| Mutex::new(None))
    }

    extern "C" fn handle_result(text_ptr: *const c_char, is_final: bool) {
        if text_ptr.is_null() {
            return;
        }
        let text = unsafe { CStr::from_ptr(text_ptr) }
            .to_string_lossy()
            .into_owned();
        if let Ok(guard) = app_slot().lock() {
            if let Some(app) = guard.as_ref() {
                let _ = app.emit(
                    "speech-transcript",
                    SpeechTranscriptEvent { text, is_final },
                );
            }
        }
    }

    extern "C" fn handle_status(state_ptr: *const c_char, msg_ptr: *const c_char) {
        let state = if state_ptr.is_null() {
            String::new()
        } else {
            unsafe { CStr::from_ptr(state_ptr) }
                .to_string_lossy()
                .into_owned()
        };
        let message = if msg_ptr.is_null() {
            String::new()
        } else {
            unsafe { CStr::from_ptr(msg_ptr) }
                .to_string_lossy()
                .into_owned()
        };
        if let Ok(guard) = app_slot().lock() {
            if let Some(app) = guard.as_ref() {
                let _ = app.emit("speech-status", SpeechStatusEvent { state, message });
            }
        }
    }

    pub fn is_supported() -> bool {
        unsafe { speech_is_available() }
    }

    pub fn start(app: AppHandle, locale: String) -> Result<(), String> {
        if let Ok(mut guard) = app_slot().lock() {
            *guard = Some(app);
        }
        let c_locale = CString::new(locale).map_err(|e| e.to_string())?;
        unsafe {
            speech_start(c_locale.as_ptr(), handle_result, handle_status);
        }
        Ok(())
    }

    pub fn stop() {
        unsafe {
            speech_stop();
        }
    }

    pub fn reset_capture_buffer() {
        unsafe {
            speech_reset_capture_buffer();
        }
    }

    pub fn export_capture_wav(path: &std::path::Path, min_duration_sec: f64) -> Option<(f64, u8)> {
        let c_path = CString::new(path.to_string_lossy().as_ref()).ok()?;
        let mut dur: f64 = 0.0;
        let mut quality: u8 = 0;
        let ok = unsafe {
            speech_export_capture_wav(
                c_path.as_ptr(),
                min_duration_sec,
                &mut dur as *mut f64,
                &mut quality as *mut u8,
            )
        };
        if ok {
            Some((dur, quality))
        } else {
            None
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use super::*;

    pub fn is_supported() -> bool {
        false
    }

    pub fn start(app: AppHandle, _locale: String) -> Result<(), String> {
        let _ = app.emit(
            "speech-status",
            SpeechStatusEvent {
                state: "error".to_string(),
                message: "原生语音跟随目前优先支持 macOS，Windows 离线模型将在后续版本接入。".to_string(),
            },
        );
        Err("当前平台暂未内置原生语音识别".to_string())
    }

    pub fn stop() {}

    pub fn reset_capture_buffer() {}

    pub fn export_capture_wav(_path: &std::path::Path, _min_duration_sec: f64) -> Option<(f64, u8)> {
        None
    }
}

pub fn is_speech_supported() -> bool {
    platform::is_supported()
}

pub fn start_speech(app: AppHandle, locale: String) -> Result<(), String> {
    platform::start(app, locale)
}

pub fn stop_speech() {
    platform::stop();
}

pub fn reset_capture_buffer() {
    platform::reset_capture_buffer();
}

pub fn export_capture_wav(path: &std::path::Path, min_duration_sec: f64) -> Option<(f64, u8)> {
    platform::export_capture_wav(path, min_duration_sec)
}
