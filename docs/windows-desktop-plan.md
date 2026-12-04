# CineBox Windows 桌面端技术方案（路线 A：Tauri 2 + libmpv 极致解码）

> 状态：方案已确认，待立项实施  
> 适用目标：Windows 10 / 11 (x64) 桌面客户端 `.exe`  
> 核心原则：**零浏览器插件、0 VPS 媒体流量、复用现有 Web 界面、极致 4K / HDR / 杜比视界 / 全音频硬软解优化**

---

## 1. 设计目标

1. **免插件直连（0 VPS 媒体流量）**
   - 彻底告别 Chrome / Edge 扩展安装与更新流程。
   - 网盘（夸克 / UC / 百度 / 115 等）与直播（B 站 / 虎牙 / 斗鱼）媒体流由用户本机直连上游 CDN，不经过 VPS 中转或转码。
2. **复用 100% 现有 Web 前端**
   - 选片、搜索、TMDB 详情、选集与线路、收藏、历史记录、追剧进度、弹幕与直播大厅均直接加载已部署的 CineBox Web 站点（服务端升级后客户端自动同步，无需维护两套前端 UI）。
3. **Windows 极致解码与渲染能力**
   - 内嵌原生 **`libmpv`**（配合 `vo=gpu-next` + `libplacebo` + D3D11/Vulkan 零拷贝硬解），全面超越浏览器 `<video>` 与 WASM 软解：
     - 全封装与全视频编码：MKV / MP4 / TS / FLV / HLS / DASH；H.264 / HEVC 10bit / AV1 / VP9 / VC-1。
     - 全音频解码与直通：TrueHD / Atmos / DTS-HD MA / AC-3 / E-AC-3 / FLAC / Opus / AAC（支持 WASAPI / HDMI 源码直通）。
     - 顶级 HDR 与杜比视界：支持 Dolby Vision Profile 5 / 7 / 8 正确色彩还原、HDR→SDR 高质量动态色调映射、HDR 显示器真 HDR 直通。
     - 原生 `libass` 复杂动漫特效字幕与可选 GPU 实时超分着色器（Anime4K / FSRCNNX）。

---

## 2. 整体架构（原生 libmpv 底层 + 透明 WebView2 顶层）

采用「**底层原生视频渲染 + 上层透明 WebView2 UI**」双层窗口架构，视频帧由 `libmpv` 直接绑定 Win32 窗口句柄（`wid`）通过 GPU 零拷贝输出，不经过浏览器纹理回读，最大限度保留 HDR / 杜比视界画质并降低 CPU/GPU 开销：

```text
+-----------------------------------------------------------------------+
|  Top Layer: Tauri 2 WebView2 (背景可动态透明)                           |
|  - 平时浏览首页/详情/设置：正常不透明渲染现有 React Web 应用             |
|  - 进入播放页：播放器容器区域透出透明背景，顶部保留自定义 OSD / 弹幕层   |
|  - 注入 window.__CINEBOX_DESKTOP__ JS Bridge                          |
+----------------------------------▲------------------------------------+
                                   │ Tauri IPC (invoke / events)
+----------------------------------▼------------------------------------+
|  Rust Core (Tauri Backend)                                            |
|  1. libmpv 引擎控制器：生命周期管理、命令下发、属性监听、真实流信息回传   |
|  2. 窗口/几何同步：同步 Web 播放器区域的坐标尺寸，支持网页全屏/系统全屏   |
|  3. 本机轻量直连桥 (127.0.0.1:<随机端口>, 按需)：                       |
|     - 供直播页多屏、图片防盗链等仍走 Web 渲染的场景自动改头 + 补 CORS     |
|  4. 多服务器地址管理 & DoH 解析（提升不同网络环境下的服务可达性）         |
+----------------------------------▲------------------------------------+
                                   │ C ABI (libmpv-2.dll)
+----------------------------------▼------------------------------------+
|  Bottom Layer: Native Win32 Child HWND (libmpv `wid` 零拷贝渲染)       |
|  - GPU 硬解 (d3d11va / nvdec) + gpu-next (libplacebo)                 |
|  - 原生 http-header-fields 直连网盘/直播 CDN（无需代理/插件）            |
|  - 256MB+ 大内存环形预读缓存 + 原生 libass 字幕 + WASAPI 音频输出        |
+-----------------------------------------------------------------------+
```

