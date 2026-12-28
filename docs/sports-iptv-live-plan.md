# CineBox 体育赛事直播 & 电视 IPTV 技术方案

> 状态：Phase 1（IPTV + EPG）与 Phase 2（体育赛事大厅 `/live/sports` + 站内比赛直播间 `/live/sports/watch/:matchId`）已上线运行  
> 覆盖项目：网球 / 篮球 / 足球 / 乒乓球 / 羽毛球 / F1 赛车 / 斯诺克（可扩展至综合体育）  
> 核心原则：**赛程层与信号层解耦、0 VPS 媒体流量（客户端直连）、复用现有直播播放与双房合流内核**

---

## 1. 设计目标

1. **以「比赛场次」为核心，而非传统盲翻电视频道**
   - 用户进入体育大厅后，按 **乒乓球 / 足球 / 篮球 / 网球** 分类，直接看到「当前正在直播」与「今日赛程」卡片（赛事名、对阵双方、开赛状态、实时比分、当前节/盘/局）。
   - 点击任意一场正在进行的比赛，直接展示该场次可用的多路播放信号，无需手动在几百个电视频道里翻找。
2. **多源信号自动聚合，避免单点失效**
   - 同一场比赛自动关联三类信号：
     1. **电视 IPTV 频道**（通过 EPG 电子节目单与转播信息自动命中正在转播该场次的体育台，画质稳、延迟低）；
     2. **网络直播间 / 二路解说**（复用现有 B 站 / 虎牙 / 斗鱼 / 抖音搜索与弹幕内核）；
     3. **官方公开免费流 & 可插拔自定义体育源**（内置官方 FAST / 免费球台流，并开放扩展协议挂载用户自备源）。
3. **深度联动「双房合流」工作台**
   - 依托现有的 `LivePlatform = 'iptv' | 'direct'` 信号模型与 [LiveDualStudioPage.tsx](../web/src/pages/LiveDualStudioPage.tsx)，支持一键组合「**高清 IPTV 赛事原画（主画面）+ 虎牙 / B 站二路解说与弹幕（副路音频/弹幕）**」。
4. **严格遵守 0 VPS 媒体流量原则**
   - 沿用 [liveApi.ts](../web/server/routes/liveApi.ts) 的约束：**服务端禁止代理转发音视频流**，仅负责拉取和缓存轻量文本数据（M3U/TXT 列表、XMLTV/EPG 节目单、赛程比分 JSON、直播间检索）。
   - 音视频播放全部走客户端直连：支持 CORS 的流直接由 `hls.js` 播放；需要自定义 `User-Agent` / `Referer` 或无 CORS 的 IPTV 流，Web 端走现有直连扩展，桌面端（`libmpv`）与移动端壳直接透传 `headers` 原生直连。

---

## 2. 整体架构（赛程层 + 信号层解耦）

```text
+-----------------------------------------------------------------------------+
|  Web 前端（复用 LiveShell / 播放器 / Canvas 弹幕 / 双房合流工作台）            |
|  - /live/sports  体育赛事大厅（乒乓 / 足球 / 篮球 / 网球；直播中置顶 + 比分）   |
|  - /live/iptv    电视 IPTV 频道页（替换现有 LiveIptvPlaceholderPage）         |
|  - /live/watch   单屏观看（支持同场多信号无缝切换、超时自动切源）              |
|  - /live/studio  双房合流（一键导入：IPTV 赛事原画 + 平台二路解说/弹幕）       |
+-------------------------------------▲---------------------------------------+
                                      │ 轻量 JSON API（仅元数据，0 媒体流量）
+-------------------------------------▼---------------------------------------+
|  Fastify 服务端（web/server/services/）                                      |
|                                                                             |
|  [1. 赛程与比分层 sportsSchedule.ts]                                         |
|    - 足球 / 篮球 / 网球：公开 Scoreboard API（实时比分 + 状态 + broadcasts）  |
|    - 乒乓球：WTT 官网公开赛程 / 公开中文赛事数据（含球台 Table 编号与局分）    |
|    - 内存/文件分级缓存（进行中 30~60s 刷新，未开赛/已结束 10~30min 缓存）      |
|                                                                             |
|  [2. IPTV 与 EPG 底座 iptv.ts + epg.ts]                                     |
|    - 解析 TVBox 配置 lives 字段 + 用户自定义 M3U / TXT 订阅                  |
|    - 拉取并按天缓存 XMLTV / 公开 EPG 节目单，构建「频道 -> 当前节目」索引      |
|    - 接入 resolveLiveRoom(platform='iptv', roomId=channelId)                |
|                                                                             |
|  [3. 信号匹配与聚合引擎 sportsMatcher.ts]                                    |
|    - 规则 A：赛程关键词 / broadcasts ⇄ EPG 当前节目名 → 匹配 IPTV 体育台     |
|    - 规则 B：赛事名 / 选手名 / 球队名 → 调用现有 searchLiveRooms() 捞解说房   |
|    - 规则 C：匹配内置官方公开流（如 Tennis Channel FAST）及用户扩展体育源     |
+-------------------------------------▲---------------------------------------+
                                      │ 播放地址 + headers（不经 VPS 中转流）
+-------------------------------------▼---------------------------------------+
|  客户端直连播放                                                              |
|  - Web：CORS 流由 hls.js 直连；非 CORS / 需改头流走 CineBox 直连扩展         |
|  - 桌面端 / 移动端壳：libmpv / 原生播放器透传 headers 直连上游 CDN           |
+-----------------------------------------------------------------------------+
```

