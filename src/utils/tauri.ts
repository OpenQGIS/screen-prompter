import { invoke } from "@tauri-apps/api/core";
import { listen, UnlistenFn } from "@tauri-apps/api/event";
import {
  register,
  unregisterAll,
} from "@tauri-apps/plugin-global-shortcut";
import {
  LibraryScriptItem,
  RemoteCommand,
  RemoteInfo,
  SpeechLocale,
  SpeechStatusEvent,
  SpeechTranscriptEvent,
  TtsInstallProgressEvent,
  TtsPluginStatus,
  TtsSynthesizeResult,
  VoiceProfile,
  VoiceRecordStatusEvent,
  VoiceSample,
} from "../types";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function setStealthMode(enabled: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("set_stealth_mode", { enabled });
}

export async function setAlwaysOnTop(enabled: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("set_always_on_top", { enabled });
}

export async function setClickThrough(enabled: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("set_click_through", { enabled });
}

export async function getRemoteInfo(): Promise<RemoteInfo | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<RemoteInfo>("get_remote_info");
  } catch {
    return null;
  }
}

export async function syncRemoteState(payload: {
  title: string;
  currentIndex: number;
  totalSegments: number;
  isPlaying: boolean;
  stealthMode: boolean;
  clickThrough: boolean;
  currentText: string;
  nextText: string;
}): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("sync_remote_state", { state: payload });
  } catch {
    // Ignore sync errors
  }
}

export async function listenRemoteCommand(
  handler: (cmd: RemoteCommand) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<RemoteCommand>("remote-command", (event) => {
    handler(event.payload);
  });
}

export async function listenRemoteClientsChanged(
  handler: (count: number) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<number>("remote-clients-changed", (event) => {
    handler(event.payload);
  });
}

export async function isSpeechSupported(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    return await invoke<boolean>("is_speech_supported");
  } catch {
    return false;
  }
}

export async function startSpeechRecognition(
  locale: SpeechLocale
): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error("语音跟读需要在桌面客户端中运行");
  }
  await invoke("start_speech_recognition", { locale });
}

export async function stopSpeechRecognition(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("stop_speech_recognition");
}

export async function listenSpeechTranscript(
  handler: (ev: SpeechTranscriptEvent) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<SpeechTranscriptEvent>("speech-transcript", (event) => {
    handler(event.payload);
  });
}

export async function listenSpeechStatus(
  handler: (ev: SpeechStatusEvent) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<SpeechStatusEvent>("speech-status", (event) => {
    handler(event.payload);
  });
}

export interface GlobalShortcutHandlers {
  onNext: () => void;
  onPrev: () => void;
  onSkip: () => void;
  onTogglePlay: () => void;
  onToggleRecordingMode: () => void;
  onToggleClickThrough: () => void;
}

export async function registerGlobalShortcuts(
  handlers: GlobalShortcutHandlers
): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await unregisterAll();
    const pairs: Array<[string, () => void]> = [
      ["CommandOrControl+Shift+Down", handlers.onNext],
      ["CommandOrControl+Shift+Up", handlers.onPrev],
      ["CommandOrControl+Shift+Right", handlers.onSkip],
      ["CommandOrControl+Shift+Space", handlers.onTogglePlay],
      ["CommandOrControl+Shift+R", handlers.onToggleRecordingMode],
      ["CommandOrControl+Shift+P", handlers.onToggleClickThrough],
    ];
    for (const [shortcut, fn] of pairs) {
      try {
        await register(shortcut, (event) => {
          if (event.state === "Pressed") {
            fn();
          }
        });
      } catch (err) {
        console.warn(`Failed to register global shortcut ${shortcut}:`, err);
      }
    }
  } catch (err) {
    console.warn("Global shortcut registration error:", err);
  }
}

export async function clearGlobalShortcuts(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await unregisterAll();
  } catch {
    // Ignore
  }
}

// --- Local Voice Cloning Plugin & Native Recorder ---

export async function getTtsStatus(): Promise<TtsPluginStatus | null> {
  if (!isTauriRuntime()) return null;
  return invoke<TtsPluginStatus>("tts_get_status");
}

