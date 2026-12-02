# TVBox Web 演进路线与 TODO

> 更新: 2026-12-02
> 当前基准版本: `v0.5.0`（`web/package.json`）
> 说明: 按「先修 Bug 与公网安全 → 再打通高频观影体验 → 再做转码/字幕/生态大功能」排序，每完成一项自测通过后再勾选，每完成一个版本递增 `web/package.json` 版本号。

状态: ✅ 已完成 · 🟡 进行中 · ❌ 未开始

## 版本总览

| 版本 | 主题 | 状态 | 核心目标 |
|------|------|------|---------|
| `v0.1.0` | 初始自托管版 | ✅ | CatNode / JSON 源、豆瓣热门、TMDB 搜索与详情刮削、Artplayer 播放、基础 FFmpeg 转封装、Docker 部署 |
| `v0.2.0` | 安全加固、Bug 修复与性能瘦身 | ✅ | 修复公网鉴权/SSRF、转码丢进度、HLS 识别、CatNode 自动恢复、前端拆包瘦身 |
| `v0.3.0` | 弹幕、站点管理、解析与备份 | ✅ | 弹幕系统、站点启用/禁用/测速/排序、`parse=1` 解析接口、AI 测试连接、数据备份导入导出 |
| `v0.4.0` | 观影主链路与交互体验升级 | ✅ | 首页「继续观看」与 TMDB 发现、浏览位置保持、收藏/历史绑定 TMDB、播放页切源/跳过片头片尾/快捷键 |
| `v0.4.1` | 观影状态管理（想看 / 正在追 / 已看） | ✅ | 收藏升级为三态观影清单、播放联动自动流转状态、片单分栏与追剧进度、找片隐藏已看 |
| `v0.5.0` | 多协议源站兼容（全量链接支持） | ✅ | 加密/隐写配置解码、多源聚合去重、XBPQ/Python/XML/type=4/DRPY(JS) 原生引擎及 Android JAR 桥接 |
| `v0.6.0` | 转码进阶、多音轨与字幕生态 | ❌ | 音轨切换、MKV 内封字幕提取、转码自由 Seek 与外网清晰度档位、本地/在线字幕搜索 |
| `v0.7.0` | 直播（IPTV + EPG）与 PWA | ❌ | M3U/TXT/JSON 直播页、EPG 节目单、PWA 桌面/移动端安装与全屏体验 |

---

## v0.2.0 — 安全加固、核心 Bug 修复与性能瘦身 ✅

> 优先级最高：确保公网部署安全可靠，修掉播放/转码/子进程里的已知缺陷，同时压缩首屏体积。

### 1. 公网鉴权与代理安全
- [x] **修复 HTTPS Cookie `Secure` 标志**：`server/routes/api.ts` 调用 `setAuthCookie(reply, req)` / `clearAuthCookie(reply, req)` 透传 `req`，确保反代 HTTPS 下 Cookie 带 `Secure`。
  - 验收: 携带 `X-Forwarded-Proto: https` 登录，响应 `Set-Cookie` 包含 `Secure; HttpOnly; SameSite=Lax`。
- [x] **登录防爆破限流 & 常量时间校验**：`/api/auth/login` 按 IP 限制连续失败次数（如 10 分钟内错 10 次锁定退避）；`auth.ts` 校验 Token 改用 `crypto.timingSafeEqual`。
  - 验收: 连续输错密码超过阈值返回 `429 Too Many Requests`。
- [x] **代理 SSRF 防护与权限收口**：
  - `/api/proxy/image` 及 `/api/proxy/stream/:sessionId?u=...` 屏蔽私网/回环/链路本地 IP（`127.0.0.0/8`、`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`169.254.0.0/16`、`::1`、`fc00::/7`），图片代理限制响应体大小上限（如 15MB）。
  - `api.ts` 的鉴权白名单从整个 `/api/transcode/` 收窄为仅放行 `GET /api/transcode/:jobId/:filename`（`DELETE` 需登录鉴权）。
  - 验收: 请求 `/api/proxy/image?url=http://127.0.0.1:7979/api/health` 被拦截返回 `403`；未登录无法调用 `DELETE /api/transcode/:jobId`。

### 2. 播放与转码核心 Bug 修复
- [x] **修复转封装/转码模式覆盖丢失播放进度**：记录 FFmpeg `-ss` 起始偏移 `transcodeOffset` 及原始总时长，播放上报进度时自动累加偏移量，不再把断点覆盖为 `00:05`。
  - 验收: 看至 20 分钟后切换「无损转封装」，等待 10 秒刷新历史页，进度仍为 20 分钟以后而非 10 秒。