---

## 3. 核心数据模型草案

### 3.1 体育赛事与聚合信号

```ts
export type SportType = 'table_tennis' | 'football' | 'basketball' | 'tennis';
export type MatchStatus = 'live' | 'upcoming' | 'finished';

export interface SportsCompetitor {
  name: string;        // 选手或球队名（支持中英文别名供匹配）
  aliases?: string[];
  logo?: string;
  score?: string;      // 如 "2", "108", "6-4 3-2"
}

export interface SportsSignalOption {
  id: string;
  kind: 'iptv' | 'web_live' | 'official_fast' | 'plugin';
  label: string;              // 如 "CCTV-5+ (EPG命中)"、"虎牙·某解说 (12.4万)"
  confidence: number;         // 自动匹配置信度 0~1，用于排序
  matchedBy?: string;         // 命中依据说明（EPG节目名 / 关键词 / 手动绑定）
  // 统一映射到现有 LivePlatform 模型，可直接进 LiveWatchPage / LiveDualStudioPage
  platform: 'iptv' | 'direct' | 'bilibili' | 'huya' | 'douyu' | 'douyin';
  roomId: string;
  url?: string;               // direct/plugin 线路直链
  headers?: Record<string, string>;
  online?: number;            // 网络直播间热度
}

export interface SportsMatchItem {
  id: string;                 // 如 "tennis:atp:2026-12-06:sinner-alcaraz"
  sport: SportType;
  league: string;             // 赛事名称：WTT冠军赛 / 英超 / NBA / 澳网
  stage?: string;             // 轮次或球台：男单1/4决赛 / Table 1 / 常规赛
  status: MatchStatus;
  statusDetail?: string;      // 第3节 04:12 / 第2盘 4-3 / 第4局 8-6
  startTime: number;          // 开赛时间戳（ms）
  home: SportsCompetitor;
  away: SportsCompetitor;
  broadcasts?: string[];      // 数据源自带转播台提示，如 ["CCTV-5", "Tennis Channel"]
  signals: SportsSignalOption[];
}
```

### 3.2 IPTV 频道与 EPG 模型

```ts
export interface IptvSourceConfig {
  id: string;
  name: string;
  type: 'tvbox_lives' | 'm3u' | 'txt';
  url: string;
  epgUrl?: string;
  enabled: boolean;
  ua?: string;
  headers?: Record<string, string>;
  updatedAt?: number;
}

export interface IptvChannelLine {
  url: string;
  headers?: Record<string, string>;
  sourceId: string;
  sourceName: string;
}

export interface IptvChannel {
  id: string;                 // 归一化频道标识，合并同名多线路
  name: string;               // 展示名，如 "CCTV-5"
  tvgId?: string;             // 用于匹配 EPG
  tvgName?: string;
  logo?: string;
  group: string;              // 频道分组，如 "体育" / "央视" / "网球"
  lines: IptvChannelLine[];   // 同名多线路，支持播放失败自动切源
  currentProgram?: EpgProgram;
  nextProgram?: EpgProgram;
}

export interface EpgProgram {
  channelId: string;
  title: string;
  desc?: string;
  start: number;              // ms
  end: number;                // ms
}
```