---

## 3. `libmpv` 极致解码与渲染配置基线

客户端内置一套经过调优的默认参数，并允许用户在桌面设置面板中按需切换（如开启超分着色器或功放源码直通）：

```ini
# --- 渲染管线与硬件解码 ---
vo=gpu-next
gpu-api=d3d11                     # Windows 最稳零拷贝路径（可选 vulkan）
hwdec=d3d11va                     # N/A/I 三家显卡通用零拷贝硬解；兼容回退 auto-safe
hwdec-codecs=all                  # 开启 HEVC/AV1/VP9/H.264 等全部硬件解码

# --- HDR / 杜比视界色彩管理 ---
tone-mapping=bt.2446a             # SDR 屏幕看 HDR/DV 自动高质量色调映射，不发灰
gamut-mapping-mode=perceptual
hdr-compute-peak=yes              # 动态峰值亮度计算
# target-colorspace-hint=yes      # 检测到系统开启 Windows HDR 时自动启用真 HDR 直通

# --- 画面缩放与清晰度优化 ---
profile=high-quality
scale=ewa_lanczossharp
cscale=ewa_lanczos
dscale=mitchell
dither-depth=auto
deband=no                         # 4K 源默认关闭省性能；动画/低码率源可在设置中一键开启

# --- 音频高保真与直通 ---
ao=wasapi
audio-channels=auto-safe
# audio-spdif=ac3,eac3,dts-hd,truehd   # 功放/回音壁直通开关（默认关，设置中开启）

# --- 网盘直链 & 高码率缓存优化 ---
cache=yes
cache-secs=60
demuxer-max-bytes=256MiB
demuxer-max-back-bytes=64MiB
demuxer-readahead-secs=60
stream-lavf-o=reconnect=1,reconnect_streamed=1,reconnect_delay_max=5
tls-verify=no                     # 兼容部分网盘/自签 CDN 证书

# --- 字幕与画面 ---
sub-auto=fuzzy
blend-subtitles=no                # 保持原生分辨率矢量渲染 ASS 字幕
keepaspect=yes
```

### 画面模式映射（与现有 Web 播放器完全一致）
- **适应（默认）**：`panscan=0`, `keepaspect=yes`
- **平铺（去黑边）**：`panscan=1.0`, `keepaspect=yes`
- **拉伸（铺满）**：`panscan=0`, `keepaspect=no`

### 请求头直连（彻底免插件）
播放前由 Rust 侧直接对当前实例设置：
- `user-agent`：对应网盘 / 直播 UA
- `referrer`：对应站点 Referer
- `http-header-fields`：附加 `Cookie`、`Origin` 等自定义头

---

## 4. Web 前端对接契约（最小改动接入）

客户端通过 Tauri 初始化脚本向页面注入 `window.__CINEBOX_DESKTOP__`，现有 React 前端只需做轻量检测即可无缝切换：

1. **自动免插件模式**
   - `web/src/lib/directPlayExtension.ts` 检测到 `window.__CINEBOX_DESKTOP__` 时，直接返回 `status: 'installed'`（或 `'desktop'`），自动隐藏「前往安装插件 / 更新插件」引导。
