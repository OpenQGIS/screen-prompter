import React, { useMemo, useState } from "react";
import { BookOpen, FolderCog, RefreshCw, Search, FileText } from "lucide-react";
import { LibraryScriptItem } from "../types";

interface ScriptLibraryPopoverProps {
  open: boolean;
  libraryDir: string;
  items: LibraryScriptItem[];
  loading: boolean;
  error: string;
  activeRelPath: string | null;
  onPickFolder: () => void;
  onRefresh: () => void;
  onSelect: (item: LibraryScriptItem) => void;
}

export const ScriptLibraryPopover: React.FC<ScriptLibraryPopoverProps> = ({
  open,
  libraryDir,
  items,
  loading,
  error,
  activeRelPath,
  onPickFolder,
  onRefresh,
  onSelect,
}) => {
  const [query, setQuery] = useState("");

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? items.filter(
          (item) =>
            item.title.toLowerCase().includes(q) ||
            item.project.toLowerCase().includes(q) ||
            item.relPath.toLowerCase().includes(q)
        )
      : items;

    const map = new Map<string, LibraryScriptItem[]>();
    for (const item of filtered) {
      const list = map.get(item.project) ?? [];
      list.push(item);
      map.set(item.project, list);
    }
    return Array.from(map.entries());
  }, [items, query]);

  if (!open) return null;

  return (
    <div
      className="library-popover"
      onClick={(e) => e.stopPropagation()}
      role="dialog"
      aria-label="项目脚本库"
    >
      <div className="library-header">
        <div className="library-title">
          <BookOpen size={14} />
          <span>项目脚本库（Obsidian 直连）</span>
        </div>
        <div className="library-header-actions">
          <button
            className="library-mini-btn"
            onClick={onRefresh}
            disabled={!libraryDir || loading}
            title="重新扫描目录"
          >
            <RefreshCw size={12} className={loading ? "spin" : ""} />
          </button>
          <button
            className="library-mini-btn"
            onClick={onPickFolder}
            title="选择 Obsidian Projects 或脚本目录"
          >
            <FolderCog size={12} />
            <span>{libraryDir ? "更换目录" : "选择目录"}</span>
          </button>
        </div>
      </div>

      {libraryDir ? (
        <div className="library-path" title={libraryDir}>
          {libraryDir}
        </div>
      ) : (
        <div className="library-empty-guide">
          <p>绑定 Obsidian 的 <code>Projects</code> 目录后，自动扫描各项目下的 <code>录屏提示词/*.md</code> 与口播脚本，点选即刻上屏。</p>
          <button className="library-primary-btn" onClick={onPickFolder}>
            <FolderCog size={13} />
            <span>选择 Obsidian 项目目录</span>
          </button>
        </div>
      )}

      {libraryDir && (
        <>
          <div className="library-search">
            <Search size={13} />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索项目名或脚本标题..."
            />
          </div>

          {error && <div className="library-error">{error}</div>}

          <div className="library-list">
            {grouped.length === 0 && !loading ? (
              <div className="library-empty-hint">
                {items.length === 0
                  ? "未扫描到提词脚本（支持 Projects/<项目>/录屏提示词/*.md 或含「口播/提词/录屏/脚本」的文件）"
                  : "没有匹配的脚本"}
              </div>
            ) : (
              grouped.map(([project, list]) => (
                <div key={project} className="library-group">
                  <div className="library-group-title">{project}</div>
                  {list.map((item) => {
                    const isActive = activeRelPath === item.relPath;
                    return (
                      <button
                        key={item.relPath}
                        className={`library-item ${isActive ? "active" : ""}`}
                        onClick={() => onSelect(item)}
                        title={item.relPath}
                      >
                        <FileText size={13} className="library-item-icon" />
                        <span className="library-item-name">{item.title}</span>
                        {item.isPromptFolder && (
                          <span className="library-item-tag">提词稿</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        </>
      )}
    </div>
  );
};