- [x] **页面关闭兜底保存进度 & 停止 FFmpeg**：`PlayPage` 监听 `pagehide` 使用 `navigator.sendBeacon` 上报最终进度并通知停止当前转码任务（后端提供轻量 POST 停止接口供 `sendBeacon` 调用）。
  - 验收: 开启转封装后直接关闭浏览器标签页，服务端日志确认 FFmpeg 进程立即释放、历史进度已落盘。
- [x] **自动识别无 `.m3u8` 后缀的 HLS 代理流**：`/api/spider/play` 或代理层根据上游 `Content-Type` / 内容头判定是否为 HLS，返回 `streamType` 给前端，避免 Chrome/Firefox 误走原生 `<video>` 报黑屏错误。
  - 验收: 无 `.m3u8` 后缀的 HLS 地址走代理可一步起播，不触发先报错再回退。
- [x] **稳定 `PlayPage` 解析依赖与完播进度展示**：
  - `PlayPage` 解析 `useEffect` 按 `currentSource?.flag` 与 `currentEpisode?.url` 作为依赖，防止查询刷新导致播放器断流重连。
  - 单集播完时历史记录进度保留为 `duration`（进度条显示 100% 且文案为「已看完」），避免进度条归零割裂。
- [x] **修复 `jassub` 中文 ASS 字幕缺字问题**：为 `jassub` 配置 `useLocalFonts: true`（v2.5 为 `queryFonts: 'localandremote'`）及中文字体回退策略（支持 `/api/fonts/cjk`），确保无内嵌字体的中文 ASS 特效字幕正常显示而非方块。

### 3. 后端稳定性与一致性
- [x] **CatNode 子进程异常退出自动恢复**：`catnode.ts` 检测到子进程意外退出后自动按退避策略重启并重新加载上次配置的 CatNode 包，避免所有站点长期报「未运行」。
  - 验收: 手动 `kill -9` CatNode 子进程后，再次请求任意站点自动拉起并正常返回数据。
- [x] **缓存清理与匹配规则统一**：
  - `DELETE /api/tmdb/cache` 同步调用 `aiMatcherService.clearCache()`。
  - 抽取公共 `tmdbMatcher` 模块（或同步对齐 `server/services/tmdb.ts` 与 `src/lib/tmdbMatcher.ts`），消除两端规则漂移。
- [x] **状态写盘并发安全**：`store.ts` 持久化改用防抖 + 唯一临时文件名（`state.json.<pid>.<rand>.tmp`）后原子重命名，并在进程退出前同步 flush。

### 4. 构建与首屏性能瘦身
- [x] **路由级代码分割（`React.lazy`）**：`App.tsx` 对 `PlayPage`、`TMDBDetailPage`、`SettingsPage` 等重页面做懒加载，将 Artplayer / `hls.js` / `mpegts.js` 从主入口拆出。
  - 验收: `npm run build` 后主入口 `index-*.js` 体积显著下降（从 1.4MB 降至 335KB / gzip 105KB），首页打开不加载播放器引擎脚本。
- [x] **清理依赖**：移除未使用的 `@fastify/http-proxy`，并将 `jassub` 从 `"*"` 锁定为明确 semver 版本（`^2.5.38`）。

---

## v0.3.0 — 弹幕、站点管理、解析接口与配置备份 ✅

> 补齐播放氛围、多源治理与运维工具。

### 1. 弹幕系统
- [x] **接入源站弹幕与渲染层**：前端集成 `artplayer-plugin-danmuku`，自动加载后端已返回的 `danmaku` 弹幕地址（兼容 B 站 XML 与 JSON 格式）。
- [x] **弹幕设置与搜索**：提供弹幕开关、透明度、字号、速度、显示区域设置并持久化；可选支持按片名/分集从自定义弹幕 API（兼容弹弹play / `danmu_api`）搜索或手动加载 XML 弹幕。

### 2. 站点管理与健康度治理
- [x] **站点列表管理页/面板**：在设置页展示已加载的全部站点，支持搜索过滤、单独启用/禁用站点（跳过失效或极慢站点）、置顶首选站点（如常用网盘站）。
- [x] **批量站点测速体检**：支持一键流式检测各站点连通性与响应耗时，标记超时/报错站点方便一键禁用。