2. **播放组件无缝接管（`UnifiedPlayerView.tsx`）**
   - 保留现有全部 OSD 控制栏、快捷键（`Space` / `←→` / `↑↓` / `[ ]` / `W` / `F` / `M` / `P/N`）、Canvas 弹幕层、片头片尾跳过逻辑。
   - 检测到桌面壳后：
     - 将视频舞台背景设为 `bg-transparent`，并通过 `ResizeObserver` 上报播放器矩形区域 `(x, y, width, height, dpr)` 给 Rust 同步底层 `libmpv` 窗口位置。
     - 跳过 `<video>` / `@libmedia/avplayer` 创建，改调 `desktop.mpv.load({ url, headers, startSec, subs })`。
     - 订阅 `desktop.mpv` 推送事件：`time`、`duration`、`buffered`、`paused`、`mediaInfo`（分辨率、真实容器、视频编码、位深/HDR、音频编码/声道、帧率、实时码率）、`tracks`（内封多音轨与字幕）、`ended`、`error`。
     - **额外收益**：前端格式栏直接展示 `libmpv` 解析出的最精确媒体参数（例如 `3840×2160 · MKV · HEVC 10bit HDR10 / TrueHD 7.1 · 24fps`），甚至连 64KB 头探测都不再需要猜测。
3. **多屏直播兼容**
   - 直播大厅单房可走 `libmpv`；多屏同看（同时 2–4 路画面）可继续复用现有 Web 播放器并通过 Rust 本机 `127.0.0.1` 轻量直连桥改头与补 CORS，确保多路画面布局自由且依然 0 VPS 流量。

---

## 5. 目录规划与打包分发

建议在仓库根目录新增独立子项目 `desktop/`（与 `web/`、`android/` 并列）：

```text
desktop/
├── src-tauri/
│   ├── Cargo.toml                # tauri v2, libmpv2, hyper/axum (本机直连桥), hickory-dns (DoH)
│   ├── tauri.conf.json           # 窗口透明配置、NSIS/MSI 安装包配置、更新器配置
│   ├── resources/
│   │   └── libmpv-2.dll          # 预编译 x64 libmpv (含 FFmpeg + libplacebo + libass + vulkan/d3d11)
│   └── src/
│       ├── main.rs               # 启动入口与窗口初始化
│       ├── mpv_engine.rs         # libmpv 实例封装、参数调优、事件回传
│       ├── window_overlay.rs     # Win32 子窗口句柄绑定与 Web 坐标同步
│       ├── local_bridge.rs       # 127.0.0.1 轻量直连代理（直播多屏/防盗链资源按需使用）
│       └── server_config.rs      # 远程服务器地址配置（支持多入口切换）
└── README.md
```

- **产物形态**：Windows NSIS 安装包 / 绿色便携版 `.exe`（含 `libmpv-2.dll`，预计总大小 **35–45 MB**）。
- **连接模式**：首次启动填写或预置 CineBox Web 服务端地址，支持保存多个备用地址并自动选择可用线路。

---

## 6. 分阶段实施路线

- **Phase 1：最小可运行壳 + 透明叠层验证**
  - 初始化 Tauri 2 Windows 工程，加载远端 CineBox Web 地址。
  - 打通 Win32 底层原生窗口 + 顶层透明 WebView2 叠层与窗口缩放/DPI 同步。
  - 注入 `window.__CINEBOX_DESKTOP__`，隐藏扩展提示。
- **Phase 2：`libmpv` 完整播放接管**
  - 接入 `libmpv-2.dll`、`vo=gpu-next` + `hwdec=d3d11va` + `http-header-fields` 免插件直连。
  - 对接 `UnifiedPlayerView.tsx` 的播放控制、进度拖动、倍速、音量、多音轨/字幕、适应/平铺/拉伸、网页全屏/系统全屏、真实流信息回传与 Canvas 弹幕叠加。
- **Phase 3：画质进阶与直播多屏补齐**
  - 桌面设置面板增加：HDR 直通开关、功放音频源码直通（WASAPI/HDMI）、Anime4K 实时超分着色器预设、硬件解码模式切换。
  - 补齐本机 `127.0.0.1` 轻量直连桥供多屏直播免插件播放。
  - 打通 GitHub Actions 自动构建 Windows 安装包与便携版。
