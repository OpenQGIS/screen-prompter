import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AudioWaveform,
  CheckCircle2,
  Download,
  HardDrive,
  Loader2,
  Mic,
  Play,
  RefreshCw,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import {
  TtsInstallProgressEvent,
  TtsPluginStatus,
  VOICE_ENROLLMENT_PRESETS,
  VoiceSample,
} from "../types";
import {
  activateDailyVoiceSample,
  cancelNativeVoiceRecording,
  commitNativeVoiceRecording,
  deleteDailyVoiceSample,
  deleteVoiceProfile,
  getDailyVoiceSampleAudio,
  getTtsStatus,
  getVoiceSampleAudio,
  installTtsPlugin,
  isTauriRuntime,
  listenTtsInstallProgress,
  listenVoiceRecordLevel,
  listenVoiceRecordStatus,
  saveVoiceWavBase64,
  startNativeVoiceRecording,
  stopNativeVoiceRecording,
  synthesizeVoice,
  uninstallTtsPlugin,
} from "../utils/tauri";
import { base64ToBlobUrl, WebWavRecorder } from "../utils/webRecorder";

interface VoiceCloneModalProps {
  open: boolean;
  onClose: () => void;
  docTitle: string;
  fullScriptText: string;
  autoCollectVoice: boolean;
  onToggleAutoCollectVoice: (enabled: boolean) => void;
  onStatusChange?: (status: TtsPluginStatus | null) => void;
  onToast?: (msg: string) => void;
}

const MODEL_OPTIONS = [
  {
    id: "mlx-community/Qwen3-TTS-12Hz-0.6B-Base-bf16",
    label: "Qwen3-TTS 0.6B（推荐 · 速度快、占用小）",
  },
  {
    id: "mlx-community/Qwen3-TTS-12Hz-1.7B-Base-bf16",
    label: "Qwen3-TTS 1.7B（高精 · 音色还原度更高）",
  },
];