### 3. 解析接口支持（`parse === 1`）
- [x] **支持 TVBox 配置里的 `parses` 字段**：`config.ts` 解析保存 `parses` 列表；当 `spider.play` 返回 `parse === 1` 时，后端并发调用 JSON 解析接口获取真实直链，播放页支持手动切换解析接口。

### 4. 设置与数据运维
- [x] **AI 匹配连通性测试与缓存管理**：设置页增加「测试 AI 连接」按钮和单独的「清空 AI 匹配缓存」按钮。
- [x] **数据备份与恢复**：支持一键导出 `state.json`（配置历史、观看历史、收藏、TMDB/分集覆盖、站点偏好、弹幕偏好等）为 JSON 文件，并支持合并或覆盖导入恢复。

---

## v0.4.0 — 观影主链路打通与首页/播放页体验升级 ✅

> 解决日常追剧最高频的断点与割裂感，让「发现 → 选源 → 播放 → 续播」形成丝滑闭环。

### 1. 首页升级
- [x] **首页「继续观看」横栏**：从 `/api/history` 读取最近未看完的影片置顶展示（带进度条与「续播第 X 集」按钮），支持一键直达续播或移除。
- [x] **保留首页浏览状态**：将当前分类 `tid`、筛选条件 `extend`、分页 `page`、豆瓣频道 `doubanCat` 同步到 URL query 参数，点进详情页再返回时停留在原位置。
- [x] **新增「TMDB 热门发现」视图**：首页除「豆瓣热门」和各站点外，增加 TMDB 趋势 / 热门电影 / 热门剧集 / 高分电影 / 高分剧集榜单，点击卡片直接进入 `/tmdb/:mediaType/:id` 自动搜源。
  - 验收: 不依赖豆瓣即可在首页浏览热门影视并一键进 TMDB 详情页找源播放。

### 2. TMDB 链路全站打通
- [x] **历史与收藏关联 TMDB 元数据**：`WatchHistoryItem` 与 `FavoriteItem` 增加可选 `tmdbType`、`tmdbId`、`tmdbSeason` 字段；在收藏页/历史页点击带 TMDB 信息的记录时，可直接进入 TMDB 详情页跨站换源，不再怕原站点失效。
- [x] **播放页深度接入 TMDB 上下文**：
  - 从 `TMDBDetailPage` 跳转 `PlayPage` 时透传 TMDB 来源信息，左上角返回按钮准确回到 TMDB 详情页而非单站点详情页。
  - 播放页右侧选集面板显示 TMDB 匹配好的分集标题与剧照提示。
  - 播放页支持一键切换 TMDB 查出来的**其他站点片源**（不仅限于当前站点内换线路）。

### 3. 播放器交互增强
- [x] **跳过片头 / 片尾**：支持按剧集保存片头秒数与片尾秒数（持久化到服务端），起播自动跳过片头，进入片尾或自然播完时弹出 5 秒倒计时自动连播下一集（可取消）。
- [x] **桌面键盘快捷键增强**：补充 `N` 下一集、`P` 上一集、`F` 全屏、`M` 静音、`[` / `]` 调节倍速（长按右方向键 `2x` 倍速快进已在 v0.2.0 实现）。

---

## v0.4.1 — 观影状态管理（想看 / 正在追 / 已看） ✅

> 将单一「收藏」升级为完整的个人观影状态追踪，打通「发现找片 → 加入想看 → 正在追更 → 标记已看」闭环。

### 1. 数据模型与后端接口
- [x] **扩展收藏/观影清单数据结构**：`FavoriteItem`（或升级为观影清单模型）新增 `status: 'want' | 'watching' | 'watched'`（想看 / 正在追 / 已看）、`updatedAt` 字段，支持可选个人评分或短评；兼容旧版无 `status` 收藏数据（平滑默认归入「想看」或按观看历史自动推断）。
- [x] **状态管理 API 与备份兼容**：提供新增/切换状态、按状态筛选、删除接口，并同步纳入 `state.json` 数据导出/导入恢复。

### 2. 全站快捷标记与播放联动流转
- [x] **详情页与卡片三态标记**：在 `TMDBDetailPage`、`DetailPage` 将原「收藏」按钮升级为三态切换（想看 / 正在追 / 已看，支持切换与移除），并在影片卡片角标直观展示当前观影状态。
- [x] **播放联动自动流转**：起播已标记为「想看」的影片时自动转为「正在追」；电影自然播完或剧集最后一集播完时自动标记（或提示标记）为「已看」（支持在设置页开关）。

