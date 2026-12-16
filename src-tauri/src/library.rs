use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::time::UNIX_EPOCH;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const MAX_SCRIPT_BYTES: u64 = 2 * 1024 * 1024;
const MAX_SCAN_DEPTH: usize = 4;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryScriptItem {
    pub project: String,
    pub title: String,
    pub rel_path: String,
    pub modified_ms: u64,
    pub is_prompt_folder: bool,
}

pub fn read_clipboard_text() -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        let output = Command::new("pbpaste")
            .output()
            .map_err(|e| format!("读取剪贴板失败: {e}"))?;
        if !output.status.success() {
            return Err("系统剪贴板读取失败".to_string());
        }
        return Ok(String::from_utf8_lossy(&output.stdout).into_owned());
    }

    #[cfg(target_os = "windows")]
    {
        let output = Command::new("powershell")
            .creation_flags(CREATE_NO_WINDOW)
            .args(["-NoProfile", "-Command", "Get-Clipboard -Raw"])
            .output()
            .map_err(|e| format!("读取剪贴板失败: {e}"))?;
        if !output.status.success() {
            return Err("系统剪贴板读取失败".to_string());
        }
        return Ok(String::from_utf8_lossy(&output.stdout).into_owned());
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Err("当前平台暂不支持原生剪贴板读取".to_string())
    }
}

pub fn pick_library_folder() -> Result<Option<String>, String> {
    #[cfg(target_os = "macos")]
    {
        let script = r#"try
POSIX path of (choose folder with prompt "选择 Obsidian 项目文稿目录（如 Projects 或脚本文件夹）")
on error number -128
return ""
end try"#;
        let output = Command::new("osascript")
            .args(["-e", script])
            .output()
            .map_err(|e| format!("打开文件夹选择器失败: {e}"))?;
        let raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if raw.is_empty() {
            return Ok(None);
        }
        let cleaned = raw.trim_end_matches('/').to_string();
        return Ok(Some(if cleaned.is_empty() { raw } else { cleaned }));
    }

    #[cfg(target_os = "windows")]
    {
        let ps = r#"Add-Type -AssemblyName System.Windows.Forms
$dlg = New-Object System.Windows.Forms.FolderBrowserDialog
$dlg.Description = '选择 Obsidian 项目文稿目录（如 Projects 或脚本文件夹）'
if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dlg.SelectedPath }"#;
        let output = Command::new("powershell")
            .creation_flags(CREATE_NO_WINDOW)
            .args(["-NoProfile", "-STA", "-Command", ps])
            .output()
            .map_err(|e| format!("打开文件夹选择器失败: {e}"))?;
        let raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if raw.is_empty() {
            return Ok(None);
        }
        return Ok(Some(raw));
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Err("当前平台暂不支持原生目录选择".to_string())
    }
}

fn is_ignored_dir(name: &str) -> bool {
    name.starts_with('.')
        || name == "node_modules"
        || name == "target"
        || name == "_tasks"
        || name == "dist"
        || name == "build"
}

fn is_prompt_folder_name(name: &str) -> bool {
    let lower = name.to_lowercase();
    name.contains("录屏")
        || name.contains("提词")
        || name.contains("口播")
        || name.contains("宣发")
        || lower.contains("prompter")
        || lower.contains("scripts")
}

fn is_script_filename_hint(name: &str) -> bool {
    let lower = name.to_lowercase();
    name.contains("口播")
        || name.contains("提词")
        || name.contains("录屏")
        || name.contains("宣发")
        || name.contains("演讲")
        || name.contains("脚本")
        || lower.contains("script")
        || lower.contains("prompter")
}

fn has_supported_ext(path: &Path) -> bool {
    match path.extension().and_then(|e| e.to_str()) {
        Some(ext) => matches!(ext.to_lowercase().as_str(), "md" | "markdown" | "txt"),
        None => false,
    }
}

