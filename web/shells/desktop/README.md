# CineBox Desktop (Windows x64 & macOS Apple Silicon / Intel)

CineBox 跨平台桌面客户端，采用 **Tauri 2 + 底层原生 `libmpv` + 顶层透明 WebView** 架构（详见 [docs/windows-desktop-plan.md](../../../docs/windows-desktop-plan.md)）。

## 核心特性

- **零浏览器插件 · 0 VPS 媒体流量**：通过 `libmpv` 原生 `user-agent` / `referrer` / `http-header-fields` 与本机 `127.0.0.1` 轻量直连桥直连上游网盘/直播 CDN，彻底无需安装 Chrome/Edge 扩展，不消耗任何 VPS 媒体带宽。
- **极致 4K / HDR / 杜比视界解码**：
  - **Windows**：`vo=gpu-next` + `gpu-api=d3d11` + `hwdec=d3d11va` + `tone-mapping=bt.2446a` + `ewa_lanczossharp` + 256MiB 环形预读缓存 + WASAPI / HDMI 源码直通。
  - **macOS**：`vo=libmpv` 原生 `CAOpenGLLayer` 内嵌视图（严格锁在透明 `WKWebView` 下层，完整支持窗口拖动、画中画小窗与原生全屏）+ `hwdec=videotoolbox`（Apple Silicon / Intel 硬解）+ EDR / HDR 直通 + CoreAudio。
- **100% 复用现有 CineBox Web 界面**：透明 WebView 顶层保留全部 React OSD、快捷键、Canvas 弹幕、直播聚合与选集页面，服务端更新客户端自动同步。
- **多服务器容灾 & DoH**：支持同时配置主域名（Cloudflare）、备用 IPv6 DDNS、Tailscale / 局域网地址与 Cloudflare 优选 IP，启动时并发测速并自动选择最快线路。
  - Windows：任意页面按 `Ctrl + Shift + ,` 或 `F9` 呼出桌面设置；
  - macOS：任意页面按 `⌘ + ,`（或 `⌘ + Shift + ,` / `F9`）呼出桌面设置。
- **应用内一键静默更新**：自动检测 GitHub Release 最新版本，Windows 自动静默运行 NSIS 并重启，macOS 自动挂载 DMG 静默替换 `.app` 并重启。

---

## 方式一：通过 GitHub Actions 直接下载安装包（推荐）

仓库已提供 [`.github/workflows/build-desktop.yml`](../../../.github/workflows/build-desktop.yml)：

1. 在 GitHub 仓库打开 **Actions → Build CineBox Desktop (Windows & macOS) → Run workflow**（或向 `web/shells/desktop/` 推送代码自动触发）。
2. 构建完成后可在 GitHub Release (`latest`) 或 Artifacts 中直接下载：
   - **macOS Apple Silicon (M1–M4)**：`CineBox-Desktop-v*-macOS-arm64.dmg`（已内置完整 `libmpv.2.dylib` 与全部依赖，拖入「应用程序」即用，无需本机安装 Homebrew / mpv）
   - **macOS Intel**：`CineBox-Desktop-v*-macOS-x64.dmg`
   - **Windows x64 安装版**：`CineBox-Desktop-v*-Windows-x64-Setup.exe`
   - **Windows x64 便携版**：`CineBox-Desktop-v*-Windows-x64-Portable.zip`

> **macOS 首次打开提示「已损坏」或「无法验证开发者」**：由于安装包为开源自签名（ad-hoc），首次拖入 `/Applications` 后在终端执行一次：
> ```bash
> xattr -cr "/Applications/CineBox Desktop.app"
> ```
> 即可正常打开（后续应用内一键更新会自动清理隔离属性）。

---

## 方式二：在 macOS 本机编译

### 前置依赖

1. **Xcode Command Line Tools**：`xcode-select --install`
2. **Rust 工具链**：<https://rustup.rs/>
3. **Tauri CLI v2**：
   ```bash
   cargo install tauri-cli --version "^2" --locked
   ```
4. **Homebrew `mpv`**（提供 `libmpv.2.dylib`）：
   ```bash
   brew install mpv
   ```

### 开发运行 & 打包自包含 DMG

```bash
cd web/shells/desktop/src-tauri

# 开发调试（会自动加载 /opt/homebrew/lib/libmpv.2.dylib 或 /usr/local/lib/libmpv.2.dylib）
mkdir -p resources && touch resources/.keep
cargo tauri dev

# 构建 Release .app
cargo tauri build --bundles app

# 将 libmpv 与全部依赖打进 .app/Contents/Frameworks 并生成自包含 .dmg
../scripts/bundle-macos-libmpv.sh \
  "target/release/bundle/macos/CineBox Desktop.app" \
  "target/release/bundle/macos/CineBox-Desktop-macOS.dmg"
```

---

## 方式三：在 Windows 本机编译

### 前置依赖

1. **Rust 工具链**（stable MSVC）：<https://rustup.rs/>
2. **Visual Studio Build Tools 2022**（勾选「使用 C++ 的桌面开发」）
3. **Tauri CLI v2**：
   ```powershell
   cargo install tauri-cli --version "^2" --locked
   ```
4. **官方 x64 `libmpv-2.dll`**：
   - 从 <https://github.com/shinchiro/mpv-winbuild-cmake/releases> 下载最新的 `mpv-dev-x86_64-*.7z`；
   - 解压其中的 `libmpv-2.dll` 并放入 `web/shells/desktop/src-tauri/resources/libmpv-2.dll`。

### 编译命令

```powershell
cd web/shells/desktop/src-tauri
cargo tauri dev
cargo tauri build --bundles nsis
```

---

## 单元测试自检

```bash
cd web/shells/desktop/src-tauri
cargo check
cargo test
```
