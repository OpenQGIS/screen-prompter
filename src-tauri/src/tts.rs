use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::{Deserialize, Serialize};
use std::fs;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

const EMBEDDED_SERVER_PY: &str = include_str!("../../tts-plugin/server.py");
const EMBEDDED_PYPROJECT_TOML: &str = include_str!("../../tts-plugin/pyproject.toml");

const DEFAULT_MODEL_MAC_ARM64: &str = "mlx-community/Qwen3-TTS-12Hz-0.6B-Base-bf16";
const DEFAULT_MODEL_FALLBACK: &str = "F5-TTS";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceProfile {
    pub preset_id: String,
    pub ref_text: String,
    pub duration_sec: f64,
    pub created_at: String,
    pub audio_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceSample {
    pub id: String,
    pub ref_text: String,
    pub duration_sec: f64,
    pub quality_score: u8,
    pub created_at: String,
    pub audio_path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsPluginStatus {
    pub installed: bool,
    pub installing: bool,
    pub running: bool,
    pub model_ready: bool,
    pub model_loading: bool,
    pub model_id: String,
    pub backend: String,
    pub use_mirror: bool,
    pub disk_usage_mb: f64,
    pub profile: Option<VoiceProfile>,
    pub samples: Vec<VoiceSample>,
    pub native_recorder_supported: bool,
    pub plugin_dir: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsInstallProgressEvent {
    pub stage: String,
    pub percent: u8,
    pub message: String,
    pub done: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsSynthesizeResult {
    pub audio_base64: String,
    pub inference_seconds: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceRecordStatusEvent {
    pub state: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TtsConfig {
    model_id: String,
    use_mirror: bool,
}

impl Default for TtsConfig {
    fn default() -> Self {
        let model_id = if is_apple_silicon() {
            DEFAULT_MODEL_MAC_ARM64.to_string()
        } else {
            DEFAULT_MODEL_FALLBACK.to_string()
        };
        Self {
            model_id,
            use_mirror: true,
        }
    }
}

fn is_apple_silicon() -> bool {
    cfg!(all(target_os = "macos", target_arch = "aarch64"))
}

struct RunningProcess {
    child: Child,
    port: u16,
}

pub struct TtsManager {
    plugin_root: PathBuf,
    process: Mutex<Option<RunningProcess>>,
    installing: Mutex<bool>,
}

impl TtsManager {
    pub fn new(app: &AppHandle) -> Self {
        let base = app
            .path()
            .app_data_dir()
            .unwrap_or_else(|_| std::env::temp_dir().join("screen-prompter"));
        let plugin_root = base.join("tts-plugin");
        let _ = fs::create_dir_all(&plugin_root);
        Self {
            plugin_root,
            process: Mutex::new(None),
            installing: Mutex::new(false),
        }
    }

    fn runtime_dir(&self) -> PathBuf {
        self.plugin_root.join("runtime")
    }

    fn bin_dir(&self) -> PathBuf {
        self.plugin_root.join("bin")
    }

    fn models_dir(&self) -> PathBuf {
        self.plugin_root.join("models")
    }

    fn voices_dir(&self) -> PathBuf {
        self.plugin_root.join("voices")
    }

    fn samples_dir(&self) -> PathBuf {
        self.voices_dir().join("samples")
    }

    fn samples_index_path(&self) -> PathBuf {
        self.samples_dir().join("samples.json")
    }

    fn config_path(&self) -> PathBuf {
        self.plugin_root.join("config.json")
    }

    fn profile_meta_path(&self) -> PathBuf {
        self.voices_dir().join("default.json")
    }

    fn profile_wav_path(&self) -> PathBuf {
        self.voices_dir().join("default.wav")
    }

    pub fn pending_wav_path(&self) -> PathBuf {
        self.voices_dir().join("pending.wav")
    }

    fn venv_python_path(&self) -> PathBuf {
        if cfg!(target_os = "windows") {
            self.runtime_dir().join(".venv").join("Scripts").join("python.exe")
        } else {
            self.runtime_dir().join(".venv").join("bin").join("python")
        }
    }

    fn local_uv_path(&self) -> PathBuf {
        if cfg!(target_os = "windows") {
            self.bin_dir().join("uv.exe")
        } else {
            self.bin_dir().join("uv")
        }
    }

    fn load_config(&self) -> TtsConfig {
        fs::read_to_string(self.config_path())
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    fn save_config(&self, cfg: &TtsConfig) -> Result<(), String> {
        fs::create_dir_all(&self.plugin_root).map_err(|e| e.to_string())?;
        let text = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
        fs::write(self.config_path(), text).map_err(|e| e.to_string())
    }

    fn load_profile(&self) -> Option<VoiceProfile> {
        let wav = self.profile_wav_path();
        if !wav.is_file() {
            return None;
        }
        let raw = fs::read_to_string(self.profile_meta_path()).ok()?;
        let mut profile: VoiceProfile = serde_json::from_str(&raw).ok()?;
        profile.audio_path = wav.to_string_lossy().into_owned();
        Some(profile)
    }

    fn sync_embedded_scripts(&self) -> Result<(), String> {
        let rt = self.runtime_dir();
        fs::create_dir_all(&rt).map_err(|e| e.to_string())?;
        fs::write(rt.join("server.py"), EMBEDDED_SERVER_PY).map_err(|e| e.to_string())?;
        fs::write(rt.join("pyproject.toml"), EMBEDDED_PYPROJECT_TOML).map_err(|e| e.to_string())?;
        Ok(())
    }

    fn is_installed(&self) -> bool {
        self.venv_python_path().is_file() && self.runtime_dir().join("server.py").is_file()
    }

    fn running_port(&self) -> Option<u16> {
        let mut guard = self.process.lock().ok()?;
        if let Some(proc_info) = guard.as_mut() {
            match proc_info.child.try_wait() {
                Ok(None) => return Some(proc_info.port),
                _ => {
                    *guard = None;
                    return None;
                }
            }
        }
        None
    }

    pub fn stop_service(&self) {
        if let Ok(mut guard) = self.process.lock() {
            if let Some(mut proc_info) = guard.take() {
                let _ = proc_info.child.kill();
                let _ = proc_info.child.wait();
            }
        }
    }

    pub async fn get_status(&self) -> TtsPluginStatus {
        let cfg = self.load_config();
        let installed = self.is_installed();
        let installing = self.installing.lock().map(|g| *g).unwrap_or(false);
        let port = self.running_port();
        let mut running = false;
        let mut model_ready = false;
        let mut model_loading = false;

        if let Some(p) = port {
            if let Ok(client) = reqwest::Client::builder()
                .timeout(Duration::from_millis(800))
                .build()
            {
                if let Ok(resp) = client
                    .get(format!("http://127.0.0.1:{}/health", p))
                    .send()
                    .await
                {
                    if let Ok(v) = resp.json::<serde_json::Value>().await {
                        running = true;
                        model_ready = v.get("ready").and_then(|x| x.as_bool()).unwrap_or(false);
                        model_loading =
                            v.get("loading").and_then(|x| x.as_bool()).unwrap_or(false);
                    }
                }
            }
        }

        let disk_bytes = dir_size_bytes(&self.plugin_root);
        let disk_usage_mb = ((disk_bytes as f64) / (1024.0 * 1024.0) * 10.0).round() / 10.0;

        TtsPluginStatus {
            installed,
            installing,
            running,
            model_ready,
            model_loading,
            model_id: cfg.model_id,
            backend: if is_apple_silicon() {
                "mlx-audio (Apple Silicon Metal)".to_string()
            } else {
                "f5-tts (跨平台本地引擎)".to_string()
            },
            use_mirror: cfg.use_mirror,
            disk_usage_mb,
            profile: self.load_profile(),
            samples: self.load_daily_samples(),
            native_recorder_supported: cfg!(target_os = "macos"),
            plugin_dir: self.plugin_root.to_string_lossy().into_owned(),
        }
    }

    fn emit_progress(
        app: &AppHandle,
        stage: &str,
        percent: u8,
        message: impl Into<String>,
        done: bool,
        error: Option<String>,
    ) {
        let _ = app.emit(
            "tts-install-progress",
            TtsInstallProgressEvent {
                stage: stage.to_string(),
                percent,
                message: message.into(),
                done,
                error,
            },
        );
    }

    async fn resolve_or_download_uv(&self, app: &AppHandle) -> Result<PathBuf, String> {
        // 1. Check already bundled local uv in app data dir
        let local_uv = self.local_uv_path();
        if local_uv.is_file() {
            return Ok(local_uv);
        }

        // 2. Check if user already has uv in PATH or common locations
        let candidates = [
            PathBuf::from("uv"),
            PathBuf::from("/opt/homebrew/bin/uv"),
            PathBuf::from("/usr/local/bin/uv"),
            dirs_home_uv(),
        ];
        for cand in candidates {
            if cand.as_os_str().is_empty() {
                continue;
            }
            if let Ok(out) = Command::new(&cand).arg("--version").output() {
                if out.status.success() {
                    return Ok(cand);
                }
            }
        }

        // 3. Download standalone uv binary automatically so end users never need Python/uv
        Self::emit_progress(
            app,
            "uv",
            12,
            "正在下载独立运行时管理器 uv（免安装 Python）...",
            false,
            None,
        );
        fs::create_dir_all(self.bin_dir()).map_err(|e| e.to_string())?;

        let (archive_url, is_zip) = uv_download_url()?;
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(180))
            .build()
            .map_err(|e| e.to_string())?;

        let resp = client
            .get(&archive_url)
            .header("User-Agent", "screen-prompter-desktop")
            .send()
            .await
            .map_err(|e| format!("下载 uv 失败：{}", e))?;

        if !resp.status().is_success() {
            return Err(format!("下载 uv 返回状态码：{}", resp.status()));
        }

        let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
        let archive_path = self.bin_dir().join(if is_zip { "uv.zip" } else { "uv.tar.gz" });
        fs::write(&archive_path, &bytes).map_err(|e| e.to_string())?;

        if is_zip {
            // Windows PowerShell Expand-Archive
            let status = Command::new("powershell")
                .args([
                    "-NoProfile",
                    "-Command",
                    &format!(
                        "Expand-Archive -Path '{}' -DestinationPath '{}' -Force",
                        archive_path.display(),
                        self.bin_dir().display()
                    ),
                ])
                .status()
                .map_err(|e| format!("解压 uv 失败：{}", e))?;
            if !status.success() {
                return Err("解压 uv.zip 失败".to_string());
            }
        } else {
            let status = Command::new("tar")
                .args([
                    "-xzf",
                    archive_path.to_str().unwrap_or_default(),
                    "-C",
                    self.bin_dir().to_str().unwrap_or_default(),
                    "--strip-components=1",
                ])
                .status()
                .map_err(|e| format!("解压 uv 失败：{}", e))?;
            if !status.success() {
                return Err("解压 uv.tar.gz 失败".to_string());
            }
        }

        let _ = fs::remove_file(&archive_path);
        if !local_uv.is_file() {
            return Err("未在解压目录中找到 uv 可执行文件".to_string());
        }
        Ok(local_uv)
    }

    pub async fn install_plugin(
        self: Arc<Self>,
        app: AppHandle,
        use_mirror: bool,
        model_id: Option<String>,
    ) -> Result<(), String> {
        {
            let mut guard = self.installing.lock().map_err(|e| e.to_string())?;
            if *guard {
                return Err("正在安装本地语音组件，请稍候...".to_string());
            }
            *guard = true;
        }

        let result = self
            .run_install_steps(&app, use_mirror, model_id)
            .await;

        if let Ok(mut guard) = self.installing.lock() {
            *guard = false;
        }

        if let Err(ref err) = result {
            Self::emit_progress(
                &app,
                "error",
                0,
                format!("安装失败：{}", err),
                true,
                Some(err.clone()),
            );
        }
        result
    }

    async fn run_install_steps(
        &self,
        app: &AppHandle,
        use_mirror: bool,
        model_id: Option<String>,
    ) -> Result<(), String> {
        let mut cfg = self.load_config();
        cfg.use_mirror = use_mirror;
        if let Some(m) = model_id.filter(|s| !s.trim().is_empty()) {
            cfg.model_id = m;
        }
        self.save_config(&cfg)?;

        Self::emit_progress(app, "prepare", 5, "正在准备本地语音插件目录...", false, None);
        self.sync_embedded_scripts()?;
        fs::create_dir_all(self.models_dir()).map_err(|e| e.to_string())?;
        fs::create_dir_all(self.voices_dir()).map_err(|e| e.to_string())?;

        let uv_bin = self.resolve_or_download_uv(app).await?;

        Self::emit_progress(
            app,
            "python",
            30,
            "正在自动准备绿色独立版 Python 3.12 与声音克隆依赖（首次约需 1~3 分钟）...",
            false,
            None,
        );

        let rt_dir = self.runtime_dir();
        let python_dir = self.plugin_root.join("python");
        let uv_cache_dir = self.plugin_root.join("uv-cache");
        let mut cmd = tokio::process::Command::new(&uv_bin);
        cmd.arg("sync")
            .arg("--python")
            .arg("3.12")
            .arg("--no-dev")
            .current_dir(&rt_dir)
            .env("UV_PYTHON_INSTALL_DIR", &python_dir)
            .env("UV_CACHE_DIR", &uv_cache_dir)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        if use_mirror {
            cmd.env("UV_DEFAULT_INDEX", "https://pypi.tuna.tsinghua.edu.cn/simple");
        }

        let output = cmd
            .output()
            .await
            .map_err(|e| format!("执行 uv sync 失败：{}", e))?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let tail: String = stderr
                .lines()
                .rev()
                .take(8)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<Vec<_>>()
                .join("\n");
            return Err(format!("依赖安装失败：\n{}", tail));
        }

        Self::emit_progress(
            app,
            "ready",
            100,
            "本地声音克隆组件已就绪！首次合成将自动拉取语音模型权重。",
            true,
            None,
        );
        Ok(())
    }

    pub fn uninstall_plugin(&self, remove_voice_profile: bool) -> Result<(), String> {
        self.stop_service();
        for sub in ["runtime", "bin", "models", "python", "uv-cache"] {
            let p = self.plugin_root.join(sub);
            if p.exists() {
                let _ = fs::remove_dir_all(&p);
            }
        }
        if remove_voice_profile {
            let vp = self.voices_dir();
            if vp.exists() {
                let _ = fs::remove_dir_all(&vp);
            }
        }
        Ok(())
    }

    pub async fn ensure_service_running(&self) -> Result<u16, String> {
        if let Some(port) = self.running_port() {
            return Ok(port);
        }
        if !self.is_installed() {
            return Err("尚未安装本地声音克隆组件，请先点击「一键下载组件」".to_string());
        }

        self.sync_embedded_scripts()?;
        let cfg = self.load_config();
        let port = pick_free_port()?;
        let python_bin = self.venv_python_path();
        let server_py = self.runtime_dir().join("server.py");

        let mut cmd = Command::new(&python_bin);
        cmd.arg(&server_py)
            .arg("--host")
            .arg("127.0.0.1")
            .arg("--port")
            .arg(port.to_string())
            .arg("--model")
            .arg(&cfg.model_id)
            .current_dir(self.runtime_dir())
            .env("HF_HOME", self.models_dir())
            .env("PYTHONUNBUFFERED", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());

        if cfg.use_mirror {
            cmd.env("HF_ENDPOINT", "https://hf-mirror.com");
        }

        let child = cmd
            .spawn()
            .map_err(|e| format!("启动本地语音服务失败：{}", e))?;

        {
            let mut guard = self.process.lock().map_err(|e| e.to_string())?;
            *guard = Some(RunningProcess { child, port });
        }

        // Wait up to 15s for HTTP health endpoint to come up
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(2))
            .build()
            .map_err(|e| e.to_string())?;

        for _ in 0..50 {
            if self.running_port().is_none() {
                return Err("本地语音服务意外退出，请尝试重新安装语音组件".to_string());
            }
            if let Ok(resp) = client
                .get(format!("http://127.0.0.1:{}/health", port))
                .send()
                .await
            {
                if resp.status().is_success() {
                    return Ok(port);
                }
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
        }

        self.stop_service();
        Err("等待本地语音服务启动超时".to_string())
    }

    pub async fn synthesize(&self, text: String, speed: f32) -> Result<TtsSynthesizeResult, String> {
        let trimmed = text.trim().to_string();
        if trimmed.is_empty() {
            return Err("合成文本不能为空".to_string());
        }
        let profile = self
            .load_profile()
            .ok_or_else(|| "尚未录制音色样本，请先朗读预设校准文案建立音色档案".to_string())?;

        let port = self.ensure_service_running().await?;

        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(600))
            .build()
            .map_err(|e| e.to_string())?;

        let payload = serde_json::json!({
            "text": trimmed,
            "ref_audio": profile.audio_path,
            "ref_text": profile.ref_text,
            "speed": speed,
        });

        let resp = client
            .post(format!("http://127.0.0.1:{}/synthesize", port))
            .json(&payload)
            .send()
            .await
            .map_err(|e| format!("请求本地声音合成失败：{}", e))?;

        if !resp.status().is_success() {
            let err_text = resp.text().await.unwrap_or_default();
            return Err(format!("语音合成出错：{}", err_text));
        }

        let inference_seconds = resp
            .headers()
            .get("x-inference-seconds")
            .and_then(|h| h.to_str().ok())
            .and_then(|s| s.parse::<f64>().ok())
            .unwrap_or(0.0);

        let wav_bytes = resp.bytes().await.map_err(|e| e.to_string())?;
        Ok(TtsSynthesizeResult {
            audio_base64: BASE64.encode(&wav_bytes),
            inference_seconds,
        })
    }

    pub fn commit_native_recording(
        &self,
        preset_id: String,
        ref_text: String,
        duration_sec: f64,
    ) -> Result<VoiceProfile, String> {
        let pending = self.pending_wav_path();
        if !pending.is_file() {
            return Err("未找到刚刚录制的音频文件，请重新录制".to_string());
        }
        let dest = self.profile_wav_path();
        fs::create_dir_all(self.voices_dir()).map_err(|e| e.to_string())?;
        fs::copy(&pending, &dest).map_err(|e| format!("保存音色文件失败：{}", e))?;
        let _ = fs::remove_file(&pending);

        let profile = VoiceProfile {
            preset_id,
            ref_text,
            duration_sec,
            created_at: now_iso_string(),
            audio_path: dest.to_string_lossy().into_owned(),
        };
        let meta = serde_json::to_string_pretty(&profile).map_err(|e| e.to_string())?;
        fs::write(self.profile_meta_path(), meta).map_err(|e| e.to_string())?;
        Ok(profile)
    }

    pub fn save_wav_base64(
        &self,
        wav_base64: String,
        preset_id: String,
        ref_text: String,
        duration_sec: f64,
    ) -> Result<VoiceProfile, String> {
        let bytes = BASE64
            .decode(wav_base64.trim())
            .map_err(|e| format!("音频解码失败：{}", e))?;
        fs::create_dir_all(self.voices_dir()).map_err(|e| e.to_string())?;
        let dest = self.profile_wav_path();
        fs::write(&dest, &bytes).map_err(|e| format!("写入音色文件失败：{}", e))?;

        let profile = VoiceProfile {
            preset_id,
            ref_text,
            duration_sec,
            created_at: now_iso_string(),
            audio_path: dest.to_string_lossy().into_owned(),
        };
        let meta = serde_json::to_string_pretty(&profile).map_err(|e| e.to_string())?;
        fs::write(self.profile_meta_path(), meta).map_err(|e| e.to_string())?;
        Ok(profile)
    }

    pub fn read_sample_audio_base64(&self, pending: bool) -> Result<String, String> {
        let path = if pending {
            self.pending_wav_path()
        } else {
            self.profile_wav_path()
        };
        let bytes = fs::read(&path).map_err(|e| format!("读取音频样本失败：{}", e))?;
        Ok(BASE64.encode(&bytes))
    }

    pub fn delete_profile(&self) -> Result<(), String> {
        let _ = fs::remove_file(self.profile_wav_path());
        let _ = fs::remove_file(self.profile_meta_path());
        let _ = fs::remove_file(self.pending_wav_path());
        Ok(())
    }

    pub fn load_daily_samples(&self) -> Vec<VoiceSample> {
        let raw = match fs::read_to_string(self.samples_index_path()) {
            Ok(s) => s,
            Err(_) => return Vec::new(),
        };
        let mut items: Vec<VoiceSample> = serde_json::from_str(&raw).unwrap_or_default();
        items.retain(|s| Path::new(&s.audio_path).is_file());
        items.sort_by(|a, b| {
            b.quality_score
                .cmp(&a.quality_score)
                .then_with(|| b.created_at.cmp(&a.created_at))
        });
        items
    }

    fn save_daily_samples(&self, items: &[VoiceSample]) -> Result<(), String> {
        fs::create_dir_all(self.samples_dir()).map_err(|e| e.to_string())?;
        let text = serde_json::to_string_pretty(items).map_err(|e| e.to_string())?;
        fs::write(self.samples_index_path(), text).map_err(|e| e.to_string())
    }

    pub fn capture_daily_sample(&self, ref_text: String) -> Result<Option<VoiceSample>, String> {
        let trimmed_text = ref_text.trim().to_string();
        if trimmed_text.chars().count() < 12 {
            crate::speech::reset_capture_buffer();
            return Ok(None);
        }

        fs::create_dir_all(self.samples_dir()).map_err(|e| e.to_string())?;
        let ts = now_iso_string();
        let id = format!("sample_{}", ts);
        let wav_path = self.samples_dir().join(format!("{}.wav", id));

        let Some((duration_sec, quality_score)) =
            crate::speech::export_capture_wav(&wav_path, 4.5)
        else {
            return Ok(None);
        };

        let sample = VoiceSample {
            id: id.clone(),
            ref_text: trimmed_text,
            duration_sec: (duration_sec * 10.0).round() / 10.0,
            quality_score,
            created_at: ts,
            audio_path: wav_path.to_string_lossy().into_owned(),
        };

        let mut items = self.load_daily_samples();
        // Avoid duplicating exact same ref_text: replace if new one is better or newer
        if let Some(pos) = items.iter().position(|s| s.ref_text == sample.ref_text) {
            if sample.quality_score >= items[pos].quality_score {
                let old = items.remove(pos);
                let _ = fs::remove_file(&old.audio_path);
            } else {
                let _ = fs::remove_file(&wav_path);
                return Ok(None);
            }
        }
        items.push(sample.clone());
        items.sort_by(|a, b| {
            b.quality_score
                .cmp(&a.quality_score)
                .then_with(|| b.created_at.cmp(&a.created_at))
        });

        // Keep top 8 highest-quality samples to stay lightweight on disk
        while items.len() > 8 {
            if let Some(dropped) = items.pop() {
                let _ = fs::remove_file(&dropped.audio_path);
            }
        }

        self.save_daily_samples(&items)?;
        Ok(Some(sample))
    }

    pub fn read_daily_sample_audio_base64(&self, sample_id: &str) -> Result<String, String> {
        let items = self.load_daily_samples();
        let sample = items
            .into_iter()
            .find(|s| s.id == sample_id)
            .ok_or_else(|| "未找到该音色样本".to_string())?;
        let bytes = fs::read(&sample.audio_path).map_err(|e| format!("读取样本失败：{}", e))?;
        Ok(BASE64.encode(&bytes))
    }

    pub fn activate_daily_sample(&self, sample_id: &str) -> Result<VoiceProfile, String> {
        let items = self.load_daily_samples();
        let sample = items
            .into_iter()
            .find(|s| s.id == sample_id)
            .ok_or_else(|| "未找到该音色样本".to_string())?;

        fs::create_dir_all(self.voices_dir()).map_err(|e| e.to_string())?;
        let target_wav = self.profile_wav_path();
        fs::copy(&sample.audio_path, &target_wav)
            .map_err(|e| format!("启用音色样本失败：{}", e))?;

        let profile = VoiceProfile {
            preset_id: format!("daily:{}", sample.id),
            ref_text: sample.ref_text,
            duration_sec: sample.duration_sec,
            created_at: now_iso_string(),
            audio_path: target_wav.to_string_lossy().into_owned(),
        };
        let meta = serde_json::to_string_pretty(&profile).map_err(|e| e.to_string())?;
        fs::write(self.profile_meta_path(), meta).map_err(|e| e.to_string())?;
        Ok(profile)
    }

    pub fn delete_daily_sample(&self, sample_id: &str) -> Result<(), String> {
        let mut items = self.load_daily_samples();
        if let Some(pos) = items.iter().position(|s| s.id == sample_id) {
            let removed = items.remove(pos);
            let _ = fs::remove_file(&removed.audio_path);
            self.save_daily_samples(&items)?;
        }
        Ok(())
    }
}

impl Drop for TtsManager {
    fn drop(&mut self) {
        self.stop_service();
    }
}

fn pick_free_port() -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    Ok(port)
}

fn dir_size_bytes(path: &Path) -> u64 {
    let mut total = 0u64;
    if let Ok(entries) = fs::read_dir(path) {
        for entry in entries.flatten() {
            let p = entry.path();
            if let Ok(meta) = entry.metadata() {
                if meta.is_file() {
                    total = total.saturating_add(meta.len());
                } else if meta.is_dir() {
                    total = total.saturating_add(dir_size_bytes(&p));
                }
            }
        }
    }
    total
}

fn dirs_home_uv() -> PathBuf {
    if let Ok(home) = std::env::var("HOME") {
        return PathBuf::from(home).join(".local").join("bin").join("uv");
    }
    if let Ok(profile) = std::env::var("USERPROFILE") {
        return PathBuf::from(profile)
            .join(".local")
            .join("bin")
            .join("uv.exe");
    }
    PathBuf::new()
}

fn uv_download_url() -> Result<(String, bool), String> {
    let (target, is_zip) = if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        ("uv-aarch64-apple-darwin.tar.gz", false)
    } else if cfg!(all(target_os = "macos", target_arch = "x86_64")) {
        ("uv-x86_64-apple-darwin.tar.gz", false)
    } else if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
        ("uv-x86_64-pc-windows-msvc.zip", true)
    } else if cfg!(all(target_os = "windows", target_arch = "aarch64")) {
        ("uv-aarch64-pc-windows-msvc.zip", true)
    } else {
        return Err("当前操作系统架构暂不支持自动下载 uv".to_string());
    };
    Ok((
        format!(
            "https://github.com/astral-sh/uv/releases/latest/download/{}",
            target
        ),
        is_zip,
    ))
}

fn now_iso_string() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("{}", secs)
}