### 3. 「我的片单」管理与找片联动
- [x] **升级 `FavoritesPage` 为分栏片单页**：提供「全部 / 正在追 / 想看 / 已看」Tab 及数量统计，支持按更新时间/评分排序及按电影/剧集类型过滤。
- [x] **追剧进度与找片过滤**：
  - 「正在追」列表关联观看历史展示当前集数进度与一键续播入口；剧集有新集更新时给出更新提示。
  - 首页多维筛选找片与随机抽签支持「隐藏已看」选项，避免重复推荐看过的影片。

---

## v0.5.0 — 多协议源站兼容（支持更多 TVBox / 短剧 / 加密配置链接） ✅

> 目标：尽可能打通 [源站.txt](./源站.txt) 中的各类接口，按「配置拉取解码 → 原生可执行规则引擎 → 安卓 DEX `.jar` 桥接」分阶段推进。

### 1. 配置拉取、鉴权与解码层（`config.ts` / `tvboxDecode.ts`）
- [x] **URL 内嵌 BasicAuth 与 `okhttp` UA 回退**：
  - 自动剥离 `http://user:pass@host/...` 凭据并转为 `Authorization: Basic` 请求头（兼容猫爪自建域名等带账密源）。
  - 拉取配置返回 HTML 导航页或失败时，自动切换 `User-Agent: okhttp/3.15` 重试（兼容王二小、饭太硬、肥猫等 UA 校验源）。
- [x] **TVBox 加密 / 隐写配置自动解包**：
  - 支持 `**Base64` 图片/文本隐写格式解码（如饭太硬）。
  - 支持 TVBox `AES-128-CBC` 十六进制加密（`2423...2324`）自动解密（如肥猫）与 `;pk;` AES-ECB 解密。
  - 支持相对路径 `ext` / `spider` 按配置源基址补全，以及多仓格式（`{ urls: [...] }`）自动解析。
- [x] **多源统一聚合池与跨源去重落盘**：支持批量粘贴多条订阅链接、统一转化为自有格式并按底层目标指纹去重，持久化至 `data/unified-sources.json` 且支持一键导出统一 JSON、单源开关与全量刷新。

### 2. 原生扩展爬虫引擎（`spider.ts`）
- [x] **补齐 `type=0`（XML 采集）与 `type=4`（远程 HTTP 爬虫）**：直接接入苹果 CMS XML 接口（`cmsXml.ts`）及远程 HTTP Spider API。
- [x] **原生 `csp_XBPQ` 规则引擎（TypeScript，`xbpq.ts`）**：按 `ext` 中的 JSON 规则实现 `home` / `category` / `detail` / `search` / `play`（含远程相对路径规则自动预拉取与内联缓存）。
- [x] **Python 爬虫（`*.py` / Pyramid）运行器（`pythonSpider.ts` + `py-spider-runner.py`）**：通过服务端 Python3 子进程加载 TVBox `Spider` 基类脚本（缺第三方 pip 包时给出明确安装提示）。
- [x] **`drpy` / JS 规则源支持（`type=3` JS，`jsSpider.ts` + `js-spider-worker.mjs` + `js-spider-loader.mjs`）**：通过独立 `worker_threads` 沙箱与自定义 ESM Loader（兼容 `assets://`、远程 HTTPS/相对路径模块、UMD 全局挂载、`SharedArrayBuffer` 同步 `req` 与 `cheerio` `pdfh/pdfa/pd` 解析）原生运行 `drpy2.min.js` 及独立 JS 爬虫（已实测独播库、爱奇艺/优酷/芒果TV、兔小贝等源）。

### 3. 安卓 DEX `.jar` 爬虫兼容（饭太硬 / 肥猫 / 王二小 `csp_*Guard`）
> 说明：饭太硬、肥猫、王二小的 `csp_*` 站点为编译后的 Android DEX `.jar`（含 Dalvik 字节码、Android API 依赖及 `.so` 保护壳），通过本仓库 `android/` 提供的原生 Android ART 运行时桥接承载。
- [x] **Android Spider Bridge（无头 ARM64 模拟器按需托管 + 外部局域网设备）**：
  - 在 `android/` 侧新增 `SpiderBridgeProcess`（`/bridge/health`、`/bridge/spider`）与无界面前台 `SpiderBridgeService`，构建 `TVBox_debug-java64.apk`。
  - 在 `web/` 侧实现 `jarBridge.ts` 生命周期管理（本机无头 `tvbox_bridge` AVD 按需拉起、自动装包与 `adb forward`、空闲自动关机释放内存，亦支持改接局域网安卓设备），并在设置页新增实时状态监控与启停面板。
