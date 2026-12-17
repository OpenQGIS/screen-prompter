# 录屏提词器（Screen Prompter）

跨平台桌面录屏提词工具（支持 **macOS** 与 **Windows**），基于 **Tauri v2 + React + Rust** 构建，极简轻量（macOS 完整包仅 ~13 MB）。

## 一键下载

| 平台 | 直接下载 | 说明 |
| :--- | :--- | :--- |
| **Windows 安装版（推荐）** | [下载 Windows-x64-setup.exe](https://github.com/OpenQGIS/screen-prompter/releases/download/v0.1.0/ScreenPrompter-v0.1.0-Windows-x64-setup.exe) | 标准 NSIS 安装版，覆盖安装即可升级 |
| **Windows 绿色便携版** | [下载 Windows-x64-portable.zip](https://github.com/OpenQGIS/screen-prompter/releases/download/v0.1.0/ScreenPrompter-v0.1.0-Windows-x64-portable.zip) | 免安装绿色版，解压即用 |
| **macOS 安装镜像（推荐）** | [下载 macOS-universal.dmg](https://github.com/OpenQGIS/screen-prompter/releases/download/v0.1.0/ScreenPrompter-v0.1.0-macOS-universal.dmg) | Universal 通用包（Apple Silicon + Intel），打开拖入「应用程序」 |
| **macOS 绿色应用包** | [下载 macOS-universal.app.zip](https://github.com/OpenQGIS/screen-prompter/releases/download/v0.1.0/ScreenPrompter-v0.1.0-macOS-universal.app.zip) | 解压直接获得 `录屏提词器.app` |

## 核心特性

- **普通模式 / 录屏模式一键切换**：
  - **普通模式**：不置顶、可正常截屏与切换窗口，方便写稿、改稿与日常使用。
  - **录屏模式**：一键同时开启 **窗口置顶 + 系统级录屏隐身**（macOS 调用 `NSWindow.sharingType = .none`，Windows 调用 `WDA_EXCLUDEFROMCAPTURE`），在 OBS、系统录屏、腾讯会议、Zoom 共享全屏时仅自己可见，画面完全不穿帮。
- **macOS 原生语音跟读（逐字变灰 + 平滑滚动）**：
  - 内置 macOS 原生 `SFSpeechRecognizer` 桥接，免下载模型、零体积负担；开口朗读时已读文字逐字柔和变灰，窗口自动平滑跟随，自动无缝续接突破 60 秒时长限制。
- **大字聚焦排版与快速跳过**：
  - 空行自动分段，支持 **聚焦 / 对照**（左侧大纲 + 右侧提词）双视图切换；
  - 支持 **3 种快速跳过**：语音跟读自动跨段识别跳过、工具栏/快捷键一键跳过当前段、悬停任意段落标记「不读」跳过。
- **鼠标穿透 + 全局快捷键**：
  - 支持开启点击穿透，边看台词边操作底层软件；即使焦点在别的软件里，全局快捷键依然生效：
    - `Cmd/Ctrl + Shift + ↓` / `↑`：下一段 / 上一段
    - `Cmd/Ctrl + Shift + →`：快速跳过当前段
    - `Cmd/Ctrl + Shift + Space`：开始 / 暂停定时提词
    - `Cmd/Ctrl + Shift + R`：一键切换「普通模式 / 录屏模式」
    - `Cmd/Ctrl + Shift + P`：切换鼠标穿透
- **手机扫码遥控（局域网免 App）**：
  - 内置轻量 HTTP + SSE 实时同步服务，点击右上角「配对手机」，iPhone / 安卓扫码即可无线翻页并实时查看当前/下一段台词。
- **文稿导入导出与主题**：
  - 支持点击打开或直接拖入 `.txt` / `.md` 文件，支持导出 `.md`，内置极简白 / 暗夜黑 / 半透明三种主题。

## 本地开发与打包

前置依赖：Node.js 18+、pnpm、Rust 工具链（macOS 需安装 Xcode Command Line Tools 以编译 Swift 语音桥接）。

```bash
# 安装前端依赖
pnpm install

# 启动桌面端开发模式（macOS / Windows 通用）
pnpm tauri dev

# 打包当前平台安装包（macOS 生成 .app/.dmg，Windows 生成单文件 .exe/.msi）
pnpm tauri build
```

## 跨平台自动构建与发布（GitHub Actions）

仓库已内置跨平台构建与发布工作流 [`.github/workflows/release.yml`](.github/workflows/release.yml)，支持自动编译并发布 **Windows (`.exe` + 便携 `.zip`)** 与 **macOS Universal (`.dmg` + `.app.zip`)**：

- **触发门槛**：仅在推送版本号标签（如 `git tag v0.1.0 && git push origin v0.1.0`）或手动触发 `workflow_dispatch` 时运行；普通提交不会消耗 CI 额度。
- **发布门槛**：自动校验 Tag 与 `src-tauri/tauri.conf.json` 版本号一致，且必须 **Windows + macOS 双平台全部编译成功** 才会创建 GitHub Release 并同步更新本 README 下载链接。

## 开源协议（License）

本项目采用 **AGPL-3.0 + 非商用限制条款（Strong Copyleft & Non-Commercial）**，详见 [LICENSE](LICENSE)：

- **严禁商用**：未经版权方书面授权，禁止任何形式的售卖、付费打包、商业软件集成或商业 SaaS 部署；
- **最强传染性（AGPL-3.0）**：个人/学习/非商用场景下的任何修改、二次分发或网络服务部署，均必须保留版权声明，并以**完全相同的协议**公开全部衍生源码。
- 如需商业授权，请通过 GitHub 仓库联系作者。
