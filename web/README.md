# TVBox Web（Mac mini 自托管版）

基于 **React + TypeScript + Vite + Tailwind CSS + Artplayer (`hls.js` / `mpegts.js` / `jassub`)** 与 **Node.js + Fastify** 后端的 TVBox Web 端。

## 已实现能力

- **CatNode 配置包原生运行**：直接复用 iOS 端的 `catnode-bootstrap` 宿主机制，支持导入 `index.js` / `index.js.md5`、自动拉取 `index.config.js`，并在 `/website` 反代配置中心（可在浏览器里直接配置夸克/阿里等网盘 Cookie）。
- **标准 JSON 采集源 (`type=1`) & 豆瓣热门**：首页支持豆瓣榜单与各站点分类/筛选浏览，以及多站点并发聚合搜索。
- **高性能播放 & Mac mini 三档自适应**：
  - **直连代理**：服务端透传源站 `Referer` / `User-Agent` / `Cookie`，自动重写 `m3u8` 分片与密钥走代理，浏览器原生 GPU 硬解；
  - **无损转封装 (`Remux`)**：调用 Mac mini 本机 `ffmpeg` 执行 `-c:v copy -c:a aac`，画质无损解决浏览器播 MKV 黑屏或 AC3/DTS 无声；
  - **硬件转码 (`VideoToolbox`)**：调用 `h264_videotoolbox` 硬件编码器兜底不兼容视频编码；
  - **外部播放器唤起**：一键唤起 IINA / Infuse / VLC / PotPlayer 或复制代理直链；
  - **外挂字幕**：支持 SRT/VTT 原生渲染与 `jassub`（WASM libass）ASS 特效字幕渲染。
- **多账号登录**。管理员创建、停用或重置成员账号。每个账号独立保存观看进度、搜索记录、收藏、直播预设和音乐库。

## 阅读

从顶部或底栏进入「阅读」(`/reading`)，可按书名、作者和漫画集名搜索。书架、阅读进度与导入文件按账号存入 `data/reading.sqlite`，备份时请一并保留。字号、行距和阅读底色保存在当前设备。键盘左右方向键可切换章节或漫画页。

