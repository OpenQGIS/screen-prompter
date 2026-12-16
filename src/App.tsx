import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FolderOpen,
  RotateCcw,
  Play,
  Pause,
  Square,
  ChevronUp,
  ChevronDown,
  SlidersHorizontal,
  QrCode,
  Wifi,
  MousePointerClick,
  Download,
  FilePlus2,
  Mic,
  MicOff,
  SkipForward,
  Ban,
  Undo2,
  Video,
  AudioWaveform,
  Volume2,
  Loader2,
  Bookmark,
  ClipboardPaste,
  BookOpen,
  RefreshCw,
} from "lucide-react";
import {
  AppMode,
  DEFAULT_SCRIPT,
  LibraryScriptItem,
  PrompterSettings,
  RemoteInfo,
  ScriptVersionOption,
  TtsPluginStatus,
  ViewMode,
} from "./types";
import { extractScriptVersions, parseScriptToSegments } from "./utils/parser";
import {
  buildScriptTokens,
  getSegmentStartToken,
  matchSpeechCursor,
} from "./utils/speechMatcher";
import {
  captureDailyVoiceSample,
  clearGlobalShortcuts,
  getRemoteInfo,
  getTtsStatus,
  listenRemoteClientsChanged,
  listenRemoteCommand,
  listenSpeechStatus,
  listenSpeechTranscript,
  pickLibraryFolder,
  readClipboardText,
  readLibraryScript,
  registerGlobalShortcuts,
  resetSpeechCapture,
  scanScriptLibrary,
  setAlwaysOnTop,
  setClickThrough,
  setStealthMode,
  startSpeechRecognition,
  stopSpeechRecognition,
  syncRemoteState,
  synthesizeVoice,
} from "./utils/tauri";
import { base64ToBlobUrl } from "./utils/webRecorder";
import { RemoteModal } from "./components/RemoteModal";
import { MoreControlsPopover } from "./components/MoreControlsPopover";
import { VoiceCloneModal } from "./components/VoiceCloneModal";
import { ScriptLibraryPopover } from "./components/ScriptLibraryPopover";

const STORAGE_SCRIPT_KEY = "screen_prompter_script_v1";
const STORAGE_TITLE_KEY = "screen_prompter_title_v1";
const STORAGE_SETTINGS_KEY = "screen_prompter_settings_v1";
const STORAGE_LIBRARY_DIR_KEY = "screen_prompter_library_dir_v1";
const DEFAULT_OBSIDIAN_PROJECTS_DIR =
  "/Volumes/Data/NutstoreFiles/Obsidian Vault/Projects";

const DEFAULT_SETTINGS: PrompterSettings = {
  fontSize: 38,
  lineHeight: 1.55,
  opacity: 0.96,
  autoAdvanceSeconds: 6,
  theme: "light",
  recordingMode: false,
  clickThrough: false,
  speechLocale: "zh-CN",
  autoCollectVoice: true,
};

const PHRASE_PUNCT_RE = /[，。！？；：、,.!?;:\n]/;

/**
 * Compute the end index of the immediate phrase right after `offset`
 * so the speaker's eye locks onto the next ~1-2 seconds of speech
 * instead of staring at an entire highlighted paragraph.
 */
function computeSpeechFocusEnd(text: string, offset: number): number {
  const len = text.length;
  if (offset >= len) return len;

  const minLook = Math.min(len, offset + 6);
  const maxLook = Math.min(len, offset + 22);

  for (let i = minLook; i < maxLook; i++) {
    if (PHRASE_PUNCT_RE.test(text[i])) {
      return i + 1;
    }
  }

  let end = Math.min(len, offset + 14);
  // Avoid cutting an English/alphanumeric word in half
  while (end < len && end < offset + 22 && /[A-Za-z0-9]/.test(text[end])) {
    end++;
  }
  return end;
}

function loadInitialSettings(): PrompterSettings {
  try {
    const raw = localStorage.getItem(STORAGE_SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        ...DEFAULT_SETTINGS,
        ...parsed,
        recordingMode: Boolean(parsed.recordingMode),
        clickThrough: false,
      };
    }
  } catch {
    // ignore
  }
  return DEFAULT_SETTINGS;
}