---

## 4. 三大核心子系统详细设计

### 4.1 电视 IPTV + EPG 底座

1. **订阅解析与去重合并**
   - 自动读取现有 TVBox 配置中的 `lives` 字段，同时允许在设置/IPTV 页手动添加外部 M3U 或 TVBox `TXT`（`分组,#genre#` + `频道名,地址`）订阅。
   - 解析 `#EXTINF` 属性（`tvg-id`、`tvg-name`、`tvg-logo`、`group-title`、`http-user-agent`、`http-referrer`）及紧随其后的 `#EXTVLCOPT` 请求头指令。
   - 按归一化频道名（例如合并 `CCTV5` / `CCTV-5` / `CCTV-5 体育`）把不同源的同一频道聚合成一条 `IptvChannel` 的多条 `lines`，播放端支持手动切线与超时自动回退。
2. **EPG 电子节目单**
   - 支持标准 XMLTV（`.xml` / `.xml.gz`）及常见公开单频道 JSON EPG 接口，按自然日缓存到 `web/data/` 目录（避免频繁拉取大体积 XML）。
   - 对外提供 `getChannelNowNext(channel)`，既可在 IPTV 频道列表展示播放进度条，也作为体育赛事自动匹配的核心输入。
3. **接入统一直播内核**
   - 在 `web/server/services/live/index.ts` 中完善 `resolveLiveRoom('iptv', channelId)`，直接返回标准 `LiveResolvedRoom`（`lines` 对应多条 IPTV 线路，`sources` 携带 `headers`），从而天然复用现有单屏播放器、画中画、多屏墙与双房合流。

### 4.2 体育赛程与比分层

- **足球 / 篮球 / 网球**
  - 优先采用免费免 Key、结构稳定的公开 Scoreboard 数据源（如 ESPN 公开接口 `site.api.espn.com/apis/site/v2/sports/...` 覆盖五大联赛、欧冠、NBA、ATP/WTA、大满贯等，并可按需补充 CBA/国内赛事源）。
  - 利用数据源自带的 `status`、`competitors`、`score`、`broadcasts` 直接生成标准 `SportsMatchItem`。
- **乒乓球**
  - 欧美通用体育接口对乒乓覆盖极弱，单独实现 `tableTennisAdapter`：对接 WTT 官网公开赛程 JSON / ITTF 公开赛事数据，提取赛事级别、轮次、球台号（`Table 1` ~ `Table 4`）、中英文选手名及局分/小分。
- **刷新与限流策略**
  - 仅在用户访问体育页时按需触发拉取，服务端做并发合并（single-flight）：
    - 当日存在 `live` 场次：缓存 **30~60 秒**；
    - 全部为 `upcoming` / `finished`：缓存 **10~15 分钟**；
    - 历史/未来日期赛程：缓存 **30 分钟**。

### 4.3 多路信号自动匹配与联动

为每场处于 `live`（或开赛前 30 分钟内）的比赛执行三路信号聚合：

1. **规则 A：IPTV + EPG 自动反查**
   - 遍历所有体育相关分组频道（以及用户标记为「体育台」的频道）的 `currentProgram.title`。
   - 对选手名/球队名（含中英文别名词典，如 `Sinner -> 辛纳`、`Lakers -> 湖人`、`WTT -> 乒乓`）与赛事关键词做加权打分；同时结合赛程自带 `broadcasts`（如 `Tennis Channel`、`CCTV-5`）直接命中对应台。
   - 支持用户在比赛卡片上**手动绑定/纠偏频道**（记录到当日缓存，方便后续直接点进）。
2. **规则 B：平台二路解说房聚合**
   - 仅在用户**点击展开某场比赛卡片**（懒加载，避免列表页触发大量上游请求）时，拼装精简搜索词（如 `赛事简称 + 热门选手/球队名`）调用现有 `searchLiveRooms()`。
   - 过滤未开播与低相关性房间，按在线热度取前 3~5 个房间挂在「网络直播 / 二路解说」分组下。
