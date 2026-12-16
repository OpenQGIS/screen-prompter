export type AppMode = "prompter" | "edit";
export type ViewMode = "focus" | "outline";
export type ThemeMode = "light" | "dark" | "glass";
export type SpeechLocale = "zh-CN" | "en-US";

export interface ScriptSegment {
  id: number;
  text: string;
  isCueLabel: boolean;
  /** Chapter heading (e.g. `【...】` or `# ...`) excluded from prompting & voice-following. */
  isChapter: boolean;
  /** Cleaned display title for quick-chapter navigation. */
  chapterTitle?: string;
}

export interface LibraryScriptItem {
  project: string;
  title: string;
  relPath: string;
  modifiedMs: number;
  isPromptFolder: boolean;
}

export interface ScriptVersionOption {
  id: string;
  label: string;
  content: string;
}

export interface RemoteInfo {
  url: string;
  ip: string;
  port: number;
  connectedClients: number;
}

export interface RemoteCommand {
  action:
    | "next"
    | "prev"
    | "toggle_play"
    | "stop"
    | "reset"
    | "goto"
    | "toggle_stealth"
    | "toggle_click_through";
  index?: number;
}

export interface SpeechTranscriptEvent {
  text: string;
  isFinal: boolean;
}

export interface SpeechStatusEvent {
  state: "listening" | "stopped" | "error" | "requesting" | string;
  message: string;
}

export interface VoiceProfile {
  presetId: string;
  refText: string;
  durationSec: number;
  createdAt: string;
  audioPath: string;
}

export interface VoiceSample {
  id: string;
  refText: string;
  durationSec: number;
  qualityScore: number;
  createdAt: string;
  audioPath: string;
}

export interface TtsPluginStatus {
  installed: boolean;
  installing: boolean;
  running: boolean;
  modelReady: boolean;
  modelLoading: boolean;
  modelId: string;
  backend: string;
  useMirror: boolean;
  diskUsageMb: number;
  profile: VoiceProfile | null;
  samples: VoiceSample[];
  nativeRecorderSupported: boolean;
  pluginDir: string;
}

export interface TtsInstallProgressEvent {
  stage: string;
  percent: number;
  message: string;
  done: boolean;
  error: string | null;
}

export interface TtsSynthesizeResult {
  audioBase64: string;
  inferenceSeconds: number;
}

export interface VoiceRecordStatusEvent {
  state: "requesting" | "recording" | "saved" | "stopped" | "cancelled" | "error" | string;
  message: string;
}

export interface VoicePresetPrompt {
  id: string;
  label: string;
  text: string;
}

export const VOICE_ENROLLMENT_PRESETS: VoicePresetPrompt[] = [
  {
    id: "broadcast_cn_1",
    label: "口播标准（推荐 · 约10秒）",
    text: "大家好，欢迎来到今天的视频分享。请保持自然放松的语速，清晰地读完这段校准文字，系统将会准确记住你的声音特质。",
  },
  {
    id: "conversational_cn_2",
    label: "自然对话（亲和 · 约10秒）",
    text: "今天天气非常不错，我想和你聊聊最近正在做的一个小项目。其实只要把复杂的步骤拆解清楚，很多事情做起来都会顺手很多。",
  },
  {
    id: "tech_cn_3",
    label: "教程讲解（稳重 · 约11秒）",
    text: "接下来我们一步步演示具体操作流程。首先打开软件主界面，确认各项参数设置无误后，点击开始按钮就可以看到实时运行效果了。",
  },
];

export interface PrompterSettings {
  fontSize: number;
  lineHeight: number;
  opacity: number;
  autoAdvanceSeconds: number;
  theme: ThemeMode;
  recordingMode: boolean;
  clickThrough: boolean;
  speechLocale: SpeechLocale;
  autoCollectVoice: boolean;
}

export const DEFAULT_SCRIPT = `欢迎使用「录屏提词器」！你可以直接点击上方「编辑」粘贴或导入自己的 Markdown / TXT 演讲稿。

支持空行自动分段：上一句自动淡出，当前句蓝色大字高亮聚焦，下一句自然柔和预览，录屏讲解不再忘词。

【核心特性一：语音跟随，说到哪滚到哪】
点击上方「语音跟读」按钮，系统会调用 macOS 原生语音识别，在你朗读时逐字把已读内容柔和变灰，并自动平滑滚动到当前阅读位置，你停它就停，你快它就快。

【核心特性二：系统级录屏隐身】
右上角「录屏隐身」默认已开启。在 macOS 与 Windows 上使用 OBS、系统录屏、腾讯会议或 Zoom 共享全屏时，提词窗口只对你自己可见，画面完全不会穿帮。

【核心特性三：鼠标穿透与全局快捷键】
点击「更多控制」可开启鼠标穿透，边看台词边操作底层的软件窗口；即使焦点在别的软件里，也可以直接用全局快捷键翻段。

口播提示：

快捷键速记：Ctrl/Cmd + Shift + ↓ 下一段，Ctrl/Cmd + Shift + ↑ 上一段，Ctrl/Cmd + Shift + P 切换鼠标穿透，Ctrl/Cmd + Shift + H 切换录屏隐身。

【核心特性四：手机扫码遥控】
点击右上角「配对手机」，用微信或手机浏览器扫描二维码（无需安装 App），手机秒变无线翻页遥控器，实时同步当前进度。

现在，你可以点击「语音跟读」直接开口试试，或者按键盘 ↓ / ↑ 键切换段落！`;