export const VoiceCloneModal: React.FC<VoiceCloneModalProps> = ({
  open,
  onClose,
  docTitle,
  fullScriptText,
  autoCollectVoice,
  onToggleAutoCollectVoice,
  onStatusChange,
  onToast,
}) => {
  const [status, setStatus] = useState<TtsPluginStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);

  // Plugin installation state
  const [useMirror, setUseMirror] = useState(true);
  const [selectedModel, setSelectedModel] = useState(MODEL_OPTIONS[0].id);
  const [installProgress, setInstallProgress] =
    useState<TtsInstallProgressEvent | null>(null);
  const [isInstalling, setIsInstalling] = useState(false);

  // Preset enrollment recording state
  const [presetIdx, setPresetIdx] = useState(0);
  const [recordState, setRecordState] = useState<
    "idle" | "recording" | "review"
  >("idle");
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [recordLevel, setRecordLevel] = useState(0);
  const [recordError, setRecordError] = useState("");
  const [pendingDuration, setPendingDuration] = useState(0);
  const [pendingWebWavBase64, setPendingWebWavBase64] = useState<string | null>(
    null
  );
  const [previewAudioUrl, setPreviewAudioUrl] = useState<string | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);

  // Clone test & full export state
  const [testText, setTestText] = useState(
    "你好，这是用我自己的声音在本地克隆合成的测试台词，听起来自然吗？"
  );
  const [isSynthesizingTest, setIsSynthesizingTest] = useState(false);
  const [clonedAudioUrl, setClonedAudioUrl] = useState<string | null>(null);
  const [lastInferenceSec, setLastInferenceSec] = useState<number | null>(null);
  const [isExportingFull, setIsExportingFull] = useState(false);
  const [actionError, setActionError] = useState("");
  const [playingSampleId, setPlayingSampleId] = useState<string | null>(null);
  const [activatingSampleId, setActivatingSampleId] = useState<string | null>(
    null
  );

  const webRecorderRef = useRef<WebWavRecorder | null>(null);
  const recordTimerRef = useRef<number | null>(null);
  const audioPlayerRef = useRef<HTMLAudioElement | null>(null);

  const currentPreset = VOICE_ENROLLMENT_PRESETS[presetIdx];

  const refreshStatus = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setLoadingStatus(true);
    try {
      const s = await getTtsStatus();
      setStatus(s);
      onStatusChange?.(s);
      if (s) {
        setUseMirror(s.useMirror);
        if (MODEL_OPTIONS.some((m) => m.id === s.modelId)) {
          setSelectedModel(s.modelId);
        }
        setIsInstalling(s.installing);
      }
    } catch {
      // ignore
    } finally {
      setLoadingStatus(false);
    }
  }, [onStatusChange]);

  useEffect(() => {
    if (!open) return;
    refreshStatus();
  }, [open, refreshStatus]);

  // Cleanup preview/cloned blob URLs on unmount
  useEffect(() => {
    return () => {
      if (previewAudioUrl) URL.revokeObjectURL(previewAudioUrl);
      if (clonedAudioUrl) URL.revokeObjectURL(clonedAudioUrl);
    };
  }, [previewAudioUrl, clonedAudioUrl]);

  // Listen to backend install & native recorder events
  useEffect(() => {
    if (!open || !isTauriRuntime()) return;
    let unlistenProgress: (() => void) | undefined;
    let unlistenLevel: (() => void) | undefined;
    let unlistenRecStatus: (() => void) | undefined;

    listenTtsInstallProgress((ev) => {
      setInstallProgress(ev);
      if (ev.done) {
        setIsInstalling(false);
        refreshStatus();
        if (!ev.error) {
          onToast?.("本地语音克隆组件安装完成");
        }
      }
    }).then((fn) => {
      unlistenProgress = fn;
    });

    listenVoiceRecordLevel((lvl) => {
      setRecordLevel(lvl);
    }).then((fn) => {
      unlistenLevel = fn;
    });

    listenVoiceRecordStatus((ev) => {
      if (ev.state === "recording") {
        setRecordError("");
        setRecordState("recording");
      } else if (ev.state === "saved") {
        stopTimer();
        const dur = parseFloat(ev.message) || 0;
        setPendingDuration(dur);
        setRecordLevel(0);
        setRecordState("review");
        getVoiceSampleAudio(true)
          .then((b64) => {
            const url = base64ToBlobUrl(b64);
            setPreviewAudioUrl((prev) => {
              if (prev) URL.revokeObjectURL(prev);
              return url;
            });
          })
          .catch(() => {});
      } else if (ev.state === "error") {
        stopTimer();
        setRecordState("idle");
        setRecordLevel(0);
        setRecordError(ev.message || "录音失败");
      } else if (ev.state === "cancelled" || ev.state === "stopped") {
        stopTimer();
        setRecordLevel(0);
      }
    }).then((fn) => {
      unlistenRecStatus = fn;
    });

    return () => {
      unlistenProgress?.();
      unlistenLevel?.();
      unlistenRecStatus?.();
    };
  }, [open, refreshStatus, onToast]);

  const startTimer = () => {
    stopTimer();
    setRecordSeconds(0);
    const t0 = Date.now();
    recordTimerRef.current = window.setInterval(() => {
      setRecordSeconds((Date.now() - t0) / 1000);
    }, 100);
  };

  const stopTimer = () => {
    if (recordTimerRef.current) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
  };

  const handleClose = () => {
    if (recordState === "recording") {
      if (status?.nativeRecorderSupported) {
        void cancelNativeVoiceRecording();
      } else {
        webRecorderRef.current?.cancel();
      }
      stopTimer();
      setRecordState("idle");
    }
    onClose();
  };

  const handleInstallPlugin = async () => {
    setActionError("");
    setIsInstalling(true);
    setInstallProgress({
      stage: "prepare",
      percent: 5,
      message: "正在初始化本地语音组件安装...",
      done: false,
      error: null,
    });
    try {
      await installTtsPlugin(useMirror, selectedModel);
    } catch (err) {
      setIsInstalling(false);
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleUninstallPlugin = async () => {
    setActionError("");
    try {
      await uninstallTtsPlugin(false);
      setInstallProgress(null);
      await refreshStatus();
      onToast?.("已清理本地语音组件（已保留你的音色档案）");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleStartRecord = async () => {
    setRecordError("");
    setActionError("");
    setPendingWebWavBase64(null);
    if (previewAudioUrl) {
      URL.revokeObjectURL(previewAudioUrl);
      setPreviewAudioUrl(null);
    }

    if (status?.nativeRecorderSupported) {
      try {
        setRecordState("recording");
        startTimer();
        await startNativeVoiceRecording();
      } catch (err) {
        stopTimer();
        setRecordState("idle");
        setRecordError(err instanceof Error ? err.message : String(err));
      }
    } else {
      try {
        const rec = new WebWavRecorder();
        webRecorderRef.current = rec;
        await rec.start((lvl) => setRecordLevel(lvl));
        setRecordState("recording");
        startTimer();
      } catch (err) {
        stopTimer();
        setRecordState("idle");
        setRecordError(err instanceof Error ? err.message : String(err));
      }
    }
  };

  const handleStopRecord = async () => {
    stopTimer();
    if (status?.nativeRecorderSupported) {
      await stopNativeVoiceRecording();
    } else if (webRecorderRef.current) {
      try {
        const res = webRecorderRef.current.stop();
        setPendingWebWavBase64(res.wavBase64);
        setPendingDuration(res.durationSec);
        const url = base64ToBlobUrl(res.wavBase64);
        setPreviewAudioUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return url;
        });
        setRecordLevel(0);
        setRecordState("review");
      } catch (err) {
        setRecordLevel(0);
        setRecordState("idle");
        setRecordError(err instanceof Error ? err.message : String(err));
      }
    }
  };

  const handleCommitProfile = async () => {
    setSavingProfile(true);
    setRecordError("");
    try {
      if (status?.nativeRecorderSupported) {
        await commitNativeVoiceRecording(
          currentPreset.id,
          currentPreset.text,
          pendingDuration
        );
      } else if (pendingWebWavBase64) {
        await saveVoiceWavBase64(
          pendingWebWavBase64,
          currentPreset.id,
          currentPreset.text,
          pendingDuration
        );
      }
      setRecordState("idle");
      await refreshStatus();
      onToast?.("音色档案已保存！现在可以用你的声音合成朗读了");
    } catch (err) {
      setRecordError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingProfile(false);
    }
  };

  const handlePlaySavedSample = async () => {
    try {
      const b64 = await getVoiceSampleAudio(false);
      const url = base64ToBlobUrl(b64);
      if (audioPlayerRef.current) {
        audioPlayerRef.current.src = url;
        await audioPlayerRef.current.play();
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteProfile = async () => {
    try {
      await deleteVoiceProfile();
      await refreshStatus();
      onToast?.("已删除已录制的音色档案");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSynthesizeTest = async () => {
    if (!testText.trim()) return;
    setActionError("");
    setIsSynthesizingTest(true);
    try {
      const res = await synthesizeVoice(testText.trim(), 1.0);
      const url = base64ToBlobUrl(res.audioBase64);
      setClonedAudioUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return url;
      });
      setLastInferenceSec(res.inferenceSeconds);
      if (audioPlayerRef.current) {
        audioPlayerRef.current.src = url;
        await audioPlayerRef.current.play();
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSynthesizingTest(false);
    }
  };

  const handleExportFullAudio = async () => {
    const cleanText = fullScriptText.trim();
    if (!cleanText) {
      setActionError("当前提词文稿为空，无法导出配音");
      return;
    }
    setActionError("");
    setIsExportingFull(true);
    try {
      const res = await synthesizeVoice(cleanText, 1.0);
      const url = base64ToBlobUrl(res.audioBase64);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${docTitle || "提词配音"}-我的声音.wav`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      onToast?.(`全文配音导出成功（耗时 ${res.inferenceSeconds.toFixed(1)}s）`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsExportingFull(false);
    }
  };

  const handlePlayDailySample = async (sample: VoiceSample) => {
    if (playingSampleId === sample.id) {
      audioPlayerRef.current?.pause();
      setPlayingSampleId(null);
      return;
    }
    try {
      setPlayingSampleId(sample.id);
      const b64 = await getDailyVoiceSampleAudio(sample.id);
      const url = base64ToBlobUrl(b64);
      setPreviewAudioUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return url;
      });
      if (audioPlayerRef.current) {
        audioPlayerRef.current.src = url;
        audioPlayerRef.current.onended = () => setPlayingSampleId(null);
        await audioPlayerRef.current.play();
      }
    } catch (err) {
      setPlayingSampleId(null);
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleActivateDailySample = async (sample: VoiceSample) => {
    setActivatingSampleId(sample.id);
    setActionError("");
    try {
      await activateDailyVoiceSample(sample.id);
      await refreshStatus();
      onToast?.(`已将日常样本（${sample.qualityScore} 分）设为我的声音`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setActivatingSampleId(null);
    }
  };

  const handleDeleteDailySample = async (sampleId: string) => {
    try {
      await deleteDailyVoiceSample(sampleId);
      await refreshStatus();
      onToast?.("已删除该条日常样本");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  if (!open) return null;

  const isDesktop = isTauriRuntime();
  const hasProfile = Boolean(status?.profile);
  const isPluginReady = Boolean(status?.installed);
  const dailySamples = status?.samples ?? [];
  const activeDailySampleId = status?.profile?.presetId.startsWith("daily:")
    ? status.profile.presetId.slice("daily:".length)
    : null;

  return (
    <div className="modal-backdrop" onClick={handleClose}>
      <div
        className="modal-card voice-clone-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="modal-title">
            <AudioWaveform size={18} />
            <span>我的声音复刻（本地离线）</span>
          </div>
          <button className="icon-btn" onClick={handleClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>

        <audio ref={audioPlayerRef} style={{ display: "none" }} />

        <div className="modal-body voice-modal-body">
          {!isDesktop ? (
            <p className="modal-hint">
              本地声音复刻与独立插件管理仅在桌面客户端（Tauri）运行模式下可用。
            </p>
          ) : (
            <>
              {/* Section 1: Plugin Runtime Card */}
              <section className="vc-card">
                <div className="vc-card-head">
                  <div className="vc-card-title">
                    <HardDrive size={15} />
                    <span>1. 本地语音克隆引擎（免装 Python · 按需下载）</span>
                  </div>
                  <span
                    className={`vc-badge ${isPluginReady ? "ready" : "muted"}`}
                  >
                    {loadingStatus
                      ? "检测中..."
                      : isPluginReady
                        ? `已安装 · ${status?.diskUsageMb ?? 0} MB`
                        : "未安装"}
                  </span>
                </div>

                {!isPluginReady ? (
                  <div className="vc-install-box">
                    <p className="vc-desc">
                      主程序保持轻量体积，首次使用时一键自动准备隔离的独立运行环境与语音克隆模型（{status?.backend || "Apple Silicon Metal / 跨平台"}），完全不污染系统环境。
                    </p>

                    <div className="vc-config-row">
                      <label className="vc-label">克隆模型</label>
                      <select
                        className="vc-select"
                        value={selectedModel}
                        onChange={(e) => setSelectedModel(e.target.value)}
                        disabled={isInstalling}
                      >
                        {MODEL_OPTIONS.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <label className="vc-checkbox">
                      <input
                        type="checkbox"
                        checked={useMirror}
                        onChange={(e) => setUseMirror(e.target.checked)}
                        disabled={isInstalling}
                      />
                      <span>启用国内镜像加速（清华 PyPI + HF-Mirror）</span>
                    </label>

                    {installProgress && (
                      <div className="vc-progress-wrap">
                        <div className="vc-progress-bar">
                          <div
                            className="vc-progress-fill"
                            style={{ width: `${installProgress.percent}%` }}
                          />
                        </div>
                        <div className="vc-progress-msg">
                          {installProgress.message}
                        </div>
                      </div>
                    )}

                    <button
                      className="tool-btn primary-solid vc-full-btn"
                      onClick={handleInstallPlugin}
                      disabled={isInstalling}
                    >
                      {isInstalling ? (
                        <>
                          <Loader2 size={14} className="spin" />
                          <span>正在下载配置独立语音组件...</span>
                        </>
                      ) : (
                        <>
                          <Download size={14} />
                          <span>一键下载并安装本地语音组件</span>
                        </>
                      )}
                    </button>
                  </div>
                ) : (
                  <div className="vc-ready-row">
                    <div className="vc-ready-meta">
                      <div>引擎：{status?.backend}</div>
                      <div>模型：{status?.modelId}</div>
                    </div>
                    <button
                      className="tool-btn"
                      onClick={handleUninstallPlugin}
                      title="卸载独立运行环境与模型缓存，释放磁盘空间"
                    >
                      <Trash2 size={13} />
                      <span>清理组件</span>
                    </button>
                  </div>
                )}
              </section>

              {/* Section 2: Daily Reading Passive Voice Sample Library */}
              <section className="vc-card">
                <div className="vc-card-head">
                  <div className="vc-card-title">
                    <Sparkles size={15} />
                    <span>
                      2. 日常跟读音色样本库（{dailySamples.length}/8）
                    </span>
                  </div>
                  <label className="vc-inline-toggle">
                    <input
                      type="checkbox"
                      checked={autoCollectVoice}
                      onChange={(e) => onToggleAutoCollectVoice(e.target.checked)}
                    />
                    <span>跟读时自动采集</span>
                  </label>
                </div>

                <p className="vc-desc">
                  开启后，日常使用「语音跟读」流畅读完任意一段（4.5～22 秒）时，会自动把干声与对应台词存入本地样本库，按清晰度与时长自动打分，随时可选中一条一键设为「我的声音」。
                </p>

                {dailySamples.length === 0 ? (
                  <div className="vc-empty-samples">
                    {autoCollectVoice
                      ? "暂无日常样本。平时打开「语音跟读」正常口播几段，高质量样本会自动积累在这里。"
                      : "已关闭自动采集，打开上方开关后即可在日常跟读时自动积累样本。"}
                  </div>
                ) : (
                  <div className="vc-sample-list">
                    {dailySamples.map((sample, idx) => {
                      const isActive = activeDailySampleId === sample.id;
                      const isPlaying = playingSampleId === sample.id;
                      const isActivating = activatingSampleId === sample.id;
                      return (
                        <div
                          key={sample.id}
                          className={`vc-sample-row ${isActive ? "is-active" : ""}`}
                        >
                          <div className="vc-sample-main">
                            <div className="vc-sample-meta">
                              <span className="vc-score-pill">
                                质量 {sample.qualityScore} 分
                              </span>
                              {idx === 0 && (
                                <span className="vc-best-pill">推荐</span>
                              )}
                              <span className="vc-sample-dur">
                                {sample.durationSec.toFixed(1)}s
                              </span>
                            </div>
                            <div
                              className="vc-sample-text"
                              title={sample.refText}
                            >
                              “{sample.refText}”
                            </div>
                          </div>
                          <div className="vc-sample-actions">
                            <button
                              className="tool-btn"
                              onClick={() => void handlePlayDailySample(sample)}
                              title="试听该条样本"
                            >
                              {isPlaying ? (
                                <Square size={11} />
                              ) : (
                                <Play size={11} />
                              )}
                              <span>{isPlaying ? "停止" : "试听"}</span>
                            </button>
                            <button
                              className={`tool-btn ${
                                isActive ? "voice-btn listening" : "primary-solid"
                              }`}
                              onClick={() =>
                                void handleActivateDailySample(sample)
                              }
                              disabled={isActivating || isActive}
                            >
                              <CheckCircle2 size={12} />
                              <span>
                                {isActive
                                  ? "使用中"
                                  : isActivating
                                    ? "启用中..."
                                    : "设为我的声音"}
                              </span>
                            </button>
                            <button
                              className="icon-btn"
                              onClick={() =>
                                void handleDeleteDailySample(sample.id)
                              }
                              title="删除样本"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Section 3: Preset Text Live Voice Enrollment */}
              <section className="vc-card">
                <div className="vc-card-head">
                  <div className="vc-card-title">
                    <Mic size={15} />
                    <span>3. 手动朗读校准文案（可选）</span>
                  </div>
                  <button
                    className="vc-link-btn"
                    onClick={() =>
                      setPresetIdx(
                        (prev) => (prev + 1) % VOICE_ENROLLMENT_PRESETS.length
                      )
                    }
                    disabled={recordState === "recording"}
                  >
                    <RefreshCw size={12} />
                    <span>换一句</span>
                  </button>
                </div>

                <div className="vc-preset-tag">{currentPreset.label}</div>
                <div className="vc-preset-text">“{currentPreset.text}”</div>

                {/* Live level bar when recording */}
                {recordState === "recording" && (
                  <div className="vc-meter-row">
                    <span className="pulse-dot" />
                    <div className="vc-meter-track">
                      <div
                        className="vc-meter-fill"
                        style={{
                          width: `${Math.max(8, Math.round(recordLevel * 100))}%`,
                        }}
                      />
                    </div>
                    <span className="vc-timer">{recordSeconds.toFixed(1)}s</span>
                  </div>
                )}

                {recordError && <div className="vc-error">{recordError}</div>}

                <div className="vc-actions-row">
                  {recordState === "idle" && (
                    <button
                      className="tool-btn primary-solid"
                      onClick={handleStartRecord}
                    >
                      <Mic size={14} />
                      <span>
                        {hasProfile ? "重新现场录制" : "开始现场录制（约10秒）"}
                      </span>
                    </button>
                  )}

                  {recordState === "recording" && (
                    <button
                      className="tool-btn voice-btn listening"
                      onClick={handleStopRecord}
                    >
                      <Square size={13} />
                      <span>念完了 · 结束录制</span>
                    </button>
                  )}

                  {recordState === "review" && (
                    <>
                      <button
                        className="tool-btn"
                        onClick={() => {
                          if (previewAudioUrl && audioPlayerRef.current) {
                            audioPlayerRef.current.src = previewAudioUrl;
                            void audioPlayerRef.current.play();
                          }
                        }}
                      >
                        <Play size={13} />
                        <span>回放原声 ({pendingDuration.toFixed(1)}s)</span>
                      </button>
                      <button className="tool-btn" onClick={handleStartRecord}>
                        <RefreshCw size={13} />
                        <span>重录</span>
                      </button>
                      <button
                        className="tool-btn primary-solid"
                        onClick={handleCommitProfile}
                        disabled={savingProfile}
                      >
                        <CheckCircle2 size={14} />
                        <span>
                          {savingProfile ? "保存中..." : "保存为我的音色"}
                        </span>
                      </button>
                    </>
                  )}
                </div>

                {hasProfile && status?.profile && (
                  <div className="vc-profile-banner">
                    <div className="vc-profile-info">
                      <CheckCircle2 size={14} className="vc-ok-icon" />
                      <span>
                        已记住你的音色（有效干声{" "}
                        {status.profile.durationSec.toFixed(1)} 秒）
                      </span>
                    </div>
                    <div className="vc-profile-btns">
                      <button
                        className="vc-link-btn"
                        onClick={handlePlaySavedSample}
                      >
                        <Volume2 size={12} />
                        <span>听原声</span>
                      </button>
                      <button
                        className="vc-link-btn danger"
                        onClick={handleDeleteProfile}
                      >
                        <Trash2 size={12} />
                        <span>删除</span>
                      </button>
                    </div>
                  </div>
                )}
              </section>

              {/* Section 4: Instant Clone Test & Full Script Export */}
              <section className="vc-card">
                <div className="vc-card-head">
                  <div className="vc-card-title">
                    <Volume2 size={15} />
                    <span>4. 克隆效果试听与全文配音导出</span>
                  </div>
                  {lastInferenceSec !== null && (
                    <span className="vc-badge ready">
                      上次合成 {lastInferenceSec.toFixed(1)}s
                    </span>
                  )}
                </div>

                <textarea
                  className="vc-test-input"
                  rows={2}
                  value={testText}
                  onChange={(e) => setTestText(e.target.value)}
                  placeholder="输入任意一句话，用你的克隆音色试听效果..."
                />

                {actionError && <div className="vc-error">{actionError}</div>}

                <div className="vc-actions-row">
                  <button
                    className="tool-btn primary-solid"
                    onClick={handleSynthesizeTest}
                    disabled={
                      !isPluginReady ||
                      !hasProfile ||
                      isSynthesizingTest ||
                      isExportingFull
                    }
                  >
                    {isSynthesizingTest ? (
                      <>
                        <Loader2 size={14} className="spin" />
                        <span>本地合成中（首次将加载模型）...</span>
                      </>
                    ) : (
                      <>
                        <Play size={14} />
                        <span>用我的声音试听</span>
                      </>
                    )}
                  </button>

                  <button
                    className="tool-btn"
                    onClick={handleExportFullAudio}
                    disabled={
                      !isPluginReady ||
                      !hasProfile ||
                      isSynthesizingTest ||
                      isExportingFull
                    }
                    title="将当前提词文稿全部用你的声音合成为 WAV 配音文件"
                  >
                    {isExportingFull ? (
                      <>
                        <Loader2 size={14} className="spin" />
                        <span>全文合成导出中...</span>
                      </>
                    ) : (
                      <>
                        <Download size={14} />
                        <span>导出全文配音 (.wav)</span>
                      </>
                    )}
                  </button>
                </div>
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