- [x] **JVM / DEX Sidecar 可行性结论**：已确认饭太硬/王二小依赖 Android ARM Native `.so` 保护壳，必须运行在真实 Android ART 环境下，统一收口到上述 Spider Bridge 方案。

### 4. 前端站点协议标识与容错体验
- [x] **站点协议标签与不支持项分级展示**：在站点列表与设置页清晰标识每个站点的运行时类型（`CatNode` / `JSON` / `XML` / `XBPQ` / `Python` / `JS/DRPY` / `远程HTTP` / `安卓JAR`）与来源订阅，单独分栏展示仅安卓/不可用站点，首页与聚合搜索自动跳过不可执行站点。

---

## v0.6.0 — FFmpeg 转码进阶、多音轨与字幕生态 ❌

> 充分发挥自托管服务端 FFmpeg 能力，重点优化网盘 4K 原盘 / MKV 多音轨外语片与外网播放体验。

### 1. 音轨与内封字幕
- [ ] **多音轨选择 UI**：`PlayPage` 读取 `probeInfo.audioTracks`，当存在多条音轨（如国语/粤语/英语）时展示音轨切换下拉菜单，切换后透传 `audioTrack` 重新转封装。
- [ ] **MKV 内封字幕自动提取**：读取 `probeInfo.subtitleTracks`，后端提供按需抽轨接口（`ffmpeg` 提取文本字幕转为 WebVTT/ASS 缓存），前端自动加入字幕选择列表。

### 2. 转码自由 Seek 与外网清晰度档位
- [ ] **外网清晰度 / 码率档位**：在转码模式下提供「原画无损 (Remux) / 1080p (6Mbps) / 720p (3Mbps) / 480p (1.5Mbps)」选项，外网弱网环境可流畅观看 4K 原盘；界面明确提示当前是 `VideoToolbox 硬转` 还是 `CPU 软转`。
- [ ] **转码模式支持自由拖动进度条（Seek）**：进度条使用 `ffprobe` 探测的完整总时长，用户拖动到尚未转码的时间点时，自动按目标时间戳重启 FFmpeg 切片并无缝衔接。

### 3. 本地字幕与在线字幕搜索
- [ ] **本地字幕上传与样式调节**：支持在播放页选择或拖拽 `.srt` / `.ass` / `.vtt` 文件加载，支持调节字幕字号、颜色、位置与时间轴偏移（保存偏好）。
- [ ] **在线字幕搜索（对标 iOS `SubtitleSearch`）**：后端新增字幕搜索与下载代理接口，接入迅雷字幕、射手网(伪)、OpenSubtitles，播放页一键按片名/集名搜索并挂载字幕，按集记住已选字幕。

---

## v0.7.0 — 直播频道（IPTV + EPG）与 PWA 体验 ❌

> 拓展直播电视场景，并让 Web 端在手机/平板/桌面拥有接近原生 App 的使用体验。

### 1. 直播频道（IPTV）
- [ ] **解析直播源**：`config.ts` 解析配置中的 `lives` 字段，同时支持在设置页手动填写自定义 M3U / TXT / TVBox JSON 直播源地址。
- [ ] **直播播放页（`/live`）**：左侧分组 + 频道列表，右侧直播播放器（复用 `hls.js` / `mpegts.js` + 服务端请求头代理），支持多源切换、播放超时自动换源、收藏常用频道、桌面键盘上下切台。

### 2. EPG 电子节目单
- [ ] **EPG 加载与展示**：后端拉取并按天缓存 EPG 节目单，支持频道名模糊匹配，在频道列表与播放器标题栏展示当前正在播出的节目及下一档预告。

### 3. PWA 支持
- [ ] **Web App Manifest & 图标**：补充 `manifest.webmanifest`、桌面/Apple Touch 图标、`theme-color` 及 Safari `apple-mobile-web-app-capable` 元信息。
- [ ] **离线外壳与安装体验**：配置轻量 Service Worker 缓存前端静态资源，手机/平板/桌面「添加到主屏幕」后可全屏无地址栏启动观影。