3. **规则 C：内置官方公开流 & 可插拔体育扩展源**
   - **内置官方公开免费流**：例如 Tennis Channel FAST（24/7 网球免费流）、官方公开免费球台流等，按项目作为常驻兜底线路或自动匹配线路。
   - **可插拔扩展协议（复用 `jsSpider` / `pythonSpider` 思路）**：定义轻量的 `SportsProvider` 规范（导出 `getMatches(sport, date)` 与 `resolveSignal(signalId)`），用户可自行加载外部脚本或订阅源，主程序不硬编码第三方易失效站点。
4. **一键双房合流**
   - 当某场比赛同时存在「IPTV 原画信号」与「B 站 / 虎牙 / 斗鱼解说信号」时，卡片提供「**双房合流观看**」按钮，携带两个 `LiveSourceRef` 参数直接跳转 `/live/studio`：默认设 IPTV 为 A 路主画面（静音或保留现场声）、解说房为 B 路音频 + 弹幕源。

---

## 5. 接口与页面规划

### 5.1 服务端新增路由（挂载在 `web/server/routes/`）

| 方法与路径 | 说明 |
| :--- | :--- |
| `GET /api/iptv/sources` / `POST /api/iptv/sources` / `DELETE /api/iptv/sources/:id` | 管理 IPTV 订阅源（含自动同步 TVBox `lives` 开关与 EPG 地址） |
| `POST /api/iptv/refresh` | 手动刷新指定或全部 IPTV 列表与当日 EPG |
| `GET /api/iptv/channels?group=&q=` | 获取归一化后的频道列表（附带当前/下档 EPG 节目信息） |
| `GET /api/sports/matches?sport=&date=` | 获取指定项目（`all` / `table_tennis` / `football` / `basketball` / `tennis`）赛程、实时比分与已命中的 IPTV 信号 |
| `GET /api/sports/matches/:id/signals` | 懒加载单场完整信号列表（含实时检索 B 站/虎牙/斗鱼/抖音解说房与自定义扩展源） |
| `POST /api/sports/matches/:id/bind-channel` | 手动为某场次绑定指定 IPTV 频道 |

### 5.2 前端页面规划

- **替换 [LiveIptvPlaceholderPage.tsx](../web/src/pages/LiveIptvPlaceholderPage.tsx) → `LiveIptvPage.tsx`（`/live/iptv`）**
  - 左侧分组栏（收藏 / 体育 / 央视 / 卫视 / 海外 / 自定义分组）+ 搜索框；
  - 频道卡片展示台标、当前播放节目名与进度条、可用线路数；
  - 右上角「源管理」抽屉：管理 M3U/TXT/EPG 源、一键同步 TVBox `lives`。
- **新增 `LiveSportsPage.tsx`（`/live/sports`）**
  - 顶部项目 Tab：**全部 / 乒乓球 / 足球 / 篮球 / 网球** + 日期切换（昨天 / 今天 / 明天）+「仅看直播中」开关；
  - 比赛卡片按 `进行中（LIVE）` > `即将开赛` > `已结束` 排序，实时显示比分与局/盘/节状态；
  - 点击卡片展开信号抽屉，分三栏列出：**📺 电视信号（IPTV）**、**🎙️ 平台解说房**、**🌐 公开流 / 扩展源**，支持直接单屏播放或「一键双房合流」。

---

## 6. 附录：实测可用的公开网球 FAST 测试源

以下为已实测验证的国外官方 **Tennis Channel FAST（Amagi CDN）** 免费公开 HLS 源（实测主清单、1080p 子清单与 `.ts` 分片均返回 `HTTP 200`，且响应头支持动态 CORS，可直接由浏览器 `hls.js` 零插件直连，适合 Phase 1 联调）：