fn walk_dir(
    root: &Path,
    current: &Path,
    depth: usize,
    in_prompt_folder: bool,
    out: &mut Vec<LibraryScriptItem>,
) {
    if depth > MAX_SCAN_DEPTH {
        return;
    }
    let Ok(entries) = fs::read_dir(current) else {
        return;
    };

    for entry in entries.flatten() {
        let path = entry.path();
        let file_name = entry.file_name().to_string_lossy().into_owned();
        if file_name.starts_with('.') {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };

        if meta.is_dir() {
            if is_ignored_dir(&file_name) {
                continue;
            }
            let next_prompt = in_prompt_folder || is_prompt_folder_name(&file_name);
            walk_dir(root, &path, depth + 1, next_prompt, out);
            continue;
        }

        if !meta.is_file() || meta.len() > MAX_SCRIPT_BYTES || !has_supported_ext(&path) {
            continue;
        }

        // Include if:
        // 1) inside a dedicated prompt/script folder (e.g. Projects/<Proj>/录屏提示词/*.md)
        // 2) filename carries a script/prompter hint anywhere within depth <= 2
        // 3) directly placed in root folder (depth == 0)
        let include = in_prompt_folder
            || depth == 0
            || (depth <= 2 && is_script_filename_hint(&file_name));

        if !include {
            continue;
        }

        let Ok(rel) = path.strip_prefix(root) else {
            continue;
        };
        let rel_parts: Vec<String> = rel
            .components()
            .filter_map(|c| match c {
                Component::Normal(os) => Some(os.to_string_lossy().into_owned()),
                _ => None,
            })
            .collect();

        let project = if rel_parts.len() >= 2 {
            // If root is Vault root and path starts with Projects/<Proj>/..., pick <Proj>
            if rel_parts[0].eq_ignore_ascii_case("projects") && rel_parts.len() >= 3 {
                rel_parts[1].clone()
            } else {
                rel_parts[0].clone()
            }
        } else {
            root.file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| "默认目录".to_string())
        };

        let title = path
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or(file_name);

        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        out.push(LibraryScriptItem {
            project,
            title,
            rel_path: rel_parts.join("/"),
            modified_ms,
            is_prompt_folder: in_prompt_folder,
        });
    }
}

pub fn scan_script_library(root_dir: &str) -> Result<Vec<LibraryScriptItem>, String> {
    let trimmed = root_dir.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let root = fs::canonicalize(Path::new(trimmed))
        .map_err(|_| format!("目录不存在或无法访问: {trimmed}"))?;
    if !root.is_dir() {
        return Err(format!("路径不是文件夹: {trimmed}"));
    }

    let mut items = Vec::new();
    walk_dir(&root, &root, 0, false, &mut items);

    items.sort_by(|a, b| {
        b.is_prompt_folder
            .cmp(&a.is_prompt_folder)
            .then_with(|| b.modified_ms.cmp(&a.modified_ms))
            .then_with(|| a.title.cmp(&b.title))
    });
    Ok(items)
}

pub fn read_library_script(root_dir: &str, rel_path: &str) -> Result<String, String> {
    let root = fs::canonicalize(Path::new(root_dir.trim()))
        .map_err(|_| "脚本库目录不存在或无法访问".to_string())?;
    let mut joined = PathBuf::from(&root);
    for part in rel_path.split('/') {
        if part.is_empty() || part == "." || part == ".." {
            return Err("非法文件路径".to_string());
        }
        joined.push(part);
    }
    let canonical = fs::canonicalize(&joined).map_err(|_| "文稿文件不存在".to_string())?;
    if !canonical.starts_with(&root) {
        return Err("禁止访问脚本库目录以外的文件".to_string());
    }
    let meta = fs::metadata(&canonical).map_err(|e| format!("读取文件信息失败: {e}"))?;
    if meta.len() > MAX_SCRIPT_BYTES {
        return Err("文稿文件超过 2MB 上限".to_string());
    }
    fs::read_to_string(&canonical).map_err(|e| format!("读取文稿失败: {e}"))
}
