import { invoke } from "@tauri-apps/api/core";
import { listen, UnlistenFn } from "@tauri-apps/api/event";
import {
  register,
  unregisterAll,
} from "@tauri-apps/plugin-global-shortcut";
import {
  RemoteCommand,
  RemoteInfo,
  SpeechLocale,
  SpeechStatusEvent,
  SpeechTranscriptEvent,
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
  onToggleStealth: () => void;
  onTogglePin: () => void;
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
      ["CommandOrControl+Shift+H", handlers.onToggleStealth],
      ["CommandOrControl+Shift+T", handlers.onTogglePin],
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
