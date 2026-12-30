# CineBox 客户端缓存与离线下载路线图

**截至 2026-12-30，第一至第三阶段已全部完成并上线至 Tencent VPS（`https://tv.flyo.fun`），第四阶段（影视剧集离线下载）暂缓，后续按需推进。**

## 总览

| 阶段 | 状态 | 范围 |
| --- | --- | --- |
| 1 · 客户端缓存层与阅读下载队列 | 已完成 · 已上线 | 统一 IndexedDB + L1 内存缓存（SWR / LRU / 账号隔离）、阅读自动缓存 LRU、后台下载队列与暂停/续传、本地缓存管理页 |
| 2 · 音乐边听边存与跨端原生离线引擎 | 已完成 · 已上线 | 音乐离线下载（音频 + 歌词 + 封面）、边听边存 LRU、iOS / Android / Desktop 统一 `NativeOfflineApi`（0 VPS 媒体流量直连落盘）、Android ExoPlayer `SimpleCache` |
| 3 · 全端断网冷启动兜底 | 已完成 · 已上线 | Web `/offline` 离线中心与扩展 Service Worker、iOS 原生 `OfflineLibraryView`、Android 原生 `OfflineLibraryActivity` + 缓存 WebView 兜底、Desktop 启动页内置离线媒体库 |
| 4 · 影视剧集大文件离线下载 | 暂缓 · 后续规划 | 原生断点续传、网盘过期直链刷新回调、HLS `.m3u8`/`.ts`/密钥本地化重写、字幕与弹幕打包落盘、后台下载保活 |

> **核心约束**：所有音视频离线下载与边听边存均遵循 **0 VPS 媒体流量** 原则（由客户端或原生壳直连源站/网盘落盘，不经 VPS 代理媒体流）。

---

## 第一阶段 · 客户端缓存层与阅读下载队列（已完成）

### 已落地能力
- **统一客户端持久化缓存（`web/src/lib/clientCache.ts`）**：
  - IndexedDB（`cinebox-client-cache`）+ L1 内存镜像 + 账号隔离（`owner`）+ 按命名空间独立条数/字节 LRU 淘汰 + TTL 与断网过期兜底（`allowExpired`）。
  - 覆盖歌单/搜索/专辑/歌手/首页、影视/TMDB 详情元数据、阅读书库与目录（`reading-meta`）、以及阅读自动缓存（`reading-auto`：小说章节正文 LRU + 漫画单页图片 Blob LRU）。
- **阅读后台下载队列与体验优化**：
  - `web/src/lib/readingDownloadQueue.ts` + `web/src/components/ReadingDownloadDock.tsx`：跨页面后台下载队列、暂停/续传/失败重试/取消、单章原子提交、离线书库实时刷新。
  - 修复 iOS `WKWebView` 无 Service Worker 导致 `enableOffline()` 报错阻断的问题；`downloadRange()` 改为后台非阻塞注册 SW，立即启动章节与图片缓存。
  - 漫画页图片并发拉取（并发度 3）并实时上报章内图片级小数进度与已下载字节数；详情页提供快捷范围选择（后 20/50 章、剩余全部、全本）、高亮实时进度卡片与已缓存章节跳过摘要。
- **本地缓存管理界面（`web/src/components/ClientCacheSection.tsx`）**：
  - 接入 `SettingsPage` 与 `AccountPage`，展示存储配额占用、自动缓存开关与上限配置，支持按分类（元信息/阅读自动缓存/离线书库/音乐缓存）一键清理。

### 验证记录
- `web/tests/clientCache.test.ts`、`web/tests/readingDownloadQueue.test.ts`、`web/tests/readingOpening.test.ts`、`web/tests/readerPreload.test.ts`、`web/tests/readingCache.test.ts` 全部通过。

---

## 第二阶段 · 音乐边听边存与跨端原生离线引擎（已完成）

### 已落地能力
- **统一原生离线文件系统桥接（`NativeOfflineApi`）**：
  - Web 桥接定义于 `web/src/lib/nativeShellBridge.ts`，支持 `list`、`get`、`download`（直连 + 请求头 + 进度事件）、`cancel`、`remove`、`clear`、`stats`。
  - **iOS**：`web/shells/ios/CineBoxShell/Core/OfflineMediaStore.swift` + `LocalStreamProxy.swift`（`/local/<id>` 支持 Range 206 与 CORS）+ `NativeMusicAudioEngine.swift`（避免对 `127.0.0.1` 本地回环二次代理）。
  - **Android**：`web/shells/android/app/src/main/java/com/cinebox/shell/OfflineMediaManager.kt` + `LocalStreamProxy.kt`（`/local/<id>` Range 206 + CORS）+ `NativeMusicService.kt`（Media3 ExoPlayer `SimpleCache` 512MB LRU + `customCacheKey` 稳定缓存键）。
  - **Desktop（Tauri / Rust）**：`web/shells/desktop/src-tauri/src/offline_store.rs` + `local_bridge.rs`（流式 `/local/<id>` Range 206 + CORS）+ `bridge_init.js` 与 `permissions/desktop-bridge.toml`。
