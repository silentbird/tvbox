# Project Agent Guidelines

## Tencent VPS 自动部署约定（取代原 Mac mini 本地 Docker）

Web 服务端已正式迁移至 Tencent VPS（SSH 别名 `tencentvps`，部署目录 `/home/ubuntu/Workspace/tvbox/web`，域名 `https://tv.flyo.fun` 由宿主机 Caddy 反代至 `127.0.0.1:7979`），**不再在 Mac mini 本地部署或重建 Docker 容器**。

每次修改完 `web/` 下的前端或服务端代码并完成类型检查/构建验证后：

1. 先检查 SSH 能否免密连通 `tencentvps`：
   ```bash
   ssh -o BatchMode=yes -o ConnectTimeout=5 tencentvps 'docker info >/dev/null 2>&1'
   ```
2. 根据本地 Git 状态同步代码到 `tencentvps`（**严禁覆盖远端 `web/data/` 与 `web/.env`**）：
   - **若改动已提交并推送到 `origin/main`**（推荐）：
     ```bash
     ssh tencentvps 'cd /home/ubuntu/Workspace/tvbox && git checkout -- web/ && git pull --ff-only origin main'
     ```
   - **若改动尚未推送到远端**（本地验证阶段）：使用 `rsync` 仅同步 `web/` 源码（严格排除持久化数据与环境配置）：
     ```bash
     rsync -az --delete \
       --exclude='data/' --exclude='.env' --exclude='.env.*' \
       --exclude='node_modules/' --exclude='dist/' --exclude='dist-server/' \
       --exclude='shells/' --exclude='.DS_Store' \
       /Users/fly/Workspace/OtherProj/tvbox/web/ \
       tencentvps:/home/ubuntu/Workspace/tvbox/web/
     ```
3. 在 `tencentvps` **仅重建 `tvbox` 服务**（加 `--no-deps` 避免重启 `tvbox-redroid`）：
   ```bash
   ssh tencentvps 'cd /home/ubuntu/Workspace/tvbox/web && docker compose up -d --build --no-deps tvbox'
   ```
4. 重建完成后，确认容器健康状态与公网健康接口并在回复中告知用户 Tencent VPS 已同步更新：
   ```bash
   ssh tencentvps 'docker ps --filter name=tvbox' && curl -fsS https://tv.flyo.fun/api/health
   ```
5. 如果当前网络或 SSH 无法连通 `tencentvps`，跳过远端部署并在回复中说明即可。