- 支持 UTF-8、GBK 文本，未加密的文字 EPUB 和含图片的 CBZ、ZIP。导入时浏览器解析文件，原文件会上传到个人书库，单本上限 50 MB，每个账号共 256 MB。
- 六部古典小说取自 [漢川草廬文本库](https://github.com/xp44mm/hanchuancaolu/tree/b3b51cfa7187fb254601b22ec150ecae37fdce00)，转为简体，按章节整理并压缩保存在 `server/reading/`。
- [《小辣椒与萝卜头》](https://www.peppercarrot.com/cn/webcomics/peppercarrot.html) © David Revoy，按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 使用。中文译者见各集署名。封面缩略图与第 1 集随服务分发，第 2 至 39 集从作者站点按需获取。

### 在线书源与换源

提交阅读搜索会将关键词发到已启用的源。内置 24 个 Legado 小说和古籍源，默认启用 11 个。另有 23 个 Venera 漫画和图集源，默认启用 15 个。管理员可在「阅读 → 书源管理」切换其余源。目录站按当前书目或榜单筛选，不覆盖整站。点开在线结果后可以加入书架，重新搜索并点开会更新目录。在线漫画图片由服务端按需请求。

- [小说源逐项测试记录](../docs/legado-source-audit.md)列出 2026-12-28 从 447 条候选规则中筛选的 21 个新增书源。起点、QQ 阅读、潇湘书院和晋江只列出网页公开章节。社区源可能出现内容缺漏、推广文案或连接超时。部分备用源使用 HTTP，启用时请注意搜索词可能以明文传输。每个站点的目录按源站提供的顺序显示，跨源匹配失败时保留原进度。
- 管理员在「阅读 → 书源管理」导入 Legado 单条或数组 JSON、单个 Venera JS，支持本地文件、规则文本、HTTP(S) 直链。Venera 目录直链支持含 `fileName` 的同站文件列表，按需选择单个源导入。最多导入 32 个自定义源，内置源不占名额。源在账号间共享，搜索结果及阅读记录按账号隔离。
- Legado 支持 GET/POST、UTF-8/GBK、CSS、常用 class/id/tag 索引、简单 JSON 路径、正则替换和目录/章节分页。Venera 支持 `search.load` / `loadNext` 首屏、`comic.loadInfo`、`loadEp`、基础 DOM 与网络 API。脚本运行在有超时和内存限制的 QuickJS 环境中。仅导入可信的公开源，依赖 Legado JS、XPath、登录、验证码、解密或专用 App 接口的规则暂不兼容。
- 同类型、同名且作者不冲突的结果会合并。选中作品时会依次尝试拉取目录。正文不可用或漫画图片加载失败时，自动选择能匹配同章的备用源。也可通过阅读器顶部下拉框切换。无匹配时保留原进度。
- 2026-12-28 在腾讯 VPS 上对 [80 项 Venera 目录](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/index.json) 进行筛选，详见[逐源记录](../docs/venera-source-audit.md)。新增源的版本、上游路径和 SHA-256 存在 `server/reading/presets.json`。部署时可以把对应脚本放入不提交的 `server/reading/presets/<key>.js`，缺少时首次使用从固定版本的 jsDelivr 下载。两种路径均校验内容后才运行。第三方脚本的授权状态见[上游声明](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/NOTICE.md)。
- 快看适配来自 [venera_comic_source/kuaikanmanhua.js](https://github.com/handahao666-boop/venera_comic_source/blob/main/kuaikanmanhua.js)，保留原始声明与 [Apache 2.0 许可](server/reading/LICENSE-kuaikanmanhua.txt)。[xkcd](https://xkcd.com/license.html) © Randall Munroe，CC BY-NC 2.5，中文站见各作品原站链接。

## 账号与数据

使用 Node.js 22.13 或更高版本运行服务。首次配置 `TVBOX_PASSWORD` 并启动后，使用用户名 `admin` 和该密码登录。旧登录状态会失效，原有观看历史和片单归管理员。如果之前共享过访问密码，请立即在右上角「更多选项 → 账号管理」修改密码。

管理员可以在「账号管理」(`/account`) 直接添加成员，或点击「生成邀请码」，在离开页面前复制并私下发给受邀人。每个邀请码有效期为 7 天，仅可使用一次。受邀人在登录页点击「立即注册」，填写邀请码、用户名和密码，注册成功后自动以普通成员身份登录。用户名冲突或密码不符合要求时可用原码重试。

成员可以修改自己的密码，无法管理站点、配置中心、邀请码或其他用户。成员使用共享片源，需向播放器发送私人认证请求头的线路仅限管理员使用。

管理员原有数据继续使用原来的文件。账号、会话及成员资料保存在数据目录下的 `accounts.sqlite`。初始化后更换或移除环境变量不会重置管理员密码或关闭登录。新安装未配置密码时沿用局域网免登录模式。迁移时请在停服后备份整个 `web/data/`，设置页导出的 JSON 不含账号和成员资料。

## 本地开发

```bash
cd web
npm install
npm run dev
```

开发模式打开 `http://localhost:5173`（前端自动代理 `/api`、`/website`、`/catnode` 到后端 `7979` 端口）。

## Mac mini 生产部署（单端口）

```bash
cd web
npm install
npm run build

# 局域网无密码运行（默认监听 0.0.0.0:7979）
npm start

# 自定义端口 / 公网带密码运行
PORT=7979 TVBOX_PASSWORD=你的强密码 npm start
```

生产模式下，Fastify 会在单个端口（默认 `7979`）同时提供前端页面、API、流媒体代理与 `/website` 配置中心；打开「设置」页面可直接查看局域网访问地址及 FFmpeg / VideoToolbox 状态。

## Docker 本地部署（推荐）

```bash
cd web
cp .env.example .env
# 如准备暴露公网域名，请先编辑 .env 设置 TVBOX_PASSWORD

docker compose up -d --build
```

* 所有运行数据（配置源、历史、收藏、CatNode 网盘 `db.json`、TMDB 缓存、片源缓存）持久化挂载在 `web/data/`，更新重建镜像不丢数据；
* 启用账号登录后，`/website` 配置中心和 `/catnode/*` 仅限管理员使用。
* 后续域名就绪后对接 VPS 反代（Caddy / Nginx / FRP）的现成配置模板位于 `web/deploy/` 目录：
  * `deploy/Caddyfile.example`
  * `deploy/nginx.conf.example`
  * `deploy/frpc.toml.example`

### Cloudflare Tunnel 公网代理（Mac mini 无公网 IP 推荐）

1. 登录 **Cloudflare Zero Trust** → **Networks** → **Tunnels** → **Create a tunnel**（选择 `Cloudflared`），复制生成的 **Tunnel Token**。
2. 在该 Tunnel 的 **Public Hostname** 中新增一条路由：
   - **Subdomain**：`tv`（或其他子域名）
   - **Domain**：你的域名（如 `pftennis.xyz`）
   - **Service Type**：`HTTP`
   - **URL**：`tvbox:7979`（与 `docker-compose.yml` 处于同一内网，无需经过宿主机端口）
3. 编辑 `web/.env`，设置强密码与 Tunnel Token 并开启 `tunnel` profile：

```env
TVBOX_PASSWORD=请替换为你的强密码
COMPOSE_PROFILES=tunnel
CLOUDFLARE_TUNNEL_TOKEN=你的Cloudflare_Tunnel_Token
```

4. 启动（或更新）容器：

```bash
cd web
docker compose up -d --build
```

> **说明**：
> - 家里同局域网观看可直接访问 `http://<Mac-mini局域网IP>:7979`，走内网满速且不消耗公网/Cloudflare 流量；外出时访问 `https://tv.pftennis.xyz`。
> - 如只允许通过 Cloudflare Tunnel 访问、不想在局域网暴露 `7979` 端口，可在 `.env` 中设置 `BIND_HOST=127.0.0.1`。
> - Linux Docker 容器内无法调用 macOS 的 `h264_videotoolbox` 硬编，日常播放以「直连代理」和「无损转封装 Remux」为主即可低负载流畅运行。
