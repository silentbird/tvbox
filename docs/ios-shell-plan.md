# CineBox iOS 客户端壳技术方案（WKWebView + 本机直连代理 + KSPlayer/AVPlayer 双内核）

> 状态：已落地实施  
> 适用目标：iOS 16+ / iPadOS 16+（iPhone & iPad）  
> 核心原则：**零浏览器插件、0 VPS 媒体流量、100% 复用现有 Web 界面、原生 4K MKV / HDR / 画中画 / AirPlay 体验**

---

## 1. 设计背景与定位

CineBox Web 端此前已完成两套免插件客户端壳方案：
- **Windows 桌面端 (`desktop/`)**：Tauri 2 + 底层原生 `libmpv` + 顶层透明 WebView2 + 本机 `127.0.0.1` 桥接。
- **Android 端 (`android-shell/`)**：Kotlin + WebView + `127.0.0.1` `LocalStreamProxy` + Media3 (ExoPlayer) 原生播放器 + 多线路/DoH 容灾。

在 iOS Safari / PWA 浏览器下存在三项固有瓶颈：
1. 无法安装桌面 Chrome/Edge 直连扩展，无法为夸克 / 百度 / UC / 直播流注入 `Referer / User-Agent / Cookie` 与 CORS 头；
2. HTTPS 页面下拦截 HTTP 媒体流（Mixed Content）；
3. Safari `<video>` 不支持 MKV / FLV 封装与 AC-3 / DTS / TrueHD 音轨，且纯 JS/WASM 解码在高码率 4K 下发热严重。

`ios-shell/`（与独立原生 App `ios/` 并列，互不干扰）正是为解决上述瓶颈而设计的 **CineBox Web 专属 iOS 客户端壳**。

---

## 2. 整体架构

```text
+------------------------------------------------------------------------+
|  UI Layer: WKWebView (100% 复用已部署的 CineBox React Web 前端)          |
|  - document-start 注入 window.__CINEBOX_IOS__                          |
|  - 通过 WKScriptMessageHandlerWithReply 实现异步 Promise 双向桥接       |
|  - 支持右滑返回手势、Cookie 持久化、深色状态栏与悬浮「线路」入口         |
+----------------------------------▲-------------------------------------+
                                   │ WKScriptMessageHandlerWithReply
                                   │ + CustomEvent('cinebox-ios-player-event')
+----------------------------------▼-------------------------------------+
|  iOS Native Core (Swift)                                               |
|  1. LocalStreamProxy (Network.framework NWListener @ 127.0.0.1:<port>) |
|     - GET/HEAD/OPTIONS + Range/206 零整文件缓冲流式转发                 |
|     - 自定义 Referer/UA/Cookie 注入 + 302 重定向保留头 + 完整 CORS      |
|     - 优选 IP 直连（保留 Host + TLS SNI）与 DoH DNS 失败自动回退        |
|     - HLS (.m3u8) 子分片与 KEY/MAP URI 自动代理重写                     |
|  2. ServerConfigStore & NetworkResilience                              |
|     - 多服务器入口管理、启动并发测速自动择优                            |
|     - 四阶段网络诊断 (DNS / TCP / TLS / HTTP) + DoH / 优选 IP 配置      |
|  3. NativePlayerViewController (全屏横屏原生播放器)                     |
|     - 双内核切换：KSPlayer (FFmpeg+VideoToolbox+Metal) <-> AVPlayer     |
|     - 4K 网盘调优：秒开/精确Seek/60s缓冲/断流重连 + 双内核画中画 (PiP)  |
|     - 实时格式徽章与诊断面板（分辨率/编码/HDR/帧率/网速/缓冲/掉帧）     |
|     - AirPlay / 锁屏控制 / 完整手势 / 外挂字幕解析                      |
|     - 一键拉起 Infuse / VidHub / SenPlayer / VLC / nPlayer              |
+------------------------------------------------------------------------+
```

---

## 3. Web 前端统一接入策略

Web 端通过 `web/src/lib/nativeShellBridge.ts` 将 Windows / Android / iOS 三端客户端壳统一抽象：
- `isNativeShell()`：三端均自动识别为免插件直连环境，隐藏浏览器扩展安装/更新引导。
- `registerNativeStreamRule()` / `rewriteUrlForNativeShell()`：在 iOS 壳中自动调用 `window.__CINEBOX_IOS__.registerStreamRule(...)`，将需改头或防盗链流改写为 `http://127.0.0.1:<port>/stream?id=<token>`（点播、媒体头探测与直播大厅均自动受益，0 VPS 流量）。
- `PlayPage.tsx`：将原先的 `androidShell` 原生播放逻辑统一升级为 `mobileShell`（Android + iOS 共享）：
  - 展示「原生播放器」与「自动原生：开/关」按钮；
  - 订阅 `cinebox-ios-player-event` 事件流，将原生播放器的 `progress / ended / next / prev / closed / error` 无缝同步回 CineBox 追剧进度与自动下一集流程。

---

## 4. 构建模式与分发

- **双内核完整版（默认，`project.yml`）**：复用仓库 `ios/Vendor/KSPlayer`（2.3.4 GPL-3.0 + FFmpegKit 6.1.4），提供完整的 4K MKV / FLV / HDR / 杜比视界 / 多音轨 / 内嵌字幕解码能力 + AVPlayer 画中画。
- **轻量纯 AVPlayer 版（`project-avplayer.yml`）**：零外部依赖，通过 `#if canImport(KSPlayer)` 条件编译，适合快速本地调试或只需 MP4 / HLS 的场景。
- **GitHub Actions 自动构建（`.github/workflows/build-ios-shell.yml`）**：在 `macos-15` 上自动运行模拟器单元测试、编译真机 Release `.app` 并打包为标准无签名 `CineBox-iOS-v1.0.0-unsigned.ipa`，自动发布至 GitHub Release `latest`，支持 TrollStore / AltStore / SideStore / Sideloadly / 自签证书安装。