export default function App() {
  const [docTitle, setDocTitle] = useState<string>(
    () => localStorage.getItem(STORAGE_TITLE_KEY) || "新建文稿"
  );
  const [scriptText, setScriptText] = useState<string>(
    () => localStorage.getItem(STORAGE_SCRIPT_KEY) || DEFAULT_SCRIPT
  );
  const [settings, setSettings] = useState<PrompterSettings>(loadInitialSettings);
  const [appMode, setAppMode] = useState<AppMode>("prompter");
  const [viewMode, setViewMode] = useState<ViewMode>("focus");
  const [currentIndex, setCurrentIndex] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isVoiceFollowing, setIsVoiceFollowing] = useState<boolean>(false);
  const [voiceState, setVoiceState] = useState<string>("stopped");
  const [liveTranscript, setLiveTranscript] = useState<string>("");
  const [speechTokenIndex, setSpeechTokenIndex] = useState<number>(0);
  const [showMore, setShowMore] = useState<boolean>(false);
  const [showLibrary, setShowLibrary] = useState<boolean>(false);
  const [libraryDir, setLibraryDir] = useState<string>(
    () => localStorage.getItem(STORAGE_LIBRARY_DIR_KEY) || ""
  );
  const [libraryItems, setLibraryItems] = useState<LibraryScriptItem[]>([]);
  const [libraryLoading, setLibraryLoading] = useState<boolean>(false);
  const [libraryError, setLibraryError] = useState<string>("");
  const [activeLibraryRelPath, setActiveLibraryRelPath] = useState<string | null>(
    null
  );
  const [scriptVersions, setScriptVersions] = useState<ScriptVersionOption[]>([]);
  const [activeVersionId, setActiveVersionId] = useState<string>("");
  const [showRemoteModal, setShowRemoteModal] = useState<boolean>(false);
  const [showVoiceModal, setShowVoiceModal] = useState<boolean>(false);
  const [ttsStatus, setTtsStatus] = useState<TtsPluginStatus | null>(null);
  const [speakingSegId, setSpeakingSegId] = useState<number | null>(null);
  const [remoteInfo, setRemoteInfo] = useState<RemoteInfo | null>(null);
  const [connectedClients, setConnectedClients] = useState<number>(0);
  const [skippedIds, setSkippedIds] = useState<Set<number>>(() => new Set());
  const [toast, setToast] = useState<string>("");

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const segmentAudioRef = useRef<HTMLAudioElement | null>(null);
  const segmentAudioUrlRef = useRef<string | null>(null);
  const segmentRefs = useRef<Array<HTMLDivElement | null>>([]);
  const chapterPillRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const speechAnchorRef = useRef<HTMLSpanElement | null>(null);
  const speechTokenRef = useRef<number>(0);
  const prevSpeechLocaleRef = useRef(settings.speechLocale);
  const autoCollectVoiceRef = useRef(settings.autoCollectVoice);
  autoCollectVoiceRef.current = settings.autoCollectVoice;
  const captureSegRef = useRef<{
    segIdx: number;
    startedClean: boolean;
    captured: boolean;
  } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const lastScrollTimeRef = useRef<number>(0);

  const segments = useMemo(() => parseScriptToSegments(scriptText), [scriptText]);
  const chapters = useMemo(
    () =>
      segments.reduce<Array<{ index: number; id: number; title: string }>>(
        (acc, seg, idx) => {
          if (seg.isChapter) {
            acc.push({
              index: idx,
              id: seg.id,
              title: seg.chapterTitle || seg.text,
            });
          }
          return acc;
        },
        []
      ),
    [segments]
  );
  const { bodyCount, segmentOrderMap } = useMemo(() => {
    const map = new Map<number, number>();
    let count = 0;
    for (const seg of segments) {
      if (!seg.isChapter) {
        count += 1;
        map.set(seg.id, count);
      }
    }
    return { bodyCount: count, segmentOrderMap: map };
  }, [segments]);
  const activeChapterIndex = useMemo(() => {
    let active = -1;
    for (const ch of chapters) {
      if (ch.index <= currentIndex) {
        active = ch.index;
      } else {
        break;
      }
    }
    return active;
  }, [chapters, currentIndex]);
  const currentBodyOrder = useMemo(() => {
    const seg = segments[currentIndex];
    if (!seg || seg.isChapter) return 0;
    return segmentOrderMap.get(seg.id) ?? 0;
  }, [segments, currentIndex, segmentOrderMap]);
  const scriptTokens = useMemo(
    () => buildScriptTokens(segments, skippedIds),
    [segments, skippedIds]
  );
  const scriptTokensRef = useRef(scriptTokens);
  scriptTokensRef.current = scriptTokens;
  const segmentsRef = useRef(segments);
  segmentsRef.current = segments;

  // Keep ref in sync with state
  useEffect(() => {
    speechTokenRef.current = speechTokenIndex;
  }, [speechTokenIndex]);

  // Compute char offset within current active segment for word-by-word highlighting
  const currentCharOffset = useMemo(() => {
    if (speechTokenIndex <= 0 || scriptTokens.length === 0) return 0;
    const lastReadIdx = Math.min(speechTokenIndex - 1, scriptTokens.length - 1);
    const token = scriptTokens[lastReadIdx];
    if (!token) return 0;
    if (token.segmentIndex === currentIndex) {
      return token.charEnd;
    }
    if (token.segmentIndex > currentIndex) {
      return segments[currentIndex]?.text.length ?? 0;
    }
    return 0;
  }, [speechTokenIndex, scriptTokens, currentIndex, segments]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setToast(""), 2400);
  }, []);

  // Jump to a specific segment and re-anchor voice token cursor to its start
  const jumpToSegment = useCallback(
    (targetIdx: number) => {
      const clamped =
        segments.length === 0
          ? 0
          : Math.max(0, Math.min(targetIdx, segments.length - 1));
      setCurrentIndex(clamped);
      const startTok = getSegmentStartToken(scriptTokensRef.current, clamped);
      speechTokenRef.current = startTok;
      setSpeechTokenIndex(startTok);
      captureSegRef.current = {
        segIdx: clamped,
        startedClean: true,
        captured: false,
      };
      void resetSpeechCapture();
    },
    [segments.length]
  );

  // Keep currentIndex within bounds and never landing on a chapter header
  useEffect(() => {
    if (segments.length === 0) {
      setCurrentIndex(0);
      setSpeechTokenIndex(0);
      return;
    }
    if (currentIndex >= segments.length || segments[currentIndex]?.isChapter) {
      let target = -1;
      const startFrom = currentIndex >= segments.length ? 0 : currentIndex;
      for (let i = startFrom; i < segments.length; i++) {
        if (!segments[i].isChapter && !skippedIds.has(segments[i].id)) {
          target = i;
          break;
        }
      }
      if (target === -1) {
        for (let i = 0; i < segments.length; i++) {
          if (!segments[i].isChapter) {
            target = i;
            break;
          }
        }
      }
      if (target !== -1 && target !== currentIndex) {
        jumpToSegment(target);
      } else if (currentIndex >= segments.length) {
        jumpToSegment(segments.length - 1);
      }
    }
  }, [segments, skippedIds, currentIndex, jumpToSegment]);

  // Persist script, title, settings
  useEffect(() => {
    localStorage.setItem(STORAGE_SCRIPT_KEY, scriptText);
  }, [scriptText]);

  useEffect(() => {
    localStorage.setItem(STORAGE_TITLE_KEY, docTitle);
  }, [docTitle]);

  useEffect(() => {
    localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(settings));
  }, [settings]);

  // Apply native window properties via Tauri (Recording Mode = Always on Top + Stealth)
  useEffect(() => {
    setStealthMode(settings.recordingMode).catch(() => {});
    setAlwaysOnTop(settings.recordingMode).catch(() => {});
  }, [settings.recordingMode]);

  useEffect(() => {
    setClickThrough(settings.clickThrough).catch(() => {});
  }, [settings.clickThrough]);

  const updateSettings = useCallback((patch: Partial<PrompterSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  // Voice follow controls
  const stopVoiceFollow = useCallback(() => {
    stopSpeechRecognition().catch(() => {});
    setIsVoiceFollowing(false);
    setVoiceState("stopped");
    setLiveTranscript("");
  }, []);

  const toggleVoiceFollow = useCallback(async () => {
    if (isVoiceFollowing) {
      stopVoiceFollow();
      showToast("已停止语音跟读");
      return;
    }
    if (segments.length === 0) {
      showToast("请先输入或导入提词文稿");
      return;
    }
    setIsPlaying(false);
    setAppMode("prompter");

    // Re-anchor token index if currently at beginning of segment
    const segStart = getSegmentStartToken(scriptTokensRef.current, currentIndex);
    if (speechTokenRef.current < segStart) {
      speechTokenRef.current = segStart;
      setSpeechTokenIndex(segStart);
    }
    captureSegRef.current = {
      segIdx: currentIndex,
      startedClean: speechTokenRef.current <= segStart + 2,
      captured: false,
    };
    void resetSpeechCapture();

    try {
      setIsVoiceFollowing(true);
      setVoiceState("requesting");
      await startSpeechRecognition(settings.speechLocale);
    } catch (err) {
      setIsVoiceFollowing(false);
      setVoiceState("error");
      showToast(String(err));
    }
  }, [
    isVoiceFollowing,
    stopVoiceFollow,
    segments.length,
    currentIndex,
    settings.speechLocale,
    showToast,
  ]);

  // Stop speech recognition cleanly on unmount
  useEffect(() => {
    return () => {
      stopSpeechRecognition().catch(() => {});
    };
  }, []);

  // Restart speech recognition ONLY when locale actually changes while active
  useEffect(() => {
    if (prevSpeechLocaleRef.current === settings.speechLocale) return;
    prevSpeechLocaleRef.current = settings.speechLocale;
    if (!isVoiceFollowing) return;
    startSpeechRecognition(settings.speechLocale).catch(() => {});
  }, [settings.speechLocale, isVoiceFollowing]);

  // Listen to native macOS SFSpeechRecognizer events
  useEffect(() => {
    let unlistenTranscript: (() => void) | undefined;
    let unlistenStatus: (() => void) | undefined;

    listenSpeechTranscript((ev) => {
      const text = ev.text.trim();
      if (!text) return;
      setLiveTranscript(text.slice(-18));

      const tokens = scriptTokensRef.current;
      const prevCursor = speechTokenRef.current;
      const nextCursor = matchSpeechCursor(tokens, prevCursor, text);

      if (nextCursor > prevCursor) {
        const prevToken =
          tokens[Math.min(prevCursor, tokens.length - 1)] ||
          tokens[tokens.length - 1];
        const prevSegIdx = prevToken?.segmentIndex ?? -1;

        speechTokenRef.current = nextCursor;
        setSpeechTokenIndex(nextCursor);

        const finishedAll = nextCursor >= tokens.length;
        // Advance active segment as soon as we cross into the next segment
        const activeToken =
          tokens[Math.min(nextCursor, tokens.length - 1)] ||
          tokens[tokens.length - 1];
        const nextSegIdx = activeToken?.segmentIndex ?? prevSegIdx;

        if (activeToken) {
          setCurrentIndex(nextSegIdx);
        }

        // Passive daily voice sample collection: when speaker cleanly finishes a segment
        const crossedSegment = nextSegIdx > prevSegIdx && prevSegIdx >= 0;
        if (crossedSegment || (finishedAll && prevSegIdx >= 0)) {
          const cap = captureSegRef.current;
          const finishedSeg = segmentsRef.current[prevSegIdx];
          if (
            autoCollectVoiceRef.current &&
            cap &&
            cap.segIdx === prevSegIdx &&
            cap.startedClean &&
            !cap.captured &&
            finishedSeg &&
            !finishedSeg.isChapter &&
            finishedSeg.text.length >= 12
          ) {
            cap.captured = true;
            void captureDailyVoiceSample(finishedSeg.text).then((saved) => {
              if (saved) {
                showToast(
                  `已自动收录日常音色样本（${saved.durationSec.toFixed(1)}s · 质量 ${saved.qualityScore} 分）`
                );
                getTtsStatus()
                  .then((s) => {
                    if (s) setTtsStatus(s);
                  })
                  .catch(() => {});
              }
            });
          } else {
            void resetSpeechCapture();
          }

          if (crossedSegment) {
            captureSegRef.current = {
              segIdx: nextSegIdx,
              startedClean: true,
              captured: false,
            };
          }
        }
      }
    }).then((fn) => {
      unlistenTranscript = fn;
    });

    listenSpeechStatus((ev) => {
      setVoiceState(ev.state);
      if (ev.state === "error") {
        setIsVoiceFollowing(false);
        if (ev.message) showToast(ev.message);
      } else if (ev.state === "listening") {
        setIsVoiceFollowing(true);
      } else if (ev.state === "stopped") {
        setIsVoiceFollowing(false);
      }
    }).then((fn) => {
      unlistenStatus = fn;
    });

    return () => {
      unlistenTranscript?.();
      unlistenStatus?.();
    };
  }, [showToast]);

  // Find next/prev non-chapter, non-skipped segment index
  const findNextActiveIndex = useCallback(
    (fromIdx: number, skipped: Set<number> = skippedIds): number => {
      for (let i = fromIdx + 1; i < segments.length; i++) {
        if (!segments[i].isChapter && !skipped.has(segments[i].id)) return i;
      }
      return Math.min(Math.max(0, fromIdx), Math.max(0, segments.length - 1));
    },
    [segments, skippedIds]
  );

  const findPrevActiveIndex = useCallback(
    (fromIdx: number, skipped: Set<number> = skippedIds): number => {
      for (let i = fromIdx - 1; i >= 0; i--) {
        if (!segments[i].isChapter && !skipped.has(segments[i].id)) return i;
      }
      return Math.max(0, fromIdx);
    },
    [segments, skippedIds]
  );

  const hasNextActive = useMemo(
    () =>
      segments.some(
        (seg, idx) =>
          idx > currentIndex && !seg.isChapter && !skippedIds.has(seg.id)
      ),
    [segments, currentIndex, skippedIds]
  );

  const hasPrevActive = useMemo(
    () =>
      segments.some(
        (seg, idx) =>
          idx < currentIndex && !seg.isChapter && !skippedIds.has(seg.id)
      ),
    [segments, currentIndex, skippedIds]
  );

  // Jump to the first promptable segment under a chapter heading
  const jumpToChapter = useCallback(
    (chapterSegIdx: number) => {
      for (let i = chapterSegIdx + 1; i < segments.length; i++) {
        if (!segments[i].isChapter && !skippedIds.has(segments[i].id)) {
          jumpToSegment(i);
          return;
        }
      }
      // Fallback: if all following segments are skipped, pick first non-chapter after it
      for (let i = chapterSegIdx + 1; i < segments.length; i++) {
        if (!segments[i].isChapter) {
          jumpToSegment(i);
          return;
        }
      }
      // Trailing chapter with no body below it: just scroll chapter header into view
      const el = segmentRefs.current[chapterSegIdx];
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
    },
    [segments, skippedIds, jumpToSegment]
  );

  // Navigation actions
  const goNext = useCallback(() => {
    const nextIdx = findNextActiveIndex(currentIndex);
    jumpToSegment(nextIdx);
  }, [currentIndex, findNextActiveIndex, jumpToSegment]);

  const goPrev = useCallback(() => {
    const prevIdx = findPrevActiveIndex(currentIndex);
    jumpToSegment(prevIdx);
  }, [currentIndex, findPrevActiveIndex, jumpToSegment]);

  // Toggle skip flag for any segment (before or during recording)
  const toggleSkipSegment = useCallback(
    (segIdx: number) => {
      const seg = segments[segIdx];
      if (!seg) return;
      setSkippedIds((prev) => {
        const next = new Set(prev);
        if (next.has(seg.id)) {
          next.delete(seg.id);
          showToast(`已恢复第 ${segIdx + 1} 段`);
        } else {
          next.add(seg.id);
          showToast(`已标记跳过第 ${segIdx + 1} 段`);
          if (segIdx === currentIndex) {
            const target = findNextActiveIndex(segIdx, next);
            if (target !== segIdx) {
              setCurrentIndex(target);
              const nextTokens = buildScriptTokens(segments, next);
              const startTok = getSegmentStartToken(nextTokens, target);
              speechTokenRef.current = startTok;
              setSpeechTokenIndex(startTok);
            }
          }
        }
        return next;
      });
    },
    [segments, currentIndex, findNextActiveIndex, showToast]
  );

  // One-click quick skip of current paragraph during live recording
  const skipCurrentSegment = useCallback(() => {
    if (segments.length === 0) return;
    const target = findNextActiveIndex(currentIndex);
    if (target === currentIndex) {
      showToast("已经是最后一段");
      return;
    }
    jumpToSegment(target);
    const targetOrder = segmentOrderMap.get(segments[target]?.id) ?? target + 1;
    showToast(`已跳过，定位到第 ${targetOrder} 段`);
  }, [
    segments,
    currentIndex,
    findNextActiveIndex,
    jumpToSegment,
    segmentOrderMap,
    showToast,
  ]);

  const handleReset = useCallback(() => {
    setIsPlaying(false);
    const firstActive = findNextActiveIndex(-1);
    jumpToSegment(firstActive);
    const firstOrder = segmentOrderMap.get(segments[firstActive]?.id) ?? 1;
    showToast(`已回到第 ${firstOrder} 段`);
  }, [findNextActiveIndex, jumpToSegment, segmentOrderMap, segments, showToast]);

  const handleStop = useCallback(() => {
    setIsPlaying(false);
    if (isVoiceFollowing) {
      stopVoiceFollow();
    }
  }, [isVoiceFollowing, stopVoiceFollow]);

  const handleTogglePlay = useCallback(() => {
    if (segments.length === 0) return;
    if (isVoiceFollowing) {
      stopVoiceFollow();
    }
    setAppMode("prompter");
    setIsPlaying((prev) => !prev);
  }, [segments.length, isVoiceFollowing, stopVoiceFollow]);

  const setRecordingMode = useCallback(
    (enabled: boolean) => {
      if (enabled) {
        setAppMode("prompter");
        setSettings((prev) => ({
          ...prev,
          recordingMode: true,
        }));
        showToast("已进入录屏模式（自动置顶 + 防截屏/防录屏）");
      } else {
        setSettings((prev) => ({
          ...prev,
          recordingMode: false,
          clickThrough: false,
        }));
        showToast("已切回普通模式（正常软件状态，不置顶、可截屏）");
      }
    },
    [showToast]
  );

  const handleToggleRecordingMode = useCallback(() => {
    setRecordingMode(!settings.recordingMode);
  }, [settings.recordingMode, setRecordingMode]);

  const handleToggleClickThrough = useCallback(() => {
    setSettings((prev) => {
      const next = !prev.clickThrough;
      showToast(
        next
          ? "已开启鼠标穿透（按 Cmd/Ctrl+Shift+P 恢复）"
          : "已恢复窗口点击"
      );
      return { ...prev, clickThrough: next };
    });
  }, [showToast]);

  // Auto-advance timer when timed play is active (skips chapter headings & skipped segments)
  useEffect(() => {
    if (!isPlaying || appMode !== "prompter" || segments.length === 0) return;
    const id = window.setInterval(() => {
      setCurrentIndex((prev) => {
        const next = findNextActiveIndex(prev);
        if (next === prev) {
          setIsPlaying(false);
          return prev;
        }
        const startTok = getSegmentStartToken(scriptTokensRef.current, next);
        speechTokenRef.current = startTok;
        setSpeechTokenIndex(startTok);
        return next;
      });
    }, settings.autoAdvanceSeconds * 1000);
    return () => window.clearInterval(id);
  }, [isPlaying, appMode, segments.length, settings.autoAdvanceSeconds, findNextActiveIndex]);

  // Keep active chapter pill visible in horizontal quick-chapter bar
  useEffect(() => {
    if (appMode !== "prompter" || activeChapterIndex < 0) return;
    const pill = chapterPillRefs.current[activeChapterIndex];
    pill?.scrollIntoView({
      behavior: "smooth",
      inline: "nearest",
      block: "nearest",
    });
  }, [activeChapterIndex, appMode]);

  // Smooth scroll: during voice following, track the live word anchor; otherwise track active segment
  useEffect(() => {
    if (appMode !== "prompter") return;
    const now = Date.now();
    if (isVoiceFollowing && speechAnchorRef.current) {
      // Throttle smooth scroll slightly so it glides smoothly without jitter
      if (now - lastScrollTimeRef.current > 240) {
        lastScrollTimeRef.current = now;
        speechAnchorRef.current.scrollIntoView({
          behavior: "smooth",
          block: "center",
        });
      }
      return;
    }
    const el = segmentRefs.current[currentIndex];
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [currentIndex, currentCharOffset, isVoiceFollowing, appMode, viewMode]);

  // Fetch remote server info on mount and whenever pairing modal opens
  useEffect(() => {
    getRemoteInfo().then((info) => {
      if (info) {
        setRemoteInfo(info);
        setConnectedClients(info.connectedClients);
      }
    });
  }, [showRemoteModal]);

  // Fetch local voice clone plugin status on mount
  useEffect(() => {
    getTtsStatus()
      .then((s) => {
        if (s) setTtsStatus(s);
      })
      .catch(() => {});
  }, []);

  const stopSegmentSpeech = useCallback(() => {
    if (segmentAudioRef.current) {
      segmentAudioRef.current.pause();
      segmentAudioRef.current.currentTime = 0;
    }
    setSpeakingSegId(null);
  }, []);

  const handleSpeakSegment = useCallback(
    async (segId: number, text: string) => {
      if (speakingSegId === segId) {
        stopSegmentSpeech();
        return;
      }
      if (!ttsStatus?.installed || !ttsStatus?.profile) {
        setShowVoiceModal(true);
        showToast("请先安装本地语音组件并现场录制你的音色");
        return;
      }
      stopSegmentSpeech();
      setSpeakingSegId(segId);
      try {
        const res = await synthesizeVoice(text, 1.0);
        const url = base64ToBlobUrl(res.audioBase64);
        if (segmentAudioUrlRef.current) {
          URL.revokeObjectURL(segmentAudioUrlRef.current);
        }
        segmentAudioUrlRef.current = url;
        if (segmentAudioRef.current) {
          segmentAudioRef.current.src = url;
          segmentAudioRef.current.onended = () => setSpeakingSegId(null);
          await segmentAudioRef.current.play();
        }
      } catch (err) {
        setSpeakingSegId(null);
        showToast(
          err instanceof Error ? err.message : "声音合成失败，请检查语音组件"
        );
      }
    },
    [speakingSegId, stopSegmentSpeech, ttsStatus, showToast]
  );

  // Sync state to LAN phone remote whenever it changes
  useEffect(() => {
    const currentText = segments[currentIndex]?.text || "";
    const nextIdx = findNextActiveIndex(currentIndex);
    const nextText = nextIdx !== currentIndex ? segments[nextIdx]?.text || "" : "";
    syncRemoteState({
      title: docTitle,
      currentIndex: currentBodyOrder > 0 ? currentBodyOrder - 1 : 0,
      totalSegments: bodyCount,
      isPlaying: isPlaying || isVoiceFollowing,
      stealthMode: settings.recordingMode,
      clickThrough: settings.clickThrough,
      currentText,
      nextText,
    });
  }, [
    docTitle,
    currentIndex,
    currentBodyOrder,
    bodyCount,
    segments,
    findNextActiveIndex,
    isPlaying,
    isVoiceFollowing,
    settings.recordingMode,
    settings.clickThrough,
  ]);

  // Listen to LAN remote commands & client count
  const handlersRef = useRef({
    goNext,
    goPrev,
    skipCurrentSegment,
    handleTogglePlay,
    handleStop,
    handleReset,
    jumpToSegment,
    handleToggleRecordingMode,
    handleToggleClickThrough,
  });
  handlersRef.current = {
    goNext,
    goPrev,
    skipCurrentSegment,
    handleTogglePlay,
    handleStop,
    handleReset,
    jumpToSegment,
    handleToggleRecordingMode,
    handleToggleClickThrough,
  };

  useEffect(() => {
    let unlistenCmd: (() => void) | undefined;
    let unlistenClients: (() => void) | undefined;

    listenRemoteCommand((cmd) => {
      switch (cmd.action) {
        case "next":
          handlersRef.current.goNext();
          break;
        case "prev":
          handlersRef.current.goPrev();
          break;
        case "toggle_play":
          handlersRef.current.handleTogglePlay();
          break;
        case "stop":
          handlersRef.current.handleStop();
          break;
        case "reset":
          handlersRef.current.handleReset();
          break;
        case "goto":
          if (typeof cmd.index === "number") {
            handlersRef.current.jumpToSegment(cmd.index);
          }
          break;
        case "toggle_stealth":
          handlersRef.current.handleToggleRecordingMode();
          break;
        case "toggle_click_through":
          handlersRef.current.handleToggleClickThrough();
          break;
      }
    }).then((fn) => {
      unlistenCmd = fn;
    });

    listenRemoteClientsChanged((count) => {
      setConnectedClients(count);
    }).then((fn) => {
      unlistenClients = fn;
    });

    return () => {
      unlistenCmd?.();
      unlistenClients?.();
    };
  }, []);

  // Register global shortcuts (works even when another app is focused)
  useEffect(() => {
    registerGlobalShortcuts({
      onNext: () => handlersRef.current.goNext(),
      onPrev: () => handlersRef.current.goPrev(),
      onSkip: () => handlersRef.current.skipCurrentSegment(),
      onTogglePlay: () => handlersRef.current.handleTogglePlay(),
      onToggleRecordingMode: () => handlersRef.current.handleToggleRecordingMode(),
      onToggleClickThrough: () => handlersRef.current.handleToggleClickThrough(),
    });
    return () => {
      clearGlobalShortcuts();
    };
  }, []);

  // Unified loader for imported / pasted / Obsidian library scripts
  const loadIncomingScript = useCallback(
    (rawContent: string, title: string, sourceRelPath: string | null = null) => {
      const versions = extractScriptVersions(rawContent);
      const first = versions[0];
      const nextText = first ? first.content : rawContent;
      setScriptVersions(versions);
      setActiveVersionId(first ? first.id : "");
      setScriptText(nextText);
      setDocTitle(title);
      setActiveLibraryRelPath(sourceRelPath);
      setCurrentIndex(0);
      setSpeechTokenIndex(0);
      setSkippedIds(new Set());
      setIsPlaying(false);
      setAppMode("prompter");
      if (versions.length > 1) {
        showToast(`已载入「${title}」（共 ${versions.length} 个版本，可在顶部切换）`);
      } else {
        showToast(`已载入：${title}`);
      }
    },
    [showToast]
  );

  const handleSelectScriptVersion = useCallback(
    (verId: string) => {
      const found = scriptVersions.find((v) => v.id === verId);
      if (!found) return;
      setActiveVersionId(found.id);
      setScriptText(found.content);
      setCurrentIndex(0);
      setSpeechTokenIndex(0);
      setSkippedIds(new Set());
      setIsPlaying(false);
      setAppMode("prompter");
      showToast(`已切换版本：${found.label}`);
    },
    [scriptVersions, showToast]
  );

  const handlePasteFromClipboard = useCallback(async () => {
    try {
      const raw = await readClipboardText();
      if (!raw.trim()) {
        showToast("剪贴板为空，请先复制提词文案");
        return;
      }
      loadIncomingScript(raw, "剪贴板文稿", null);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "读取剪贴板失败");
    }
  }, [loadIncomingScript, showToast]);

  const refreshScriptLibrary = useCallback(
    async (dirOverride?: string) => {
      const targetDir = (dirOverride ?? libraryDir).trim();
      if (!targetDir) {
        setLibraryItems([]);
        setLibraryError("");
        return;
      }
      setLibraryLoading(true);
      setLibraryError("");
      try {
        const items = await scanScriptLibrary(targetDir);
        setLibraryItems(items);
      } catch (err) {
        setLibraryItems([]);
        setLibraryError(err instanceof Error ? err.message : String(err));
      } finally {
        setLibraryLoading(false);
      }
    },
    [libraryDir]
  );

  // Auto-detect default Obsidian Projects directory once on first launch
  useEffect(() => {
    if (libraryDir) {
      refreshScriptLibrary(libraryDir);
      return;
    }
    scanScriptLibrary(DEFAULT_OBSIDIAN_PROJECTS_DIR)
      .then((items) => {
        if (items.length > 0) {
          setLibraryDir(DEFAULT_OBSIDIAN_PROJECTS_DIR);
          localStorage.setItem(
            STORAGE_LIBRARY_DIR_KEY,
            DEFAULT_OBSIDIAN_PROJECTS_DIR
          );
          setLibraryItems(items);
        }
      })
      .catch(() => {
        // Ignore if user does not have default Obsidian path
      });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handlePickLibraryFolder = useCallback(async () => {
    try {
      const chosen = await pickLibraryFolder();
      if (!chosen) return;
      setLibraryDir(chosen);
      localStorage.setItem(STORAGE_LIBRARY_DIR_KEY, chosen);
      await refreshScriptLibrary(chosen);
      showToast("已绑定项目脚本库目录");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "选择目录失败");
    }
  }, [refreshScriptLibrary, showToast]);

  const handleSelectLibraryItem = useCallback(
    async (item: LibraryScriptItem) => {
      try {
        const content = await readLibraryScript(libraryDir, item.relPath);
        loadIncomingScript(content, item.title, item.relPath);
        setShowLibrary(false);
      } catch (err) {
        showToast(err instanceof Error ? err.message : "读取脚本失败");
      }
    },
    [libraryDir, loadIncomingScript, showToast]
  );

  const handleReloadActiveLibraryScript = useCallback(async () => {
    if (!libraryDir || !activeLibraryRelPath) return;
    try {
      const content = await readLibraryScript(libraryDir, activeLibraryRelPath);
      const versions = extractScriptVersions(content);
      const matched =
        versions.find((v) => v.id === activeVersionId) ?? versions[0];
      setScriptVersions(versions);
      if (matched) {
        setActiveVersionId(matched.id);
        setScriptText(matched.content);
      }
      showToast(`已从 Obsidian 刷新：${docTitle}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "刷新失败");
    }
  }, [libraryDir, activeLibraryRelPath, activeVersionId, docTitle, showToast]);

  // Local keyboard shortcuts inside prompter mode
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (appMode === "edit" || showRemoteModal || showVoiceModal) return;
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "v") {
        e.preventDefault();
        handlePasteFromClipboard();
        return;
      }
      if (e.key === "ArrowDown" || e.key === "j" || e.key === "PageDown") {
        e.preventDefault();
        goNext();
      } else if (e.key === "ArrowUp" || e.key === "k" || e.key === "PageUp") {
        e.preventDefault();
        goPrev();
      } else if (e.key === "Tab" || e.key === "s" || e.key === "S") {
        e.preventDefault();
        skipCurrentSegment();
      } else if (e.key === " ") {
        e.preventDefault();
        handleTogglePlay();
      } else if (e.key === "Escape") {
        setShowMore(false);
        setShowLibrary(false);
        handleStop();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    appMode,
    showRemoteModal,
    showVoiceModal,
    goNext,
    goPrev,
    skipCurrentSegment,
    handleTogglePlay,
    handleStop,
    handlePasteFromClipboard,
  ]);

  // File import (.txt / .md)
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === "string" ? reader.result : "";
      loadIncomingScript(
        content,
        file.name.replace(/\.(txt|md|markdown)$/i, ""),
        null
      );
    };
    reader.readAsText(file, "utf-8");
    e.target.value = "";
  };

  // Drag-and-drop file import
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === "string" ? reader.result : "";
      loadIncomingScript(
        content,
        file.name.replace(/\.(txt|md|markdown)$/i, ""),
        null
      );
    };
    reader.readAsText(file, "utf-8");
  };

  const handleNewFile = () => {
    stopVoiceFollow();
    setDocTitle("新建文稿");
    setScriptText("");
    setScriptVersions([]);
    setActiveVersionId("");
    setActiveLibraryRelPath(null);
    setCurrentIndex(0);
    setSpeechTokenIndex(0);
    setIsPlaying(false);
    setAppMode("edit");
  };

  const handleExport = () => {
    const blob = new Blob([scriptText], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${docTitle || "提词稿"}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const bgStyle: React.CSSProperties = useMemo(() => {
    if (settings.theme === "dark") {
      return { backgroundColor: `rgba(18, 20, 26, ${settings.opacity})` };
    }
    if (settings.theme === "glass") {
      return {
        backgroundColor: `rgba(250, 251, 253, ${Math.min(settings.opacity, 0.78)})`,
        backdropFilter: "blur(18px)",
      };
    }
    return { backgroundColor: `rgba(255, 255, 255, ${settings.opacity})` };
  }, [settings.theme, settings.opacity]);

  return (
    <div
      className={`app-shell theme-${settings.theme}`}
      style={bgStyle}
      onClick={() => {
        if (showMore) setShowMore(false);
        if (showLibrary) setShowLibrary(false);
      }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={handleDrop}
    >
      {/* Hidden file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".txt,.md,.markdown,text/plain,text/markdown"
        style={{ display: "none" }}
        onChange={handleFileChange}
      />

      {/* Top Info Bar */}
      <header className="top-bar">
        <div className="top-left">
          <div className="library-anchor">
            <button
              className={`doc-library-trigger ${showLibrary ? "active" : ""}`}
              onClick={(e) => {
                e.stopPropagation();
                setShowMore(false);
                setShowLibrary((prev) => {
                  const next = !prev;
                  if (next && libraryDir) {
                    refreshScriptLibrary(libraryDir);
                  }
                  return next;
                });
              }}
              title="切换 Obsidian 项目脚本库文稿"
            >
              <BookOpen size={13} />
              <span className="doc-name" title={docTitle}>
                {docTitle}
              </span>
              <ChevronDown size={12} className="doc-chevron" />
            </button>

            <ScriptLibraryPopover
              open={showLibrary}
              libraryDir={libraryDir}
              items={libraryItems}
              loading={libraryLoading}
              error={libraryError}
              activeRelPath={activeLibraryRelPath}
              onPickFolder={handlePickLibraryFolder}
              onRefresh={() => refreshScriptLibrary()}
              onSelect={handleSelectLibraryItem}
            />
          </div>

          {activeLibraryRelPath && (
            <button
              className="top-icon-btn"
              onClick={handleReloadActiveLibraryScript}
              title="从 Obsidian 重新加载当前脚本最新保存内容"
            >
              <RefreshCw size={12} />
            </button>
          )}

          {scriptVersions.length > 1 && (
            <select
              className="version-select"
              value={activeVersionId}
              onChange={(e) => handleSelectScriptVersion(e.target.value)}
              title="切换同一文稿内的不同口播版本"
            >
              {scriptVersions.map((ver) => (
                <option key={ver.id} value={ver.id}>
                  {ver.label}
                </option>
              ))}
            </select>
          )}
          {isVoiceFollowing && (
            <span className="voice-live-pill">
              <span className="pulse-dot" />
              <span>
                {voiceState === "requesting"
                  ? "正在启动语音识别..."
                  : liveTranscript
                    ? `识别中：${liveTranscript}`
                    : "语音跟读中，请开始朗读..."}
              </span>
            </span>
          )}
          {settings.clickThrough && (
            <span className="status-pill warn">
              <MousePointerClick size={12} />
              鼠标穿透中（Cmd/Ctrl+Shift+P 恢复）
            </span>
          )}
        </div>

        <div className="top-right">
          <span className="segment-counter">
            第 {currentBodyOrder}/{bodyCount} 段
          </span>

          <div
            className={`remote-pill ${connectedClients > 0 ? "connected" : ""}`}
            title="局域网手机遥控连接状态"
          >
            <Wifi size={12} />
            <span>
              {connectedClients > 0
                ? `遥控已连 (${connectedClients})`
                : "Remote 未连接"}
            </span>
          </div>

          <button
            className={`pair-btn ${ttsStatus?.profile ? "voice-ready-btn" : ""}`}
            onClick={() => setShowVoiceModal(true)}
            title="管理日常自动采集的音色样本库，或现场录制复刻你的声音"
          >
            <AudioWaveform size={13} />
            <span>
              {ttsStatus?.profile
                ? "我的声音 ✓"
                : (ttsStatus?.samples?.length ?? 0) > 0
                  ? `我的声音 (${ttsStatus!.samples.length})`
                  : "我的声音"}
            </span>
          </button>

          <button
            className="pair-btn"
            onClick={() => setShowRemoteModal(true)}
            title="扫码用手机遥控翻页"
          >
            <QrCode size={13} />
            <span>配对手机</span>
          </button>
        </div>
      </header>

      {/* Main Toolbar */}
      <div className="toolbar">
        <div className="toolbar-group">
          <button
            className="tool-btn"
            onClick={() => fileInputRef.current?.click()}
            title="打开本地 TXT / Markdown 文稿"
          >
            <FolderOpen size={14} />
            <span>打开</span>
          </button>
          <button
            className="tool-btn"
            onClick={handlePasteFromClipboard}
            title="一键粘贴剪贴板文稿并上屏 (Cmd/Ctrl+Shift+V)"
          >
            <ClipboardPaste size={14} />
            <span>粘贴</span>
          </button>
          <button
            className="tool-btn"
            onClick={handleNewFile}
            title="新建空白文稿"
          >
            <FilePlus2 size={14} />
            <span>新建</span>
          </button>
          <button
            className="tool-btn icon-only"
            onClick={handleReset}
            title="回到第 1 段"
          >
            <RotateCcw size={14} />
          </button>
        </div>

        <div className="toolbar-group">
          <button
            className={`tool-btn voice-btn ${isVoiceFollowing ? "listening" : ""}`}
            onClick={toggleVoiceFollow}
            title="开启 macOS 原生语音识别，说到哪逐字变灰并自动平滑滚动"
          >
            {isVoiceFollowing ? <MicOff size={14} /> : <Mic size={14} />}
            <span>{isVoiceFollowing ? "停止跟读" : "语音跟读"}</span>
          </button>

          <button
            className={`tool-btn primary-toggle ${isPlaying ? "playing" : ""}`}
            onClick={handleTogglePlay}
            title="定时自动翻段 (Space)"
          >
            {isPlaying ? <Pause size={14} /> : <Play size={14} />}
            <span>{isPlaying ? "暂停" : "定时"}</span>
          </button>

          <button
            className="tool-btn icon-only"
            onClick={handleStop}
            disabled={!isPlaying && !isVoiceFollowing}
            title="停止提词与跟读 (Esc)"
          >
            <Square size={12} />
          </button>
        </div>

        <div className="segmented">
          <button
            className={appMode === "edit" ? "active" : ""}
            onClick={() => {
              setIsPlaying(false);
              stopVoiceFollow();
              setAppMode("edit");
            }}
          >
            编辑
          </button>
          <button
            className={appMode === "prompter" ? "active" : ""}
            onClick={() => setAppMode("prompter")}
          >
            提词
          </button>
        </div>

        {appMode === "prompter" && (
          <div className="segmented">
            <button
              className={viewMode === "focus" ? "active" : ""}
              onClick={() => setViewMode("focus")}
            >
              聚焦
            </button>
            <button
              className={viewMode === "outline" ? "active" : ""}
              onClick={() => setViewMode("outline")}
            >
              对照
            </button>
          </div>
        )}

        {appMode === "prompter" && (
          <div className="stepper-group">
            <button
              className="stepper-btn"
              onClick={goPrev}
              disabled={!hasPrevActive}
              title="上一段 (↑)"
            >
              <ChevronUp size={15} />
            </button>
            <button
              className="stepper-btn"
              onClick={goNext}
              disabled={!hasNextActive}
              title="下一段 (↓)"
            >
              <ChevronDown size={15} />
            </button>
            <button
              className="tool-btn skip-btn"
              onClick={skipCurrentSegment}
              disabled={!hasNextActive}
              title="快速跳过当前段 (Tab / S / 全局 Cmd+Shift+→)"
            >
              <SkipForward size={13} />
              <span>跳过</span>
            </button>
          </div>
        )}

        <div className="toolbar-spacer" />

        <div className="toolbar-group right-controls">
          <div
            className="segmented mode-pill-group"
            title="普通模式：正常窗口（不置顶、可截屏）；录屏模式：自动置顶 + 防截屏/防录屏 (Cmd/Ctrl+Shift+R)"
          >
            <button
              className={!settings.recordingMode ? "active" : ""}
              onClick={() => setRecordingMode(false)}
            >
              普通
            </button>
            <button
              className={settings.recordingMode ? "active recording-active" : ""}
              onClick={() => setRecordingMode(true)}
            >
              <Video size={12} style={{ marginRight: 3, verticalAlign: -1 }} />
              录屏
            </button>
          </div>

          <div className="more-wrapper" onClick={(e) => e.stopPropagation()}>
            <button
              className={`tool-btn ${showMore ? "active-btn" : ""}`}
              onClick={() => setShowMore((prev) => !prev)}
            >
              <SlidersHorizontal size={14} />
              <span>控制</span>
              <ChevronDown size={13} />
            </button>

            <MoreControlsPopover
              open={showMore}
              settings={settings}
              onUpdate={updateSettings}
            />
          </div>
        </div>
      </div>

      {/* Quick Chapter Navigation Bar */}
      {appMode === "prompter" && chapters.length > 0 && (
        <nav className="chapter-bar" aria-label="快速章节跳转">
          <span className="chapter-bar-label">
            <Bookmark size={12} />
            <span>章节</span>
          </span>
          <div className="chapter-pills">
            {chapters.map((ch) => {
              const isActive = ch.index === activeChapterIndex;
              return (
                <button
                  key={ch.id}
                  ref={(el) => {
                    chapterPillRefs.current[ch.index] = el;
                  }}
                  className={`chapter-pill ${isActive ? "active" : ""}`}
                  onClick={() => jumpToChapter(ch.index)}
                  title={ch.title}
                >
                  {ch.title}
                </button>
              );
            })}
          </div>
        </nav>
      )}

      {/* Main Content Area */}
      <main className="main-area">
        {appMode === "edit" ? (
          <div className="editor-container">
            <div className="editor-header">
              <input
                className="title-input"
                value={docTitle}
                onChange={(e) => setDocTitle(e.target.value)}
                placeholder="输入文稿标题..."
              />
              <div className="editor-actions">
                <button className="tool-btn" onClick={handleExport}>
                  <Download size={14} />
                  <span>导出 .md</span>
                </button>
                <button
                  className="tool-btn primary-solid"
                  onClick={() => setAppMode("prompter")}
                >
                  完成并进入提词模式
                </button>
              </div>
            </div>
            <textarea
              className="script-textarea"
              value={scriptText}
              onChange={(e) => setScriptText(e.target.value)}
              placeholder="在此粘贴或编写你的提词稿，用空行（按两次回车）分隔不同段落；也支持直接把 .txt / .md 文件拖进窗口..."
              spellCheck={false}
            />
            <div className="editor-footer">
              <span>
                {chapters.length > 0 ? `共 ${chapters.length} 章 · ` : ""}
                {bodyCount} 段 · {scriptText.length} 字 · 用「空行」分段，独行【标题】或 # 标题 自动识别为快速章节（不提词）
              </span>
            </div>
          </div>
        ) : (
          <div className={`prompter-layout mode-${viewMode}`}>
            {viewMode === "outline" && (
              <aside className="outline-sidebar">
                <div className="outline-title">
                  {chapters.length > 0
                    ? `大纲（${chapters.length} 章 · ${bodyCount} 段）`
                    : `段落大纲 (${bodyCount})`}
                </div>
                <div className="outline-list">
                  {segments.map((seg, idx) => {
                    if (seg.isChapter) {
                      const isActiveChapter = idx === activeChapterIndex;
                      return (
                        <button
                          key={seg.id}
                          className={`outline-item outline-chapter ${
                            isActiveChapter ? "active-chapter" : ""
                          }`}
                          onClick={() => jumpToChapter(idx)}
                          title={seg.chapterTitle || seg.text}
                        >
                          <Bookmark size={12} className="outline-chapter-icon" />
                          <span className="outline-preview">
                            {seg.chapterTitle || seg.text}
                          </span>
                        </button>
                      );
                    }
                    const isSkipped = skippedIds.has(seg.id);
                    const orderNum = segmentOrderMap.get(seg.id) ?? idx + 1;
                    return (
                      <button
                        key={seg.id}
                        className={`outline-item ${
                          isSkipped
                            ? "past"
                            : idx === currentIndex
                              ? "active"
                              : idx < currentIndex
                                ? "past"
                                : ""
                        }`}
                        style={
                          isSkipped
                            ? { textDecoration: "line-through", opacity: 0.45 }
                            : undefined
                        }
                        onClick={() => {
                          if (!isSkipped) jumpToSegment(idx);
                        }}
                      >
                        <span className="outline-num">{orderNum}</span>
                        <span className="outline-preview">{seg.text}</span>
                      </button>
                    );
                  })}
                </div>
              </aside>
            )}

            <section
              className={`prompter-canvas ${isVoiceFollowing ? "voice-active" : ""}`}
            >
              {isVoiceFollowing && (
                <div className="voice-floating-banner" role="status" aria-live="polite">
                  <span className="voice-wave" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </span>
                  <span className="voice-banner-state">
                    {voiceState === "requesting"
                      ? "正在启动语音识别..."
                      : "语音识别中"}
                  </span>
                  {liveTranscript && voiceState !== "requesting" && (
                    <span className="voice-banner-transcript">
                      「{liveTranscript}」
                    </span>
                  )}
                  <button
                    className="voice-banner-stop"
                    onClick={toggleVoiceFollow}
                    title="停止语音识别"
                  >
                    停止
                  </button>
                </div>
              )}

              {segments.length === 0 ? (
                <div className="empty-state">
                  <p>当前文稿为空</p>
                  <button
                    className="tool-btn primary-solid"
                    onClick={() => setAppMode("edit")}
                  >
                    去编辑或粘贴文稿
                  </button>
                </div>
              ) : (
                <div
                  className="segments-wrapper"
                  style={{
                    fontSize: `${settings.fontSize}px`,
                    lineHeight: settings.lineHeight,
                  }}
                >
                  {segments.map((seg, idx) => {
                    if (seg.isChapter) {
                      const isActiveChapter = idx === activeChapterIndex;
                      return (
                        <div
                          key={seg.id}
                          ref={(el) => {
                            segmentRefs.current[idx] = el;
                          }}
                          className={`segment-chapter-divider ${
                            isActiveChapter ? "is-active-chapter" : ""
                          }`}
                          onClick={() => jumpToChapter(idx)}
                          title="章节标记（不参与提词与语音跟读，点击跳到本节第一段）"
                        >
                          <span className="chapter-divider-badge">
                            <Bookmark size={12} />
                            <span>章节</span>
                          </span>
                          <span className="chapter-divider-title">
                            {seg.chapterTitle || seg.text}
                          </span>
                        </div>
                      );
                    }

                    const isSkipped = skippedIds.has(seg.id);
                    const isCurrent = idx === currentIndex && !isSkipped;
                    const stateClass = isSkipped
                      ? "is-skipped"
                      : isCurrent
                        ? "is-current"
                        : idx < currentIndex
                          ? "is-past"
                          : "is-upcoming";

                    return (
                      <div
                        key={seg.id}
                        ref={(el) => {
                          segmentRefs.current[idx] = el;
                        }}
                        className={`segment-block ${stateClass} ${
                          seg.isCueLabel ? "is-cue-label" : ""
                        } ${isCurrent && isVoiceFollowing ? "is-voice-focus" : ""}`}
                        onClick={() => {
                          if (!isSkipped) jumpToSegment(idx);
                        }}
                      >
                        <div className="seg-hover-actions">
                          {!isSkipped && (
                            <button
                              className={`seg-skip-chip seg-speak-chip ${speakingSegId === seg.id ? "speaking" : ""}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleSpeakSegment(seg.id, seg.text);
                              }}
                              title={
                                speakingSegId === seg.id
                                  ? "停止朗读"
                                  : "用我的声音朗读此段"
                              }
                            >
                              {speakingSegId === seg.id ? (
                                <>
                                  <Loader2 size={12} className="spin" />
                                  <span>朗读中</span>
                                </>
                              ) : (
                                <>
                                  <Volume2 size={12} />
                                  <span>朗读</span>
                                </>
                              )}
                            </button>
                          )}

                          <button
                            className={`seg-skip-chip ${isSkipped ? "restorable" : ""}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleSkipSegment(idx);
                            }}
                            title={
                              isSkipped
                                ? "恢复朗读此段"
                                : "标记跳过此段（跟读和翻页会自动略过）"
                            }
                          >
                            {isSkipped ? (
                              <>
                                <Undo2 size={12} />
                                <span>恢复</span>
                              </>
                            ) : (
                              <>
                                <Ban size={12} />
                                <span>不读</span>
                              </>
                            )}
                          </button>
                        </div>

                        {isCurrent && (isVoiceFollowing || currentCharOffset > 0) ? (
                          (() => {
                            const focusEnd = computeSpeechFocusEnd(
                              seg.text,
                              currentCharOffset
                            );
                            return (
                              <>
                                {currentCharOffset > 0 && (
                                  <span className="spoken-prefix">
                                    {seg.text.slice(0, currentCharOffset)}
                                  </span>
                                )}
                                <span
                                  ref={speechAnchorRef}
                                  className={`speech-anchor ${
                                    isVoiceFollowing ? "voice-caret" : ""
                                  }`}
                                  aria-hidden="true"
                                />
                                {focusEnd > currentCharOffset && (
                                  <span className="speech-focus-chunk">
                                    {seg.text.slice(currentCharOffset, focusEnd)}
                                  </span>
                                )}
                                {focusEnd < seg.text.length && (
                                  <span className="speech-rest-muted">
                                    {seg.text.slice(focusEnd)}
                                  </span>
                                )}
                              </>
                            );
                          })()
                        ) : (
                          seg.text
                        )}
                      </div>
                    );
                  })}
                  <div className="bottom-spacer" />
                </div>
              )}
            </section>
          </div>
        )}
      </main>

      {toast && <div className="toast-pill">{toast}</div>}

      <audio ref={segmentAudioRef} style={{ display: "none" }} />

      <RemoteModal
        open={showRemoteModal}
        onClose={() => setShowRemoteModal(false)}
        remoteInfo={remoteInfo}
        connectedClients={connectedClients}
      />

      <VoiceCloneModal
        open={showVoiceModal}
        onClose={() => setShowVoiceModal(false)}
        docTitle={docTitle}
        fullScriptText={segments
          .filter((s) => !s.isChapter && !skippedIds.has(s.id))
          .map((s) => s.text)
          .join("\n")}
        autoCollectVoice={settings.autoCollectVoice}
        onToggleAutoCollectVoice={(enabled) =>
          updateSettings({ autoCollectVoice: enabled })
        }
        onStatusChange={setTtsStatus}
        onToast={showToast}
      />
    </div>
  );
}