export async function installTtsPlugin(
  useMirror: boolean,
  modelId?: string
): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error("本地语音克隆插件需要在桌面客户端中运行");
  }
  await invoke("tts_install_plugin", { useMirror, modelId: modelId ?? null });
}

export async function uninstallTtsPlugin(
  removeVoiceProfile = false
): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("tts_uninstall_plugin", { removeVoiceProfile });
}

export async function stopTtsService(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("tts_stop_service");
}

export async function synthesizeVoice(
  text: string,
  speed = 1.0
): Promise<TtsSynthesizeResult> {
  if (!isTauriRuntime()) {
    throw new Error("语音合成需要在桌面客户端中运行");
  }
  return invoke<TtsSynthesizeResult>("tts_synthesize", { text, speed });
}

export async function startNativeVoiceRecording(): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error("原生录音需要在桌面客户端中运行");
  }
  await invoke("voice_start_native_recording");
}

export async function stopNativeVoiceRecording(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("voice_stop_native_recording");
}

export async function cancelNativeVoiceRecording(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("voice_cancel_native_recording");
}

export async function commitNativeVoiceRecording(
  presetId: string,
  refText: string,
  durationSec: number
): Promise<VoiceProfile> {
  return invoke<VoiceProfile>("voice_commit_native_recording", {
    presetId,
    refText,
    durationSec,
  });
}

export async function saveVoiceWavBase64(
  wavBase64: string,
  presetId: string,
  refText: string,
  durationSec: number
): Promise<VoiceProfile> {
  return invoke<VoiceProfile>("voice_save_wav_base64", {
    wavBase64,
    presetId,
    refText,
    durationSec,
  });
}

export async function getVoiceSampleAudio(pending = false): Promise<string> {
  return invoke<string>("voice_get_sample_audio", { pending });
}

export async function deleteVoiceProfile(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("voice_delete_profile");
}

export async function resetSpeechCapture(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("speech_reset_capture");
  } catch {
    // ignore
  }
}

export async function captureDailyVoiceSample(
  refText: string
): Promise<VoiceSample | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<VoiceSample | null>("voice_capture_daily_sample", {
      refText,
    });
  } catch {
    return null;
  }
}

export async function getDailyVoiceSampleAudio(sampleId: string): Promise<string> {
  return invoke<string>("voice_get_daily_sample_audio", { sampleId });
}

export async function activateDailyVoiceSample(
  sampleId: string
): Promise<VoiceProfile> {
  return invoke<VoiceProfile>("voice_activate_daily_sample", { sampleId });
}

export async function deleteDailyVoiceSample(sampleId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("voice_delete_daily_sample", { sampleId });
}

export async function listenTtsInstallProgress(
  handler: (ev: TtsInstallProgressEvent) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<TtsInstallProgressEvent>("tts-install-progress", (event) => {
    handler(event.payload);
  });
}

export async function listenVoiceRecordLevel(
  handler: (level: number) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<number>("voice-record-level", (event) => {
    handler(event.payload);
  });
}

export async function listenVoiceRecordStatus(
  handler: (ev: VoiceRecordStatusEvent) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<VoiceRecordStatusEvent>("voice-record-status", (event) => {
    handler(event.payload);
  });
}

// --- Obsidian / Project Script Library & One-Click Clipboard ---

export async function readClipboardText(): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("read_clipboard_text");
  }
  if (navigator.clipboard?.readText) {
    return navigator.clipboard.readText();
  }
  throw new Error("当前环境不支持读取剪贴板");
}

export async function pickLibraryFolder(): Promise<string | null> {
  if (!isTauriRuntime()) {
    throw new Error("绑定本地项目脚本库需要在桌面客户端中运行");
  }
  return invoke<string | null>("pick_library_folder");
}

export async function scanScriptLibrary(
  rootDir: string
): Promise<LibraryScriptItem[]> {
  if (!isTauriRuntime()) return [];
  return invoke<LibraryScriptItem[]>("scan_script_library", { rootDir });
}

export async function readLibraryScript(
  rootDir: string,
  relPath: string
): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error("读取本地脚本库需要在桌面客户端中运行");
  }
  return invoke<string>("read_library_script", { rootDir, relPath });
}