```m3u
#EXTM3U
#EXTINF:-1 tvg-id="TennisChannel.us" tvg-logo="https://i.imgur.com/tsljAnY.png" group-title="网球",Tennis Channel International (NL/Samsung FAST 1080p)
https://cdn-ue1-prod.tsv2.amagi.tv/linear/amg01444-tennischannelth-tennischannelnl-samsungnl/playlist.m3u8
#EXTINF:-1 tvg-id="TennisChannel.us" tvg-logo="https://i.imgur.com/tsljAnY.png" group-title="网球",Tennis Channel International (UK/LG FAST 1080p)
https://cdn-uw2-prod.tsv2.amagi.tv/linear/amg01444-tennischannelth-tennischnlintl-lggb/playlist.m3u8
#EXTINF:-1 tvg-id="TennisChannel2.us" tvg-logo="https://i.imgur.com/tsljAnY.png" group-title="网球",Tennis Channel FAST / T2 (EMEA 1080p)
https://amg01444-amg01444c2-freelivesports-emea-11541.playouts.now.amagi.tv/ts-eu-w1-n2/playlist/amg01444-tennischannelfast-tennischannelus-freelivesportsemea/playlist.m3u8
```

- 公开综合体育测试订阅目录（适合开发 M3U 解析、分组与非 CORS/自定义 UA 回退测试）：
  - `https://iptv-org.github.io/iptv/categories/sports.m3u`

---

## 7. 分阶段实施路线图

- **Phase 1：IPTV + EPG 底座（预计 2~3 天）**
  - 实现 M3U / TVBox `TXT` / `lives` 解析、同名频道多线路合并与持久化存储；
  - 实现 XMLTV / EPG 节目单拉取与按天缓存；
  - 打通 `resolveLiveRoom('iptv', ...)` 与 `/live/iptv` 正式页面（支持切源、收藏、送入双房合流）。
- **Phase 2：体育赛事大厅与多信号自动聚合（预计 3~4 天）**
  - 接入足球 / 篮球 / 网球公开赛程比分接口 + 乒乓球 WTT 赛程适配；
  - 实现 `sportsMatcher.ts`（EPG 节目名匹配 IPTV 频道 + 懒加载检索 B 站/虎牙/斗鱼/抖音解说房）；
  - 上线 `/live/sports` 体育赛事大厅，打通「一键双房合流观看」。
- **Phase 3：可插拔体育扩展源与观赛体验打磨（按需迭代）**
  - 定义并支持 `SportsProvider` 自定义脚本/订阅协议；
  - 补充中英文选手/球队别名词典、常用联赛筛选、开赛提醒与画中画小窗比分条。

---

## 8. 实测落地记录与遇到的问题（2026-12-29）

### 8.1 已落地的实现摘要

- **服务端**（`web/server/services/sports/` + `web/server/routes/liveApi.ts`）：
  - `scores365.ts`：对接 `365Scores`（`webws.365scores.com/web/games/allscores/`），Tencent VPS 直连 `HTTP 200`，覆盖网球（含表演赛如利雅得六王赛）、篮球、足球的实时比分、盘分/节分与小分（进行中 20s 缓存）。
  - `zhibo90.ts`：解析 `90zhibo` 全项目赛程与按需懒解析 `zhibo.html` → `wikisport.cc/live/browse?token=...`，支持可配置中继（`SPORTS_RELAY_URL` / 页面「源与通道」设置）与客户端 HTML 回传融合（`POST /api/sports/ingest-html`）。
  - `aliases.ts` & `index.ts`：中英文选手/球队/赛事/状态本地化词典，自动将 `365Scores` 实时比分与 `90zhibo` 中文赛程、现有 IPTV/EPG 体育台融合成统一场次卡片。
- **双通道抓取兜底**：
  - 服务端中继脚本：[web/deploy/sports-relay-worker.js](../web/deploy/sports-relay-worker.js)（Cloudflare Worker，含域名白名单、可选 `RELAY_TOKEN` 与 CORS 头）。
  - 浏览器直连扩展升级至 **`v1.0.3`**（`web/public/direct-play-extension/`）：新增无 Cookie 的公网 `FETCH_HTML` 能力，服务端拉取失败时由桌面浏览器本地兜底抓取并回传服务端融合。
- **前端页面**：
  - `/live/sports`（`LiveSportsPage.tsx`）：多项目 Tab、今日/明日与「仅看直播中」筛选、搜索、双通道状态条与「源与通道」设置弹窗。
  - `/live/sports/watch/:matchId`（`LiveSportsWatchPage.tsx`）：顶部实时比分条（25s 静默轮询）、统一线路切换栏（外链直达 / 自动匹配与自选 IPTV / B站·虎牙·斗鱼·抖音解说房 / 一键双房合流）与右侧三合一侧栏（实时赛况表 / 弹幕聊球 / 同项目换场）。

