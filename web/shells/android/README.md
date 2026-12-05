# CineBox Android Shell (Phone / Tablet / Android TV)

原生 Android 壳工程，使用 Kotlin + Gradle + WebView + AndroidX Media3 (ExoPlayer) 构建，面向 Android 手机、平板与 Android TV（Leanback）。

## 核心特性

- **零插件 / 零 VPS 媒体流量**：内置 `127.0.0.1:<随机端口>` 本地流媒体代理（`LocalStreamProxy`），支持 `GET/HEAD/OPTIONS`、`Range` / `206 Partial Content` 边下边播（零全文件缓冲）、自动注入自定义 `Referer / User-Agent / Cookie` 与完整 CORS 头。
- **移动网络优化（中国移动 / Cloudflare Tunnel 友好）**：
  - 多服务器线路管理（Cloudflare 域名、IPv6 DDNS、Tailscale / 局域网地址），启动时并发探活 `/api/health`，自动连接最快可用节点。
  - 内置 **DoH**（阿里公共 DNS `223.5.5.5` / 腾讯 DNSPod `119.29.29.29`）、**IPv4 优先**与 **Cloudflare 优选 IP** 映射。
  - 支持一键四阶段网络诊断（DNS / TCP / TLS / HTTP 延迟与解析 IP 详情）。
- **原生 Media3 (ExoPlayer) 4K 高性能播放**：
  - 4K HEVC / AV1 / HDR 硬件解码（`SurfaceView` 硬件合成）。
  - 支持自定义请求头、外挂字幕、音轨/字幕切换、画面比例（适应 FIT / 平铺 ZOOM / 拉伸 FILL）、倍速调节。
  - 平板/手机手势（左滑亮度、右滑音量、横滑快进、双击暂停）与 Android TV 遥控器按键（左/右快进、中键暂停、上/下控制栏与音量、菜单键音轨字幕）。

## JS Bridge 契约 (`window.__CINEBOX_ANDROID__`)

| 属性 / 方法 | 说明 |
| --- | --- |
| `version` | `'1.0.0'` |
| `platform` | `'android'` |
| `isTv` | `boolean`（是否为 Android TV 设备） |
| `getLocalProxyBaseUrl()` | 返回 `'http://127.0.0.1:<port>'` |
| `registerStreamRule(payloadJson)` | 传入 JSON `{ url, headers? }`，返回 `'http://127.0.0.1:<port>/stream?id=<token>'` |
| `playNative(payloadJson)` | 传入 JSON `{ url, headers, title, positionSec, durationSec, subs, hasNext, hasPrev }`，拉起原生 Media3 播放器 |
| `openServerSettings()` | 打开原生服务器与网络设置页 |

原生播放器通过 `window.dispatchEvent(new CustomEvent('cinebox-android-player-event', { detail }))` 向前端回传事件：
`{ type: 'progress'|'ended'|'next'|'prev'|'closed'|'error', currentTime, duration, message }`。

## 本地构建与安装

### 环境要求
- JDK 17
- Android SDK (`compileSdk 35`, `minSdk 24`, `targetSdk 35`)

### 构建 Debug APK

```bash
cd web/shells/android
export ANDROID_HOME=/path/to/Android/sdk   # macOS 通常为 ~/Library/Android/sdk
./gradlew assembleDebug
```

生成的 APK 位于：
`web/shells/android/app/build/outputs/apk/debug/app-debug.apk`

### 构建 Release APK

```bash
cd web/shells/android
./gradlew assembleRelease
```

生成的 APK 位于：
`web/shells/android/app/build/outputs/apk/release/app-release-unsigned.apk`（若未配置签名）

### 使用 ADB 安装到手机 / 平板 / Android TV

```bash
# USB 连接或无线调试（Android TV 可使用 adb connect <TV_IP>:5555）
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

## 快捷操作

- **打开服务器设置**：在网页中通过 CineBox 设置入口触发，或在 Android TV 上按遥控器 **菜单键 (`MENU`)**，或点击右上角「线路」浮窗按钮。
- **Android TV 播放控制**：左/右快进退 10 秒，确认键播放/暂停，上/下唤出控制栏，菜单键打开音轨与字幕选择。
