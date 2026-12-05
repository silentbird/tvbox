# CineBox iOS Shell (iPhone / iPad)

原生 iOS / iPadOS 客户端壳工程，使用 **Swift + SwiftUI + UIKit + WKWebView + Network.framework 本机直连代理 + KSPlayer (FFmpeg/VideoToolbox/Metal) & AVPlayer 双内核播放器** 构建，100% 复用现有 CineBox Web 界面，实现与 Windows 桌面端、Android 端一致的「**免插件 · 0 VPS 媒体流量 · 原生 4K 硬解**」体验。

---

## 核心特性

- **零插件 / 0 VPS 媒体流量（`LocalStreamProxy`）**：
  - 基于 Apple 原生 `Network.framework`（`NWListener` / `NWConnection`）+ `URLSessionDataDelegate` 在 `127.0.0.1:<随机端口>` 启动本机流媒体直连代理，零第三方网络依赖。
  - 支持 `GET / HEAD / OPTIONS`、`Range` / `206 Partial Content` 边下边播（零整文件缓冲）、302 重定向自定义请求头透传（`Referer / User-Agent / Cookie / Origin / Authorization`）、完整 CORS 响应头。
  - 接入 **优选 IP 直连（保留原 `Host` 与 HTTPS TLS SNI）** 与 **DoH（阿里/DNSPod）DNS 失败自动回退**。
  - 内置 **HLS (`.m3u8`) 播放列表子链接自动重写**，使需要自定义请求头的加密/防盗链 HLS 分片在 `WKWebView` 与 `AVPlayer` 中均可免插件播放。
  - App 从后台切回前台时自动检测并拉起监听端口，同步更新前端代理地址。
- **双内核原生 4K 硬解播放器（`NativePlayerViewController`）**：
  - **KSPlayer 内核（FFmpeg + VideoToolbox + Metal）**：完整支持 4K **MKV / FLV / TS / MP4 / HLS**、HEVC 10bit / AV1 (`libdav1d`) / HDR10 / 杜比视界、AC-3 / E-AC-3 / DTS / TrueHD 多音轨与内嵌字幕（含 PGS 图形字幕）；内置 4K 网盘调优基线（VideoToolbox 稳态硬解、秒开、精确 Seek、60s 预读缓冲、断流重连与 `rw_timeout` 防卡死），并支持 **原生画中画（PiP）**。
  - **AVPlayer 内核（Apple 原生）**：支持系统级 **画中画（PiP）**、**AirPlay 隔空播放**、锁屏/控制中心媒体控制；若遇到 AVPlayer 不支持的 MKV/FLV 封装，自动无缝回退至 KSPlayer。
  - **实时播放诊断 HUD**：顶部实时展示分辨率、封装格式、视频编码/位深/HDR、帧率与实时拉流网速，轻点展开完整诊断面板（解码内核、音视频规格、码率、前向缓冲与掉帧统计）。
  - **完整触控手势与 OSD**：左滑亮度、右滑音量、横滑进度、单击显隐控制栏、双击暂停/继续、长按临时 2x 快进、倍速（0.5x–3.0x）、画面比例（适应 / 平铺 / 拉伸）、外挂字幕（SRT / VTT / ASS）与上一集/下一集自动续播。
  - **一键拉起外部播放器**：支持在播放页直接调用 **Infuse / VidHub / SenPlayer / VLC / nPlayer**（若流需自定义请求头，自动经本机 `127.0.0.1` 代理转发，仍保持 0 VPS 流量）。
- **多服务器容灾 & 四阶段网络诊断**：
  - 支持同时保存 Cloudflare 主域名、IPv6 DDNS、Tailscale / 局域网地址，启动时并发探活 `/api/health` 并自动连接最快节点。
  - 支持一键四阶段网络诊断（DNS / TCP / TLS / HTTP 延迟与解析 IP），支持阿里 DoH (`223.5.5.5`)、DNSPod DoH (`119.29.29.29`)、IPv4 优先与优选 IP 映射配置。

---

## JS Bridge 契约 (`window.__CINEBOX_IOS__`)