// MARK: - Native macOS Voice Recorder FFI Bridge

#[cfg(target_os = "macos")]
mod native_recorder {
    use super::*;
    use std::ffi::{CStr, CString};
    use std::os::raw::c_char;
    use std::sync::OnceLock;

    type VoiceLevelCallback = extern "C" fn(f32);
    type VoiceStatusCallback = extern "C" fn(*const c_char, *const c_char);

    extern "C" {
        fn voice_record_start(
            output_path_ptr: *const c_char,
            on_level: VoiceLevelCallback,
            on_status: VoiceStatusCallback,
        );
        fn voice_record_stop();
        fn voice_record_cancel();
    }

    static REC_APP_HANDLE: OnceLock<Mutex<Option<AppHandle>>> = OnceLock::new();

    fn app_slot() -> &'static Mutex<Option<AppHandle>> {
        REC_APP_HANDLE.get_or_init(|| Mutex::new(None))
    }

    extern "C" fn handle_level(level: f32) {
        if let Ok(guard) = app_slot().lock() {
            if let Some(app) = guard.as_ref() {
                let _ = app.emit("voice-record-level", level);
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
                let _ = app.emit("voice-record-status", VoiceRecordStatusEvent { state, message });
            }
        }
    }

    pub fn start(app: AppHandle, output_path: &Path) -> Result<(), String> {
        if let Some(parent) = output_path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        if let Ok(mut guard) = app_slot().lock() {
            *guard = Some(app);
        }
        let c_path = CString::new(output_path.to_string_lossy().as_ref())
            .map_err(|e| e.to_string())?;
        unsafe {
            voice_record_start(c_path.as_ptr(), handle_level, handle_status);
        }
        Ok(())
    }

    pub fn stop() {
        unsafe {
            voice_record_stop();
        }
    }

    pub fn cancel() {
        unsafe {
            voice_record_cancel();
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod native_recorder {
    use super::*;

    pub fn start(_app: AppHandle, _output_path: &Path) -> Result<(), String> {
        Err("当前平台请使用浏览器 Web Audio 录制模式".to_string())
    }

    pub fn stop() {}

    pub fn cancel() {}
}

pub fn start_native_recording(app: AppHandle, output_path: &Path) -> Result<(), String> {
    native_recorder::start(app, output_path)
}

pub fn stop_native_recording() {
    native_recorder::stop();
}

pub fn cancel_native_recording() {
    native_recorder::cancel();
}
