# CineBox Desktop (Windows x64)

CineBox Windows 桌面客户端，采用 **Tauri 2 + 底层原生 `libmpv` + 顶层透明 WebView2** 架构（详见 [docs/windows-desktop-plan.md](../../../docs/windows-desktop-plan.md)）。

## 核心特性

- **零浏览器插件 · 0 VPS 媒体流量**：通过 `libmpv` 原生 `user-agent` / `referrer` / `http-header-fields` 与本机 `127.0.0.1` 轻量直连桥直连上游网盘/直播 CDN，彻底无需安装 Chrome/Edge 扩展，不消耗任何 VPS 媒体带宽。
- **极致 4K / HDR / 杜比视界解码**：内置调优基线（`vo=gpu-next` + `gpu-api=d3d11` + `hwdec=d3d11va` + `tone-mapping=bt.2446a` + `ewa_lanczossharp` + 256MiB 环形预读缓存 + WASAPI / HDMI 源码直通）。
- **100% 复用现有 CineBox Web 界面**：透明 WebView2 顶层保留全部 React OSD、快捷键、Canvas 弹幕与选集页面，服务端更新客户端自动同步。
- **多服务器容灾 & DoH**：支持同时配置主域名（Cloudflare）、备用 IPv6 DDNS、Tailscale / 局域网地址与 Cloudflare 优选 IP，启动时并发测速并自动选择最快线路。在任意远程页面按 `Ctrl + Shift + ,` 或 `F9` 可随时呼出桌面设置面板。

---

## 方式一：通过 GitHub Actions 直接下载安装包（推荐）

仓库已提供 [`.github/workflows/build-desktop.yml`](../../../.github/workflows/build-desktop.yml)：

1. 在 GitHub 仓库打开 **Actions → Build CineBox Windows Desktop → Run workflow**（或向 `web/shells/desktop/` 推送代码自动触发）。
2. 工作流会在 `windows-latest` 上自动：
   - 从 `shinchiro/mpv-winbuild-cmake` 下载官方 x64 `libmpv-2.dll`；
   - 运行 Rust 单元测试并编译 Tauri 2 Windows 安装包与便携版；
3. 构建完成后在 Artifacts 中下载：
   - **`CineBox-Desktop-Windows-x64-NSIS`**：标准 Windows NSIS 安装包（`.exe`）。
   - **`CineBox-Desktop-Windows-x64-Portable`**：解压即用的绿色便携版（内含 `cinebox-desktop.exe` + `libmpv-2.dll`）。

---

## 方式二：在 Windows 本机编译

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

# 开发调试运行
cargo tauri dev

# 构建 Release NSIS 安装包
cargo tauri build --bundles nsis
```

编译产物位于 `web/shells/desktop/src-tauri/target/release/bundle/nsis/`；也可将 `web/shells/desktop/src-tauri/target/release/cinebox-desktop.exe` 与 `libmpv-2.dll` 放在同一目录直接作为绿色版运行。

---

## macOS / Linux 开发自检

Rust 工程通过 `libloading` 动态加载 `libmpv-2.dll`，且 Win32 叠层模块具备跨平台 stub，因此可在 macOS / Linux 上直接验证编译与单元测试：

```bash
cd web/shells/desktop/src-tauri
cargo check
cargo test
```