| 属性 / 方法 | 说明 |
| --- | --- |
| `version` | `'1.0.0'` |
| `platform` | `'ios'` |
| `isPad` | `boolean`（是否为 iPad） |
| `hasKsPlayer` | `boolean`（是否内置 KSPlayer FFmpeg 全格式内核） |
| `localProxyBaseUrl` | `'http://127.0.0.1:<port>'` |
| `getLocalProxyBaseUrl()` | 返回本机直连代理基地址 |
| `registerStreamRule({ url, headers? })` | 异步返回 `Promise<{ ok, proxyUrl?, error? }>`（经 `WKScriptMessageHandlerWithReply` 实现） |
| `playNative({ url, headers, title, positionSec, durationSec, subs, hasNext, hasPrev })` | 拉起原生全屏双内核播放器 |
| `openExternalPlayer({ app, url, headers?, title? })` | 拉起 Infuse / VidHub / SenPlayer / VLC / nPlayer |
| `openServerSettings()` | 打开原生服务器与网络设置面板 |

原生播放器通过 `window.dispatchEvent(new CustomEvent('cinebox-ios-player-event', { detail }))` 向前端回传事件：
`{ type: 'progress' | 'ended' | 'next' | 'prev' | 'closed' | 'error', currentTime, duration, message }`。

---

## 方式一：通过 GitHub Actions 直接下载 IPA（推荐）

仓库已提供 [`.github/workflows/build-ios-shell.yml`](../../../.github/workflows/build-ios-shell.yml)：

1. 在 GitHub 仓库打开 **Actions → Build iOS Shell IPA → Run workflow**（或向 `web/shells/ios/` 推送代码自动触发），可选择：
   - **`ksplayer`（默认）**：内置 KSPlayer (FFmpeg) + AVPlayer 双内核，支持 4K MKV / HDR / 杜比全格式。
   - **`avplayer`**：零第三方依赖轻量版，体积更小，支持 MP4 / HLS / PiP / AirPlay。
2. 构建完成后，在 **GitHub Releases (`latest`)** 或 Actions Artifacts 中下载 `CineBox-iOS-v1.0.0-unsigned.ipa`。
3. **安装到 iPhone / iPad（自签 / 侧载）**：
   - **TrollStore（巨魔）**：直接导入 IPA 永久安装，无需重签。
   - **AltStore / SideStore / Sideloadly**：使用个人 Apple ID 签名安装（每 7 天自动续签）。
   - **个人开发者证书 / 企业签**：使用 Feather / ESign / 牛蛙助手等工具签名安装。

---

## 方式二：在 macOS 本机使用 Xcode 编译安装到真机

### 前置依赖

- macOS + Xcode 16+（若使用 Xcode 26 且启用 KSPlayer，需安装 Metal Toolchain：`xcodebuild -downloadComponent MetalToolchain`）
- [XcodeGen](https://github.com/yonaskolb/XcodeGen)：`brew install xcodegen`

### 生成 Xcode 工程并运行

```bash
# 1. 生成双内核工程（首次运行若无 ios/Vendor/KSPlayer 会自动下载）
./web/shells/ios/scripts/generate-project.sh --ksplayer

# 如需零依赖轻量 AVPlayer 版，可改用：
# ./web/shells/ios/scripts/generate-project.sh --avplayer-only

# 2. 用 Xcode 打开工程
open web/shells/ios/CineBoxShell.xcodeproj
```

在 Xcode 中选择 `CineBoxShell` target → **Signing & Capabilities** 选择你的 Apple ID / Team，连接 iPhone / iPad 后点击 **Run (⌘R)** 即可直接安装运行。

### 命令行编译与单元测试

```bash
# 真机架构无签名编译验证
xcodebuild build \
  -project web/shells/ios/CineBoxShell.xcodeproj \
  -scheme CineBoxShell \
  -configuration Debug \
  -destination 'generic/platform=iOS' \
  -derivedDataPath web/shells/ios/DerivedData \
  CODE_SIGNING_ALLOWED=NO

# 运行单元测试（模拟器）
xcodebuild test \
  -project web/shells/ios/CineBoxShell.xcodeproj \
  -scheme CineBoxShell \
  -configuration Debug \
  -destination 'platform=iOS Simulator,name=iPhone 16' \
  -derivedDataPath web/shells/ios/DerivedData \
  CODE_SIGNING_ALLOWED=NO
```