- **音乐离线下载与边听边存（`web/src/lib/musicOffline.ts` / `web/src/lib/musicDownloadQueue.ts`）**：
  - 原生壳走 `NativeOfflineApi` 落盘，纯 Web 降级到 IndexedDB Blob；同时缓存音频、逐字/LRC 歌词与封面。
  - `musicPlayerContext.tsx` 播放前本地优先命中（`blob:` 或 `http://127.0.0.1:<port>/local/...`），兼容 Web DSP 音效热切换（`web_dsp_local_offline`），在线播放自动触发后台「边听边存」LRU。
  - 新增音乐「离线」视图（`web/src/components/music/MusicOfflineView.tsx`）、单曲离线按钮、歌单批量「离线全部」及全屏播放页本地标识。

### 验证记录
- Web：`web/tests/musicOffline.test.ts`、`web/tests/musicAudio.test.ts` 通过。
- iOS：`xcodebuild test`（含 `testOfflineMediaStoreDownloadRangeServeAndCleanup`）13/13 通过。
- Android：`./gradlew testDebugUnitTest --no-daemon` 通过。
- Desktop：`cargo test`（含 `acl_tests`）通过。

---

## 第三阶段 · 全端断网冷启动兜底（已完成）

### 已落地能力
- **Web 离线中心与扩展 Service Worker**：
  - 新增 `/offline` 页面（`web/src/pages/OfflineHubPage.tsx`），统一提供离线音乐播放、离线阅读书库入口与离线影视列表占位。
  - `web/vite.config.ts` 与 `web/src/reading-worker.js` 扩展预缓存至 `/`, `/offline`, `/music`, `/reading*` 及其核心 JS/CSS chunk；服务不可达界面（`web/src/App.tsx`）提供「进入离线模式」直达 `/offline` 并保留 `MusicPlayerProvider`。
- **三端原生离线冷启动兜底**：
  - **iOS**：新增 `web/shells/ios/CineBoxShell/UI/OfflineLibraryView.swift`，断网/服务端不可达页提供「进入离线模式」原生离线播放器与 `.returnCacheDataElseLoad` 缓存 Web 回退。
  - **Android**：新增 `web/shells/android/app/src/main/java/com/cinebox/shell/OfflineLibraryActivity.kt`，错误页提供原生离线媒体库与 `LOAD_CACHE_ELSE_NETWORK` 缓存网页入口。
  - **Desktop**：`web/shells/desktop/ui/index.html`、`app.js`、`styles.css` 在启动页内建离线媒体库，无需连接服务器即可用 `<audio>` 播放离线音乐或调起 `mpv_load` 播放本地离线视频。

### 验证记录
- Web：`web/tests/offlineHub.test.ts` 与全套缓存/阅读/音乐测试 32/32 通过，`npm run typecheck`、`npm run build` 通过。
- iOS / Android / Desktop 原生编译与单元测试全部通过。

---

## 第四阶段 · 影视剧集大文件离线下载（暂缓 · 后续规划）

第三阶段已将各端 `OfflineMediaStore` / `LocalStreamProxy`（Range 206）与 `/offline` 离线影视展示位准备就绪。后续重启第四阶段时，按以下模块分步实现：

1. **下载管理器与断点续传（仅原生壳启用，Web 仅提示）**：
   - 基于已实现的 `NativeOfflineApi` 扩展 `Range: bytes=<offset>-` 断点续传与 `.part` 临时文件校验。
   - **百度网盘特化**：单次 Range 分片限制在合理窗口（如 8–16 MB 循环分块拼接），避免服务端限速断流。
   - **过期直链自动续期**：下载遇 401/403/410 时由原生壳回调 Web 刷新播放解析链接（复用现有一键换源/网盘解析能力），无缝从当前字节偏移续传。
2. **HLS（`.m3u8`）剧集离线本地化**：
   - 解析主/子 `.m3u8`，按序下载 `.ts`/`.m4s` 分片及 `EXT-X-KEY` 密钥文件落盘到剧集目录。
   - 生成本地重写版 `index.m3u8`（指向 `http://127.0.0.1:<port>/local/<id>/<segment>`），直接交给原生播放器 / mpv 离线播放。
3. **附属资源打包**：
   - 同步缓存海报封面、外挂/内嵌字幕（`.vtt`/`.srt`/`.ass`）及弹幕 JSON，断网播放时完整保留字幕与弹幕体验。
4. **后台保活与体验细节**：
   - **iOS**：单文件 MP4/MKV 走 `URLSessionConfiguration.background` 后台会话；HLS 分片下载采用前台保活 + 切回自动断点续传，并明确提示存储空间。
   - **Android**：下载期间启动 `ForegroundService` 展示系统通知栏进度条与暂停/取消操作。
   - **剧集入口与管理**：在 `TMDBDetailPage` / `PlayPage` 选集面板新增「缓存本集 / 批量缓存剧集」，在 `/offline` 及三端原生离线库直接拉起本地播放并记录离线观看进度（联网后回传同步）。