### 8.2 遇到的问题与排查结论

1. **国内 VPS 访问 `90zhibo.com` 403 且直连 `*.workers.dev` 超时**
   - **现象**：Tencent VPS（国内机房）直连 `https://www.90zhibo.com` 和 `https://wikisport.cc` 均返回 Cloudflare `HTTP 403`；配置免费 Cloudflare Worker（`*.workers.dev` 默认域名）后，本地代理环境测试 `HTTP 200`，但 Tencent VPS 访问默认 `*.workers.dev` 直接超时（`HTTP 000`，默认域名在国内被阻断）。
   - **解决**：
     - 推荐在 Cloudflare Worker 的 **Settings → Domains & Routes → Custom Domains** 绑定自有子域名（如 `sports-relay.flyo.fun`），国内 VPS 即可稳定直连；
     - 同时在 Worker 脚本补充 `Access-Control-Allow-Origin: *` CORS 响应头，并在前端放宽兜底触发条件（任何 `!ok` 而非仅 `403` 时均触发）：优先尝试浏览器直连 Worker，失败再由直连扩展 `v1.0.3` 本地拉取，最后经 `POST /api/sports/ingest-html` 交由服务端统一融合。

2. **比分源调研：`sofascore.com` 不可服务端直连、`365Scores` 无原生中文语言包**
   - **现象**：
     - `api.sofascore.com` / `www.sofascore.com/api/v1/...` 校验 Cloudflare TLS 指纹，本地 curl 与 Tencent VPS 均返回 `HTTP 403 Forbidden`；
     - ESPN 公开接口不收录商业表演赛（如利雅得六王赛）；
     - `365Scores`（`webws.365scores.com`）在 Tencent VPS 直连 `HTTP 200` 且连六王赛实时小分（如 `S1 4-6 · S2 4-3 · 本局 0-0`）都完整，但探测 `langId=1..49` 确认无简体中文，且会返回字面量 `roundName: "Round"` 与英文状态 `Ended`/`S2`。
   - **解决**：以 `365Scores` 为主比分源，在 `aliases.ts` 与 `scores365.ts` 补齐网球/NBA/五大联赛/常见赛事与盘节状态的中文化映射，并过滤无意义的 `Round` 字面量。

3. **`wikisport.cc` 无法在纯网页跨源 `<iframe>` 中内嵌播放（已知限制，待后续决策）**
   - **现象**：在 `/live/sports/watch/:matchId` 内通过 `<iframe>` 加载已正确解析的 `https://wikisport.cc/live/browse?token=...` 时，页面可跳转至 `/live?id=...` 并渲染头部，但播放器区域永久卡在静态 `Fetching...`。
   - **根因**：
     - `wikisport.cc` 的前端脚本（`16c7d6d15a53452ab1b42a8b000bed0b_v1.15.js`）在注册 `$(document).ready(... getStream())` **之前**，同步执行 `DisableDevtool({ ..., disableIframeParents: true })`；
     - 当处于任意跨源 `<iframe>` 中（`window.top !== window`）时，`DisableDevtool` 无 `try/catch` 直接执行 `window.parent.addEventListener(...)`，触发浏览器同源保护 `SecurityError` 并中止整个脚本，导致 `getStream()` 永远不会执行；
     - 同时 `wikisport.cc/live` 依赖顶层同源的 `localStorage.browseList` 校验（无记录会报「系統偵測到您來路不明」）。
   - **当前处理与后续方向**：
     - 纯网页端在不绕过/篡改目标站脚本的前提下，跨源 `<iframe>` 无法绕开浏览器同源异常，因此当前将 `wikisport.cc` 线路改为「**独立小窗播放 / 新标签页直开**」启动面板（顶层窗口下 `window.top === window`，可正常加载）；
     - 站内无感无缝播放统一由 `LivePlayer` 承载 **IPTV 体育台** 与 **B站/虎牙/斗鱼/抖音解说房**；
     - 若后续需要在客户端界面内直接内嵌 `wikisport.cc` 网页，需在**原生壳（iOS `WKWebView` / Android `WebView` / 桌面壳 `WebContentsView`）**中使用独立顶层 WebView 承载。
