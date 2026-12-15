import React from "react";
import {
  Pin,
  MousePointerClick,
  EyeOff,
  Sun,
  Moon,
  Sparkles,
  Keyboard,
  Mic,
} from "lucide-react";
import { PrompterSettings, SpeechLocale, ThemeMode } from "../types";

interface MoreControlsPopoverProps {
  open: boolean;
  settings: PrompterSettings;
  onUpdate: (patch: Partial<PrompterSettings>) => void;
}

export const MoreControlsPopover: React.FC<MoreControlsPopoverProps> = ({
  open,
  settings,
  onUpdate,
}) => {
  if (!open) return null;

  const themes: Array<{ id: ThemeMode; label: string; icon: React.ReactNode }> = [
    { id: "light", label: "极简白", icon: <Sun size={13} /> },
    { id: "dark", label: "暗夜黑", icon: <Moon size={13} /> },
    { id: "glass", label: "半透明", icon: <Sparkles size={13} /> },
  ];

  return (
    <div className="popover-panel" onClick={(e) => e.stopPropagation()}>
      <div className="popover-section">
        <div className="popover-section-title">窗口特性（录屏核心）</div>

        <label className="toggle-row">
          <span className="toggle-label">
            <EyeOff size={14} />
            <span>录屏隐身（防截屏/防录屏）</span>
          </span>
          <input
            type="checkbox"
            checked={settings.stealthMode}
            onChange={(e) => onUpdate({ stealthMode: e.target.checked })}
          />
        </label>

        <label className="toggle-row">
          <span className="toggle-label">
            <Pin size={14} />
            <span>窗口始终置顶</span>
          </span>
          <input
            type="checkbox"
            checked={settings.alwaysOnTop}
            onChange={(e) => onUpdate({ alwaysOnTop: e.target.checked })}
          />
        </label>

        <label className="toggle-row">
          <span className="toggle-label">
            <MousePointerClick size={14} />
            <span>鼠标穿透（操作底层软件）</span>
          </span>
          <input
            type="checkbox"
            checked={settings.clickThrough}
            onChange={(e) => onUpdate({ clickThrough: e.target.checked })}
          />
        </label>
        <div className="micro-tip">
          开启鼠标穿透后，按 <code>Cmd/Ctrl + Shift + P</code> 可随时恢复点击。
        </div>
      </div>

      <div className="popover-divider" />

      <div className="popover-section">
        <div className="popover-section-title">排版与显示</div>

        <div className="slider-row">
          <div className="slider-header">
            <span>正文字号</span>
            <span>{settings.fontSize}px</span>
          </div>
          <input
            type="range"
            min={22}
            max={68}
            step={2}
            value={settings.fontSize}
            onChange={(e) => onUpdate({ fontSize: Number(e.target.value) })}
          />
        </div>

        <div className="slider-row">
          <div className="slider-header">
            <span>背景不透明度</span>
            <span>{Math.round(settings.opacity * 100)}%</span>
          </div>
          <input
            type="range"
            min={0.25}
            max={1}
            step={0.05}
            value={settings.opacity}
            onChange={(e) => onUpdate({ opacity: Number(e.target.value) })}
          />
        </div>

        <div className="slider-row">
          <div className="slider-header">
            <span>自动翻段节奏</span>
            <span>{settings.autoAdvanceSeconds} 秒/段</span>
          </div>
          <input
            type="range"
            min={2}
            max={20}
            step={1}
            value={settings.autoAdvanceSeconds}
            onChange={(e) =>
              onUpdate({ autoAdvanceSeconds: Number(e.target.value) })
            }
          />
        </div>

        <div className="theme-switcher">
          {themes.map((t) => (
            <button
              key={t.id}
              className={`theme-chip ${settings.theme === t.id ? "active" : ""}`}
              onClick={() => onUpdate({ theme: t.id })}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          ))}
        </div>

        <div className="slider-row" style={{ marginTop: 4 }}>
          <div className="slider-header">
            <span className="toggle-label">
              <Mic size={13} />
              <span>语音跟读语言</span>
            </span>
          </div>
          <div className="theme-switcher" style={{ gridTemplateColumns: "1fr 1fr" }}>
            {(
              [
                { id: "zh-CN", label: "中文（普通话）" },
                { id: "en-US", label: "English (US)" },
              ] as Array<{ id: SpeechLocale; label: string }>
            ).map((lang) => (
              <button
                key={lang.id}
                className={`theme-chip ${settings.speechLocale === lang.id ? "active" : ""}`}
                onClick={() => onUpdate({ speechLocale: lang.id })}
              >
                <span>{lang.label}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="popover-divider" />

      <div className="popover-section">
        <div className="popover-section-title">
          <Keyboard size={13} style={{ marginRight: 4, verticalAlign: -2 }} />
          全局快捷键（切到别的软件也有效）
        </div>
        <div className="shortcut-grid">
          <span>下一段 / 上一段</span>
          <code>Cmd/Ctrl + Shift + ↓ / ↑</code>
          <span>快速跳过当前段</span>
          <code>Cmd/Ctrl + Shift + →</code>
          <span>开始 / 暂停定时提词</span>
          <code>Cmd/Ctrl + Shift + Space</code>
          <span>切换录屏隐身</span>
          <code>Cmd/Ctrl + Shift + H</code>
          <span>切换窗口置顶</span>
          <code>Cmd/Ctrl + Shift + T</code>
          <span>切换鼠标穿透</span>
          <code>Cmd/Ctrl + Shift + P</code>
        </div>
      </div>
    </div>
  );
};
