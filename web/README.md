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
- **多端同步持久化**：观看历史、播放进度断点续播、收藏、历史配置源保存在服务端 `web/data/state.json`。
- **可选密码保护**：通过环境变量 `TVBOX_PASSWORD` 开启访问密码（对外网开放前务必设置）。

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
* 开启 `TVBOX_PASSWORD` 后，`/api/*`、`/website` 配置中心与 `/catnode/*` 均受密码登录保护；
* 后续域名就绪后对接 VPS 反代（Caddy / Nginx / FRP）的现成配置模板位于 `web/deploy/` 目录：
  * `deploy/Caddyfile.example`
  * `deploy/nginx.conf.example`
  * `deploy/frpc.toml.example`
